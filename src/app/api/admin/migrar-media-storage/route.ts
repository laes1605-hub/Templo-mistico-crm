import { NextResponse } from "next/server";
import { supabaseAdmin } from "../../../../lib/supabase-admin";
import {
  almacenamientoExternoConfigurado,
  borrarMediaDeStorage,
  descargarAdjuntoDeStorage,
  parsearDataUri,
  subirMediaAStorage,
} from "../../../../lib/media-storage";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Migra adjuntos hacia Storage (S3/Cloudflare R2 si está configurado, o Supabase Storage):
 *  1. Históricos guardados como `data:` base64 dentro de `mensajes.url_archivo`.
 *  2. Si hay S3/R2 externo configurado y se pide `incluirSupabaseStorage: true`
 *     (o `?incluir_supabase=1`), mueve también los objetos que ya estaban en
 *     Supabase Storage hacia S3/R2 (y si `borrarOrigen: true`, limpia Supabase
 *     Storage para liberar espacio y cortar el Egress a 0).
 *
 * GET  → informa pendientes (`pendientes` base64 y `pendientes_supabase`).
 * POST → migra un lote con presupuesto de tiempo.
 */

async function contarPendientes(): Promise<{
  base64: number;
  supabaseStorage: number;
} | null> {
  const [{ count: cBase64, error: e1 }, { count: cSb, error: e2 }] = await Promise.all([
    supabaseAdmin
      .from("mensajes")
      .select("id", { count: "exact", head: true })
      .like("url_archivo", "data:%"),
    almacenamientoExternoConfigurado()
      ? supabaseAdmin
          .from("mensajes")
          .select("id", { count: "exact", head: true })
          .like("url_archivo", "%/storage/v1/object/public/%")
      : Promise.resolve({ count: 0, error: null }),
  ]);
  if (e1 || e2) {
    console.error("[migrar-media] No se pudo contar pendientes:", (e1 || e2)?.message);
    return null;
  }
  return { base64: cBase64 ?? 0, supabaseStorage: cSb ?? 0 };
}

export async function GET() {
  const conteo = await contarPendientes();
  if (!conteo) {
    return NextResponse.json({ error: "No se pudo consultar la tabla mensajes." }, { status: 500 });
  }
  return NextResponse.json({
    pendientes: conteo.base64,
    pendientes_supabase: conteo.supabaseStorage,
    almacenamiento: almacenamientoExternoConfigurado() ? "s3" : "supabase",
  });
}

