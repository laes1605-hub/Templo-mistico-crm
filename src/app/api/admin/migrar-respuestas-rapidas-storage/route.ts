import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "../../../../lib/supabase-admin";
import {
  BUCKET_MEDIA,
  CARPETA_RESPUESTAS_RAPIDAS,
  almacenamientoExternoConfigurado,
  borrarMediaDeStorage,
  buscarObjetosPorETagEnS3,
  descargarAdjuntoDeStorage,
  descargarObjetoDeS3PorKey,
  esUrlDeAlmacenamientoExterno,
  mimeDesdeUrl,
  parsearDataUri,
  rutaEnBucket,
  subirMediaAStorageConDetalle,
} from "../../../../lib/media-storage";
import { actualizarFilaBiblioteca, esColumnaInexistente } from "../../../../lib/respuestas-rapidas-fila";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Migra los audios e imágenes de la biblioteca de RESPUESTAS RÁPIDAS:
 *  1. Incrustados como data-URI base64 dentro de `respuestas_rapidas.contenido`.
 *  2. Si hay S3/R2 externo configurado y se pasa `?incluir_supabase=1`, mueve
 *     también los objetos que ya estaban en Supabase Storage hacia R2/S3 (y si
 *     se pasa `&borrar_origen=1`, borra el archivo viejo de Supabase Storage
 *     si ningún mensaje lo referencia). Si el archivo ya había sido migrado a
 *     R2 y borrado de Supabase Storage por `migrar-media-storage`, lo recupera
 *     automáticamente en R2 buscando su MD5 (`hash_bytes`) por `ETag`.
 *
 * GET  → informa `pendientes` (base64) y `pendientes_supabase` (URLs de Supabase).
 * POST → migra un lote (con presupuesto seguro de ~22 s).
 */

const TIPOS_BINARIOS = ["audio", "imagen"];

