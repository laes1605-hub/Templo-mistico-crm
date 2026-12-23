import { NextResponse } from "next/server";
import { supabaseAdmin, usingServiceRole } from "../../../../lib/supabase-admin";
import {
  almacenamientoExternoConfigurado,
  borrarMediaDeStorage,
  descargarAdjuntoDeStorage,
  esUrlDeAlmacenamientoExterno,
  parsearDataUri,
  probarConexionS3,
  subirMediaAStorageConDetalle,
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
 *        Con `?probar=1`, ejecuta una prueba real PUT+DELETE en R2/S3.
 * POST → migra por lotes en paralelo con presupuesto seguro (~22 s).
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

async function ejecutarConConcurrencia<T>(
  items: T[],
  concurrencia: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let idx = 0;
  const n = Math.max(1, Math.min(concurrencia, items.length));
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (idx < items.length) {
        const actual = items[idx++];
        await worker(actual);
      }
    })
  );
}

export async function GET(req: Request) {
  const urlReq = new URL(req.url);
  const probar = urlReq.searchParams.get("probar") === "1";

  const [conteo, pruebaR2] = await Promise.all([
    contarPendientes(),
    probar ? probarConexionS3() : Promise.resolve(null),
  ]);

  if (!conteo) {
    return NextResponse.json(
      {
        error: "No se pudo consultar la tabla mensajes.",
        using_service_role: usingServiceRole,
        ...(pruebaR2 ? { prueba_r2: pruebaR2 } : {}),
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: pruebaR2 ? pruebaR2.ok : true,
    pendientes: conteo.base64,
    pendientes_supabase: conteo.supabaseStorage,
    almacenamiento: almacenamientoExternoConfigurado() ? "s3" : "supabase",
    using_service_role: usingServiceRole,
    ...(pruebaR2 ? { prueba_r2: pruebaR2 } : {}),
  });
}

export async function POST(req: Request) {
  const inicio = Date.now();
  const PRESUPUESTO_MS = 22_000;
  const LOTE = 12;
  const CONCURRENCIA = 6;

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
  const erroresSet = new Set<string>();
  const registrarError = (msg: string) => {
    if (msg && erroresSet.size < 5) erroresSet.add(msg.slice(0, 220));
  };

  try {
    // Fase 1: Migrar base64 incrustados
    while (Date.now() - inicio < PRESUPUESTO_MS) {
      const { data: filas, error } = await supabaseAdmin
        .from("mensajes")
        .select("id, url_archivo, tipo_contenido, creado_en")
        .like("url_archivo", "data:%")
        .order("creado_en", { ascending: false })
        .limit(LOTE + Math.min(fallidosIds.size, 40));
      if (error) throw new Error(error.message);

      const pendientesLote = (filas || []).filter((f: any) => !fallidosIds.has(String(f.id))).slice(0, LOTE);
      if (pendientesLote.length === 0) break;

      await ejecutarConConcurrencia(pendientesLote, CONCURRENCIA, async (fila: any) => {
        if (Date.now() - inicio >= PRESUPUESTO_MS) return;
        const parseado = parsearDataUri(String(fila.url_archivo || ""));
        if (!parseado) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError("data-URI inválido en la fila");
          return;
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

        const subida = await subirMediaAStorageConDetalle(parseado.bytes, parseado.mime, nombreBase, {
          soloExterno: s3Activo,
        });
        if (!subida.url) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError(subida.error || "No se pudo subir el archivo");
          return;
        }

        const updateData: Record<string, any> = { url_archivo: subida.url };
        if (tipo && tipo !== fila.tipo_contenido) updateData.tipo_contenido = tipo;

        const { data: actualizadas, error: errorUpdate } = await supabaseAdmin
          .from("mensajes")
          .update(updateData)
          .eq("id", fila.id)
          .select("id");

        if (errorUpdate) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError(errorUpdate.message);
          return;
        }
        if (!actualizadas || actualizadas.length === 0) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError("UPDATE no modificó filas (revisa RLS / SUPABASE_SERVICE_ROLE_KEY)");
          return;
        }
        migrados += 1;
      });

      if (fallidos > 0 && migrados === 0) break;
    }

    // Fase 2 (opcional, cuando hay S3/R2): sacar archivos que ya estaban en Supabase Storage
    while (incluirSupabaseStorage && Date.now() - inicio < PRESUPUESTO_MS) {
      if (fallidos > 0 && migrados === 0) break;

      const { data: filasSb, error: errSb } = await supabaseAdmin
        .from("mensajes")
        .select("id, url_archivo, tipo_contenido, creado_en")
        .like("url_archivo", "%/storage/v1/object/public/%")
        .order("creado_en", { ascending: false })
        .limit(LOTE + Math.min(fallidosIds.size, 40));
      if (errSb) throw new Error(errSb.message);

      const pendientesSb = (filasSb || []).filter((f: any) => !fallidosIds.has(String(f.id))).slice(0, LOTE);
      if (pendientesSb.length === 0) break;

      await ejecutarConConcurrencia(pendientesSb, CONCURRENCIA, async (fila: any) => {
        if (Date.now() - inicio >= PRESUPUESTO_MS) return;
        const urlOrigen = String(fila.url_archivo || "").trim();
        const descargado = await descargarAdjuntoDeStorage(urlOrigen);
        if (!descargado) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError("No se pudo descargar el objeto de Supabase Storage");
          return;
        }
        const tipo = String(fila.tipo_contenido || "").toLowerCase();
        const nombreBase =
          tipo === "audio" ? "nota_de_voz"
          : tipo === "imagen" ? "imagen"
          : tipo === "video" ? "video"
          : "adjunto";

        // NUNCA hacer fallback a Supabase Storage en una migración hacia S3/R2
        const subida = await subirMediaAStorageConDetalle(descargado.bytes, descargado.mime, nombreBase, {
          soloExterno: true,
        });
        if (!subida.url || !esUrlDeAlmacenamientoExterno(subida.url) || subida.url === urlOrigen) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError(subida.error || "La subida a R2/S3 falló o no devolvió URL externa");
          return;
        }

        const { data: actualizadas, error: errUpd } = await supabaseAdmin
          .from("mensajes")
          .update({ url_archivo: subida.url })
          .eq("id", fila.id)
          .select("id");

        if (errUpd) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError(errUpd.message);
          return;
        }
        if (!actualizadas || actualizadas.length === 0) {
          fallidos += 1;
          fallidosIds.add(String(fila.id));
          registrarError("UPDATE no modificó filas (revisa RLS / SUPABASE_SERVICE_ROLE_KEY)");
          return;
        }

        if (borrarOrigen) {
          const [{ count: countMsg }, { count: countRr }] = await Promise.all([
            supabaseAdmin
              .from("mensajes")
              .select("id", { count: "exact", head: true })
              .eq("url_archivo", urlOrigen),
            supabaseAdmin
              .from("respuestas_rapidas")
              .select("id", { count: "exact", head: true })
              .eq("contenido", urlOrigen),
          ]);
          if ((countMsg ?? 0) === 0 && (countRr ?? 0) === 0) {
            await borrarMediaDeStorage(urlOrigen);
          }
        }
        migrados += 1;
      });

      if (fallidos > 0 && migrados === 0) break;
    }
  } catch (e: any) {
    console.error("[migrar-media] Error migrando:", e?.message || e);
    const conteo = await contarPendientes();
    return NextResponse.json(
      {
        ok: false,
        error: e?.message || "Error migrando adjuntos.",
        errores: Array.from(erroresSet),
        migrados,
        fallidos,
        pendientes: conteo ? conteo.base64 : null,
        pendientes_supabase: conteo ? conteo.supabaseStorage : null,
        using_service_role: usingServiceRole,
      },
      { status: 500 }
    );
  }

  const conteo = await contarPendientes();
  const errores = Array.from(erroresSet);
  return NextResponse.json({
    ok: migrados > 0 || fallidos === 0,
    migrados,
    fallidos,
    ...(errores.length > 0 ? { errores } : {}),
    pendientes: conteo ? conteo.base64 : null,
    pendientes_supabase: conteo ? conteo.supabaseStorage : null,
    almacenamiento: s3Activo ? "s3" : "supabase",
    using_service_role: usingServiceRole,
    ms: Date.now() - inicio,
  });
}
