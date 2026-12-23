import { supabaseAdmin } from "./supabase-admin";
import {
  BUCKET_MEDIA,
  type OpcionesRuta,
  borrarObjetoDelBucket,
  parsearDataUri,
  rutaDeObjeto,
  subirBytesAStorage,
} from "./media-format";
import {
  almacenamientoExternoConfigurado,
  borrarObjetoDeS3,
  buscarObjetosPorETagEnS3,
  descargarObjetoDeS3PorKey,
  esUrlDeAlmacenamientoExterno,
  obtenerConfigS3,
  probarConexionS3,
  subirBytesAS3ConDetalle,
} from "./s3-storage";

/**
 * Subida de adjuntos desde el SERVIDOR.
 *
 * Prioridad de almacenamiento:
 *   1. Si está configurado un bucket S3-compatible / Cloudflare R2 / MinIO
 *      (`MEDIA_S3_ENDPOINT`, `MEDIA_S3_ACCESS_KEY_ID`, etc.), se sube allí
 *      para que el Egress sea 0 GB en Supabase.
 *   2. De lo contrario, se usa el bucket `media-mensajes` de Supabase Storage
 *      (servido luego con caché de CDN vía `/api/media/download`).
 */

export {
  BUCKET_MEDIA,
  CARPETA_MENSAJES,
  CARPETA_RESPUESTAS_RAPIDAS,
  esDataUri,
  esUrlDeStorage,
  extensionPorMime,
  mimeDesdeUrl,
  nombreDesdeUrl,
  parsearDataUri,
  rutaDeObjeto,
  rutaEnBucket,
} from "./media-format";

export {
  almacenamientoExternoConfigurado,
  buscarObjetosPorETagEnS3,
  descargarObjetoDeS3PorKey,
  esUrlDeAlmacenamientoExterno,
  probarConexionS3,
} from "./s3-storage";

export async function subirMediaAStorageConDetalle(
  bytes: Uint8Array,
  mime: string,
  nombreBase = "adjunto",
  opciones: OpcionesRuta & { soloExterno?: boolean } = {}
): Promise<{ url: string | null; error?: string }> {
  const { soloExterno, ...rutaOpts } = opciones;
  const opts: OpcionesRuta = { ...rutaOpts, nombreBase };
  if (almacenamientoExternoConfigurado()) {
    const ruta = rutaDeObjeto(mime, opts);
    const resS3 = await subirBytesAS3ConDetalle(bytes, mime, ruta);
    if (resS3.url) return { url: resS3.url };
    if (soloExterno) {
      return { url: null, error: resS3.error || "Falló la subida a R2/S3." };
    }
  } else if (soloExterno) {
    return { url: null, error: "Almacenamiento externo S3/R2 no configurado." };
  }
  const urlSb = await subirBytesAStorage(supabaseAdmin, bytes, mime, opts);
  return urlSb
    ? { url: urlSb }
    : { url: null, error: "Falló la subida a Supabase Storage." };
}

export async function subirMediaAStorage(
  bytes: Uint8Array,
  mime: string,
  nombreBase = "adjunto",
  opciones: OpcionesRuta & { soloExterno?: boolean } = {}
): Promise<string | null> {
  const res = await subirMediaAStorageConDetalle(bytes, mime, nombreBase, opciones);
  return res.url;
}

/** Borra un adjunto tanto si vive en S3/R2 externo como en Supabase Storage. */
export async function borrarMediaDeStorage(url: string): Promise<boolean> {
  if (!url) return false;
  if (esUrlDeAlmacenamientoExterno(url)) {
    return borrarObjetoDeS3(url);
  }
  return borrarObjetoDelBucket(supabaseAdmin as any, url);
}

/**
 * Convierte un data-URI en URL de Storage. Si algo falla devuelve el data-URI
 * original para que el mensaje nunca pierda su adjunto.
 */
export async function dataUriAStorage(dataUri: string, nombreBase = "adjunto"): Promise<string> {
  const parseado = parsearDataUri(dataUri);
  if (!parseado) return dataUri;
  const url = await subirMediaAStorage(parseado.bytes, parseado.mime, nombreBase);
  return url || dataUri;
}

// Caché en memoria (LRU sencillo) para evitar descargar repetidamente desde
// Supabase Storage el mismo audio/imagen cuando se envía la misma respuesta rápida.
const MAX_CACHE_ENTRADAS = 24;
const MAX_CACHE_BYTES = 2 * 1024 * 1024;
const CACHE_TTL_MS = 15 * 60_000;
const cacheAdjuntos = new Map<string, { bytes: Uint8Array; mime: string; expira: number }>();

/**
 * Descarga un adjunto que YA está en Storage (S3/R2 o Supabase Storage),
 * validando el origen para evitar SSRF.
 */
export async function descargarAdjuntoDeStorage(
  url: string
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const destino = new URL(url);
    const origenLocal = new URL(
      process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "https://zcljlddtcoyfyvshlyfk.supabase.co"
    );
    const esSupabaseLocal =
      destino.origin === origenLocal.origin &&
      destino.pathname.startsWith(`/storage/v1/object/public/${BUCKET_MEDIA}/`);
    const cfgS3 = obtenerConfigS3();
    const esExternoS3 = Boolean(cfgS3 && url.startsWith(`${cfgS3.publicUrl}/`));

    if (!esSupabaseLocal && !esExternoS3) return null;

    const ahora = Date.now();
    const hit = cacheAdjuntos.get(url);
    if (hit && hit.expira > ahora) {
      return { bytes: hit.bytes, mime: hit.mime };
    }
    if (hit) cacheAdjuntos.delete(url);

    const respuesta = await fetch(destino.toString());
    if (!respuesta.ok) {
      console.error(`[media] Storage respondió ${respuesta.status} al descargar el adjunto.`);
      return null;
    }
    const bytes = new Uint8Array(await respuesta.arrayBuffer());
    if (!bytes.length) return null;
    const mime = (respuesta.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";

    if (bytes.byteLength <= MAX_CACHE_BYTES) {
      if (cacheAdjuntos.size >= MAX_CACHE_ENTRADAS) {
        const primeraClave = cacheAdjuntos.keys().next().value;
        if (primeraClave) cacheAdjuntos.delete(primeraClave);
      }
      cacheAdjuntos.set(url, { bytes, mime, expira: ahora + CACHE_TTL_MS });
    }

    return { bytes, mime };
  } catch (e: any) {
    console.error("[media] No se pudo descargar el adjunto de Storage:", e?.message || e);
    return null;
  }
}