function extraerHashDeUrl(url: string): string | null {
  const sinQuery = String(url || "").split(/[?#]/)[0];
  const m = sinQuery.match(/\/([a-f0-9]{32})\.[a-z0-9]{2,5}$/i);
  return m ? m[1].toLowerCase() : null;
}

function hashDeFila(fila: any, urlOrigen: string): string | null {
  if (typeof fila?.hash_bytes === "string" && /^[a-f0-9]{32}$/i.test(fila.hash_bytes.trim())) {
    return fila.hash_bytes.trim().toLowerCase();
  }
  return extraerHashDeUrl(urlOrigen);
}

async function contarPendientes(): Promise<{ base64: number; supabaseStorage: number } | null> {
  const [{ count: cBase64, error: e1 }, { count: cSb, error: e2 }] = await Promise.all([
    supabaseAdmin
      .from("respuestas_rapidas")
      .select("id", { count: "exact", head: true })
      .in("tipo", TIPOS_BINARIOS)
      .like("contenido", "data:%"),
    almacenamientoExternoConfigurado()
      ? supabaseAdmin
          .from("respuestas_rapidas")
          .select("id", { count: "exact", head: true })
          .in("tipo", TIPOS_BINARIOS)
          .like("contenido", "%/storage/v1/object/public/%")
      : Promise.resolve({ count: 0, error: null }),
  ]);
  if (e1 || e2) {
    console.error("[migrar-rr] No se pudo contar pendientes:", (e1 || e2)?.message);
    return null;
  }
  return { base64: cBase64 ?? 0, supabaseStorage: cSb ?? 0 };
}

function esDuplicadoDeIndice(error: any): boolean {
  return error?.code === "23505" || String(error?.message || "").toLowerCase().includes("duplicate key");
}

export async function GET() {
  const conteo = await contarPendientes();
  if (!conteo) {
    return NextResponse.json({ error: "No se pudo consultar la tabla respuestas_rapidas." }, { status: 500 });
  }
  return NextResponse.json({
    pendientes: conteo.base64,
    pendientes_supabase: conteo.supabaseStorage,
    almacenamiento: almacenamientoExternoConfigurado() ? "s3" : "supabase",
  });
}

export async function POST(req: Request) {
  const inicio = Date.now();
  const PRESUPUESTO_MS = 22_000;
  const LOTE = 5;
  const LOTE_SUPABASE = 15;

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
  let duplicados = 0;
  let fallidos = 0;
  const procesadas = new Set<string>();
  const erroresSet = new Set<string>();
  const registrarError = (msg: string) => {
    if (msg && erroresSet.size < 5) erroresSet.add(msg.slice(0, 220));
  };

  let mapaR2PorEtag: Map<string, { key: string; url: string }> | null = null;

  try {
    // Fase 1: data-URI base64
    while (Date.now() - inicio < PRESUPUESTO_MS) {
      const { data: filas, error } = await supabaseAdmin
        .from("respuestas_rapidas")
        .select("id, tipo, titulo, contenido, creado_en, hash_bytes")
        .in("tipo", TIPOS_BINARIOS)
        .like("contenido", "data:%")
        .order("creado_en", { ascending: true })
        .limit(LOTE + procesadas.size);
      if (error) {
        if (esColumnaInexistente(error)) {
          const conteo = await contarPendientes();
          return NextResponse.json(
            {
              error: "Falta aplicar la migración 20260917_respuestas_rapidas_a_storage.sql (columna hash_bytes).",
              migrados,
              duplicados,
              fallidos,
              pendientes: conteo ? conteo.base64 : null,
              pendientes_supabase: conteo ? conteo.supabaseStorage : null,
            },
            { status: 500 }
          );
        }
        throw new Error(error.message);
      }

      const pendientesLote = (filas || []).filter((f: any) => !procesadas.has(String(f.id)));
      if (pendientesLote.length === 0) break;

      for (const fila of pendientesLote.slice(0, LOTE)) {
        if (Date.now() - inicio >= PRESUPUESTO_MS) break;
        procesadas.add(String(fila.id));

        const parseado = parsearDataUri(String(fila.contenido || ""));
        if (!parseado) {
          fallidos += 1;
          registrarError("data-URI inválido en la respuesta rápida");
          continue;
        }

        const hash =
          (typeof fila.hash_bytes === "string" && fila.hash_bytes) ||
          createHash("md5").update(parseado.bytes).digest("hex");

        const subida = await subirMediaAStorageConDetalle(parseado.bytes, parseado.mime, fila.titulo || "respuesta-rapida", {
          carpeta: CARPETA_RESPUESTAS_RAPIDAS,
          hash,
          soloExterno: s3Activo,
        });

        if (!subida.url) {
          fallidos += 1;
          registrarError(subida.error || "No se pudo subir el archivo");
          continue;
        }

        const { error: errorUpdate } = await actualizarFilaBiblioteca(supabaseAdmin, String(fila.id), {
          tipo: String(fila.tipo),
          contenido: subida.url,
          hash_bytes: hash,
        });

        if (errorUpdate && esDuplicadoDeIndice(errorUpdate)) {
          const { error: errorBorrar } = await supabaseAdmin
            .from("respuestas_rapidas")
            .delete()
            .eq("id", fila.id);
          if (errorBorrar) {
            console.error("[migrar-rr] No se pudo eliminar el duplicado:", errorBorrar.message);
            fallidos += 1;
            registrarError(errorBorrar.message);
          } else {
            duplicados += 1;
          }
          continue;
        }
        if (errorUpdate) {
          fallidos += 1;
          registrarError(errorUpdate.message);
          console.error("[migrar-rr] No se pudo actualizar la fila:", errorUpdate.message);
          continue;
        }
        migrados += 1;
      }

      if (fallidos > 0 && migrados === 0 && duplicados === 0) break;
    }

    // Fase 2: URLs de Supabase Storage → R2/S3
    while (incluirSupabaseStorage && Date.now() - inicio < PRESUPUESTO_MS) {
      if (fallidos > 0 && migrados === 0 && duplicados === 0) break;

      const { data: filasSb, error: errSb } = await supabaseAdmin
        .from("respuestas_rapidas")
        .select("id, tipo, titulo, contenido, creado_en, hash_bytes")
        .in("tipo", TIPOS_BINARIOS)
        .like("contenido", "%/storage/v1/object/public/%")
        .order("creado_en", { ascending: true })
        .limit(LOTE_SUPABASE + procesadas.size);
      if (errSb) throw new Error(errSb.message);

      const pendientesSb = (filasSb || []).filter((f: any) => !procesadas.has(String(f.id)));
      if (pendientesSb.length === 0) break;

      for (const fila of pendientesSb.slice(0, LOTE_SUPABASE)) {
        if (Date.now() - inicio >= PRESUPUESTO_MS) break;
        procesadas.add(String(fila.id));

        const urlOrigen = String(fila.contenido || "").trim();
        let descargado = await descargarAdjuntoDeStorage(urlOrigen);
        let vinoDeSupabase = Boolean(descargado);

        if (!descargado) {
          // Intentar descarga autenticada con service_role en caso de lectura pública bloqueada
          const rutaSb = rutaEnBucket(urlOrigen, BUCKET_MEDIA);
          if (rutaSb) {
            const { data: blobSb } = await supabaseAdmin.storage.from(BUCKET_MEDIA).download(rutaSb);
            if (blobSb) {
              const bytes = new Uint8Array(await blobSb.arrayBuffer());
              if (bytes.length > 0) {
                const mime = (blobSb.type || "").split(";")[0].trim().toLowerCase() ||
                  mimeDesdeUrl(urlOrigen, fila.tipo === "audio" ? "audio/ogg" : "image/jpeg");
                descargado = { bytes, mime };
                vinoDeSupabase = true;
              }
            }
          }
        }

        let nuevaUrl: string | null = null;
        let hashFinal: string | null = hashDeFila(fila, urlOrigen);

        if (!descargado && hashFinal) {
          // Si ya fue migrado a R2 por `migrar-media-storage` (y borrado de Supabase Storage),
          // recuperamos los bytes desde R2 buscando por su MD5 (ETag).
          if (!mapaR2PorEtag) {
            const hashesBatch = new Set<string>();
            for (const f of pendientesSb) {
              const h = hashDeFila(f, String(f.contenido || ""));
              if (h) hashesBatch.add(h);
            }
            mapaR2PorEtag = await buscarObjetosPorETagEnS3(hashesBatch);
          }

          const enR2 = mapaR2PorEtag.get(hashFinal);
          if (enR2) {
            if (enR2.key.startsWith(`${CARPETA_RESPUESTAS_RAPIDAS}/`)) {
              nuevaUrl = enR2.url;
            } else {
              const deR2 = await descargarObjetoDeS3PorKey(enR2.key);
              if (deR2) {
                const mime =
                  deR2.mime && deR2.mime !== "application/octet-stream"
                    ? deR2.mime
                    : mimeDesdeUrl(urlOrigen, fila.tipo === "audio" ? "audio/ogg" : "image/jpeg");
                descargado = { bytes: deR2.bytes, mime };
              }
            }
          }
        }

        if (!nuevaUrl) {
          if (!descargado) {
            fallidos += 1;
            registrarError(`No se pudo descargar de Supabase Storage ni recuperar en R2 (${fila.titulo || fila.id})`);
            continue;
          }

          hashFinal = hashFinal || createHash("md5").update(descargado.bytes).digest("hex");
          const mimeReal =
            descargado.mime && descargado.mime !== "application/octet-stream"
              ? descargado.mime
              : mimeDesdeUrl(urlOrigen, fila.tipo === "audio" ? "audio/ogg" : "image/jpeg");

          const subida = await subirMediaAStorageConDetalle(descargado.bytes, mimeReal, fila.titulo || "respuesta-rapida", {
            carpeta: CARPETA_RESPUESTAS_RAPIDAS,
            hash: hashFinal,
            soloExterno: true,
          });

          if (!subida.url || !esUrlDeAlmacenamientoExterno(subida.url) || subida.url === urlOrigen) {
            fallidos += 1;
            registrarError(subida.error || "Falló la subida a R2/S3");
            continue;
          }
          nuevaUrl = subida.url;
        }

        const { error: errorUpdate } = await actualizarFilaBiblioteca(supabaseAdmin, String(fila.id), {
          tipo: String(fila.tipo),
          contenido: nuevaUrl,
          hash_bytes: hashFinal || undefined,
        });

        if (errorUpdate && esDuplicadoDeIndice(errorUpdate)) {
          const { error: errorBorrar } = await supabaseAdmin
            .from("respuestas_rapidas")
            .delete()
            .eq("id", fila.id);
          if (errorBorrar) {
            fallidos += 1;
            registrarError(errorBorrar.message);
          } else {
            duplicados += 1;
          }
        } else if (errorUpdate) {
          fallidos += 1;
          registrarError(errorUpdate.message);
          continue;
        } else {
          migrados += 1;
        }

        if (borrarOrigen && vinoDeSupabase) {
          const [{ count: cRr }, { count: cMsg }] = await Promise.all([
            supabaseAdmin
              .from("respuestas_rapidas")
              .select("id", { count: "exact", head: true })
              .eq("contenido", urlOrigen),
            supabaseAdmin
              .from("mensajes")
              .select("id", { count: "exact", head: true })
              .eq("url_archivo", urlOrigen),
          ]);
          if ((cRr ?? 0) === 0 && (cMsg ?? 0) === 0) {
            await borrarMediaDeStorage(urlOrigen);
          }
        }
      }

      if (fallidos > 0 && migrados === 0 && duplicados === 0) break;
    }
  } catch (e: any) {
    console.error("[migrar-rr] Error migrando:", e?.message || e);
    const conteo = await contarPendientes();
    return NextResponse.json(
      {
        ok: false,
        error: e?.message || "Error migrando las respuestas rápidas.",
        errores: Array.from(erroresSet),
        migrados,
        duplicados,
        fallidos,
        pendientes: conteo ? conteo.base64 : null,
        pendientes_supabase: conteo ? conteo.supabaseStorage : null,
      },
      { status: 500 }
    );
  }

  const conteo = await contarPendientes();
  const errores = Array.from(erroresSet);
  return NextResponse.json({
    ok: migrados > 0 || duplicados > 0 || fallidos === 0,
    migrados,
    duplicados,
    fallidos,
    ...(errores.length > 0 ? { errores } : {}),
    pendientes: conteo ? conteo.base64 : null,
    pendientes_supabase: conteo ? conteo.supabaseStorage : null,
    almacenamiento: s3Activo ? "s3" : "supabase",
  });
}