export async function POST(req: Request) {
  const inicio = Date.now();
  const PRESUPUESTO_MS = 45_000;
  const LOTE = 5;

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const urlReq = new URL(req.url);
  const s3Activo = almacenamientoExternoConfigurado();
  const incluirSupabaseStorage =
    s3Activo && (body?.incluirSupabaseStorage === true || urlReq.searchParams.get("incluir_supabase") === "1");
  const borrarOrigen =
    s3Activo && (body?.borrarOrigen === true || urlReq.searchParams.get("borrar_origen") === "1");

  let migrados = 0;
  let fallidos = 0;
  const fallidosIds = new Set<string>();

  try {
    // Fase 1: Migrar base64 incrustados
    while (Date.now() - inicio < PRESUPUESTO_MS) {
      const { data: filas, error } = await supabaseAdmin
        .from("mensajes")
        .select("id, url_archivo, tipo_contenido, creado_en")
        .like("url_archivo", "data:%")
        .order("creado_en", { ascending: false })
        .limit(LOTE + fallidosIds.size);
      if (error) throw new Error(error.message);

      const pendientesLote = (filas || []).filter((f: any) => !fallidosIds.has(String(f.id)));
      if (pendientesLote.length === 0) break;

      for (const fila of pendientesLote.slice(0, LOTE)) {
        if (Date.now() - inicio >= PRESUPUESTO_MS) break;
        const parseado = parsearDataUri(String(fila.url_archivo || ""));
        if (!parseado) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }

        let tipo = String(fila.tipo_contenido || "").toLowerCase();
        if (!tipo || tipo === "texto") {
          if (parseado.mime.startsWith("audio/")) tipo = "audio";
          else if (parseado.mime.startsWith("image/")) tipo = "imagen";
          else if (parseado.mime.startsWith("video/")) tipo = "video";
          else tipo = "archivo";
        }

        const nombreBase =
          tipo === "audio" ? "nota_de_voz"
          : tipo === "imagen" ? "imagen"
          : tipo === "video" ? "video"
          : "adjunto";

        const url = await subirMediaAStorage(parseado.bytes, parseado.mime, nombreBase);
        if (!url) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }

        const updateData: Record<string, any> = { url_archivo: url };
        if (tipo && tipo !== fila.tipo_contenido) updateData.tipo_contenido = tipo;

        const { error: errorUpdate } = await supabaseAdmin
          .from("mensajes")
          .update(updateData)
          .eq("id", fila.id);

        if (errorUpdate) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }
        migrados += 1;
      }
    }

    // Fase 2 (opcional, cuando hay S3/R2): sacar archivos que ya estaban en Supabase Storage
    while (incluirSupabaseStorage && Date.now() - inicio < PRESUPUESTO_MS) {
      const { data: filasSb, error: errSb } = await supabaseAdmin
        .from("mensajes")
        .select("id, url_archivo, tipo_contenido, creado_en")
        .like("url_archivo", "%/storage/v1/object/public/%")
        .order("creado_en", { ascending: false })
        .limit(LOTE + fallidosIds.size);
      if (errSb) throw new Error(errSb.message);

      const pendientesSb = (filasSb || []).filter((f: any) => !fallidosIds.has(String(f.id)));
      if (pendientesSb.length === 0) break;

      for (const fila of pendientesSb.slice(0, LOTE)) {
        if (Date.now() - inicio >= PRESUPUESTO_MS) break;
        const urlOrigen = String(fila.url_archivo || "").trim();
        const descargado = await descargarAdjuntoDeStorage(urlOrigen);
        if (!descargado) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }
        const tipo = String(fila.tipo_contenido || "").toLowerCase();
        const nombreBase =
          tipo === "audio" ? "nota_de_voz"
          : tipo === "imagen" ? "imagen"
          : tipo === "video" ? "video"
          : "adjunto";
        const nuevaUrl = await subirMediaAStorage(descargado.bytes, descargado.mime, nombreBase);
        if (!nuevaUrl || nuevaUrl === urlOrigen) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }
        const { error: errUpd } = await supabaseAdmin
          .from("mensajes")
          .update({ url_archivo: nuevaUrl })
          .eq("id", fila.id);
        if (errUpd) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          continue;
        }
        if (borrarOrigen) {
          const { count } = await supabaseAdmin
            .from("mensajes")
            .select("id", { count: "exact", head: true })
            .eq("url_archivo", urlOrigen);
          if ((count ?? 0) === 0) {
            await borrarMediaDeStorage(urlOrigen);
          }
        }
        migrados += 1;
      }
    }
  } catch (e: any) {
    console.error("[migrar-media] Error migrando:", e?.message || e);
    const conteo = await contarPendientes();
    return NextResponse.json(
      {
        error: e?.message || "Error migrando adjuntos.",
        migrados,
        fallidos,
        pendientes: conteo ? conteo.base64 : null,
        pendientes_supabase: conteo ? conteo.supabaseStorage : null,
      },
      { status: 500 }
    );
  }

  const conteo = await contarPendientes();
  return NextResponse.json({
    ok: true,
    migrados,
    fallidos,
    pendientes: conteo ? conteo.base64 : null,
    pendientes_supabase: conteo ? conteo.supabaseStorage : null,
    almacenamiento: s3Activo ? "s3" : "supabase",
    ms: Date.now() - inicio,
  });
}
