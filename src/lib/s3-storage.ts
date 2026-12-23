import { createHash, createHmac } from "node:crypto";

/**
 * Cliente ligero S3-compatible (Cloudflare R2, MinIO en VPS propio, Backblaze B2, AWS S3)
 * usando únicamente `node:crypto` + `fetch`, sin SDKs pesados.
 *
 * Permite redirigir fuera de Supabase Storage todos los adjuntos (audios, fotos,
 * stickers, respuestas rápidas) hacia un almacenamiento con Egress gratuito ($0/GB
 * en Cloudflare R2 o en el propio servidor VPS).
 *
 * Variables de entorno aceptadas (cualquiera de los prefijos MEDIA_S3_*, R2_* o S3_*):
 *   - MEDIA_S3_ENDPOINT        (ej. https://<accountid>.r2.cloudflarestorage.com o https://s3.tuservidor.com)
 *   - MEDIA_S3_BUCKET          (por defecto "media-mensajes")
 *   - MEDIA_S3_ACCESS_KEY_ID
 *   - MEDIA_S3_SECRET_ACCESS_KEY
 *   - MEDIA_S3_PUBLIC_URL      (ej. https://media.tudominio.com o https://pub-xxx.r2.dev)
 *   - MEDIA_S3_REGION          (por defecto "auto")
 */

export interface ConfigS3 {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
  region: string;
}

function env(...nombres: string[]): string {
  for (const n of nombres) {
    const v = (process.env[n] || "").trim();
    if (v) return v;
  }
  return "";
}

export function obtenerConfigS3(): ConfigS3 | null {
  let endpoint = env("MEDIA_S3_ENDPOINT", "R2_ENDPOINT", "S3_ENDPOINT").replace(/\/+$/, "");
  const accessKeyId = env("MEDIA_S3_ACCESS_KEY_ID", "R2_ACCESS_KEY_ID", "S3_ACCESS_KEY_ID");
  const secretAccessKey = env("MEDIA_S3_SECRET_ACCESS_KEY", "R2_SECRET_ACCESS_KEY", "S3_SECRET_ACCESS_KEY");
  const publicUrl = env("MEDIA_S3_PUBLIC_URL", "R2_PUBLIC_URL", "S3_PUBLIC_URL").replace(/\/+$/, "");
  if (!endpoint || !accessKeyId || !secretAccessKey || !publicUrl) return null;

  const bucket = env("MEDIA_S3_BUCKET", "R2_BUCKET", "S3_BUCKET") || "media-mensajes";
  const region = env("MEDIA_S3_REGION", "R2_REGION", "S3_REGION") || "auto";

  // Error frecuente en Cloudflare R2: copiar la URL S3 del bucket que ya
  // termina en `/<bucket>` (ej. `https://<id>.r2.cloudflarestorage.com/templo-media`).
  // Como `firmarPeticionS3` añade `/<bucket>/<key>`, limpiamos ese sufijo aquí.
  try {
    const parsed = new URL(endpoint);
    const sufijo = `/${bucket}`;
    const pathSinBarra = parsed.pathname.replace(/\/+$/, "");
    if (pathSinBarra === sufijo) {
      endpoint = parsed.origin;
    }
  } catch {
    /* si la URL es inválida fallará al hacer fetch y reportará el detalle */
  }

  return { endpoint, bucket, accessKeyId, secretAccessKey, publicUrl, region };
}

export function almacenamientoExternoConfigurado(): boolean {
  return Boolean(obtenerConfigS3());
}

export function esUrlDeAlmacenamientoExterno(valor: unknown): valor is string {
  if (typeof valor !== "string" || !valor) return false;
  const cfg = obtenerConfigS3();
  if (!cfg) return false;
  return valor.startsWith(`${cfg.publicUrl}/`);
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeRfc3986Segment(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeRfc3986Path(path: string): string {
  return path.split("/").map(encodeRfc3986Segment).join("/");
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function firmarPeticionS3(params: {
  method: "PUT" | "DELETE" | "GET" | "HEAD";
  cfg: ConfigS3;
  objectKey: string;
  payloadHash: string;
  contentType?: string;
  cacheControl?: string;
  queryParams?: Record<string, string>;
  fecha?: Date;
}): { url: string; headers: Record<string, string> } {
  const { method, cfg, objectKey, payloadHash, contentType, cacheControl } = params;
  const ahora = params.fecha || new Date();
  const iso = ahora.toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const fechaCorta = iso.slice(0, 8);

  const endpointUrl = new URL(cfg.endpoint);
  const keyLimpia = objectKey.replace(/^\/+/, "");
  const basePath = endpointUrl.pathname.replace(/\/$/, "");
  const rawPath = keyLimpia ? `${basePath}/${cfg.bucket}/${keyLimpia}` : `${basePath}/${cfg.bucket}`;
  const canonicalUri = encodeRfc3986Path(rawPath);

  const qp = params.queryParams || {};
  const canonicalQueryString = Object.keys(qp)
    .sort()
    .map((k) => `${encodeRfc3986Segment(k)}=${encodeRfc3986Segment(qp[k])}`)
    .join("&");
  const fullUrl = canonicalQueryString
    ? `${endpointUrl.origin}${canonicalUri}?${canonicalQueryString}`
    : `${endpointUrl.origin}${canonicalUri}`;

  const rawHeaders: Record<string, string> = {
    host: endpointUrl.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": iso,
  };
  if (contentType) rawHeaders["content-type"] = contentType;
  if (cacheControl) rawHeaders["cache-control"] = cacheControl;

  const sortedKeys = Object.keys(rawHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${rawHeaders[k].trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${fechaCorta}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    iso,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, fechaCorta);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    ...rawHeaders,
    Authorization: authorization,
  };
  delete headers.host; // fetch fija Host automáticamente

  return { url: fullUrl, headers };
}

/** Sube un archivo al almacenamiento S3/R2 externo y devuelve `{ url, error }`. */
export async function subirBytesAS3ConDetalle(
  bytes: Uint8Array,
  mime: string,
  ruta: string
): Promise<{ url: string | null; error?: string }> {
  const cfg = obtenerConfigS3();
  if (!cfg) return { url: null, error: "Almacenamiento externo S3/R2 no configurado." };

  try {
    const contentType = mime.split(";")[0].trim() || "application/octet-stream";
    const cacheControl = "public, max-age=31536000, immutable";
    const payloadHash = sha256Hex(bytes);
    const { url, headers } = firmarPeticionS3({
      method: "PUT",
      cfg,
      objectKey: ruta,
      payloadHash,
      contentType,
      cacheControl,
    });

    const resp = await fetch(url, {
      method: "PUT",
      headers,
      body: Buffer.from(bytes),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      const detalle = `R2/S3 PUT respondió ${resp.status}: ${txt.slice(0, 180) || resp.statusText}`;
      console.error(`[s3-storage] PUT ${ruta} falló (${resp.status}): ${txt.slice(0, 180)}`);
      return { url: null, error: detalle };
    }

    const keyLimpia = ruta.replace(/^\/+/, "");
    return { url: `${cfg.publicUrl}/${encodeRfc3986Path(keyLimpia)}` };
  } catch (e: any) {
    const detalle = e?.message || "Error de red subiendo a S3/R2";
    console.error("[s3-storage] Error subiendo a S3/R2:", detalle);
    return { url: null, error: detalle };
  }
}

/** Sube un archivo al almacenamiento S3/R2 externo y devuelve su URL pública. */
export async function subirBytesAS3(
  bytes: Uint8Array,
  mime: string,
  ruta: string
): Promise<string | null> {
  const res = await subirBytesAS3ConDetalle(bytes, mime, ruta);
  return res.url;
}

/** Prueba real de escritura y borrado contra el bucket S3/R2 configurado. */
export async function probarConexionS3(): Promise<{
  ok: boolean;
  error?: string;
  endpoint?: string;
  bucket?: string;
  publicUrl?: string;
}> {
  const cfg = obtenerConfigS3();
  if (!cfg) {
    return {
      ok: false,
      error: "Faltan variables MEDIA_S3_ENDPOINT, MEDIA_S3_ACCESS_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY o MEDIA_S3_PUBLIC_URL.",
    };
  }
  const pruebaRuta = `_diagnostico/test-${Date.now()}.txt`;
  const sub = await subirBytesAS3ConDetalle(
    new TextEncoder().encode("ok-templo-r2"),
    "text/plain",
    pruebaRuta
  );
  if (!sub.url) {
    return {
      ok: false,
      error: sub.error || "Falló la subida de prueba a R2/S3.",
      endpoint: cfg.endpoint,
      bucket: cfg.bucket,
      publicUrl: cfg.publicUrl,
    };
  }
  await borrarObjetoDeS3(sub.url);
  return {
    ok: true,
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    publicUrl: cfg.publicUrl,
  };
}

/** Elimina un objeto del almacenamiento externo S3/R2 si la URL le pertenece. */
export async function borrarObjetoDeS3(urlPublica: string): Promise<boolean> {
  const cfg = obtenerConfigS3();
  if (!cfg || !urlPublica.startsWith(`${cfg.publicUrl}/`)) return false;

  try {
    const keyCodificada = urlPublica.slice(cfg.publicUrl.length + 1).split(/[?#]/)[0];
    const objectKey = decodeURIComponent(keyCodificada);
    if (!objectKey) return false;

    const payloadHash = sha256Hex("");
    const { url, headers } = firmarPeticionS3({
      method: "DELETE",
      cfg,
      objectKey,
      payloadHash,
    });

    const resp = await fetch(url, { method: "DELETE", headers });
    return resp.ok || resp.status === 204 || resp.status === 404;
  } catch (e: any) {
    console.error("[s3-storage] Error borrando en S3/R2:", e?.message || e);
    return false;
  }
}

/**
 * Busca objetos en el bucket S3/R2 cuyo ETag (MD5 hex para subidas PUT simples)
 * coincida con alguno de los hashes solicitados. Útil para recuperar objetos
 * ya migrados a R2 cuando la URL original en Supabase Storage fue borrada.
 */
export async function buscarObjetosPorETagEnS3(
  hashes: Set<string>,
  opciones: { maxPaginas?: number } = {}
): Promise<Map<string, { key: string; url: string }>> {
  const resultado = new Map<string, { key: string; url: string }>();
  const cfg = obtenerConfigS3();
  const buscados = new Set(Array.from(hashes).map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (!cfg || buscados.size === 0) return resultado;

  const maxPaginas = opciones.maxPaginas ?? 40;
  let continuationToken = "";

  for (let pagina = 0; pagina < maxPaginas; pagina++) {
    const queryParams: Record<string, string> = { "list-type": "2", "max-keys": "1000" };
    if (continuationToken) queryParams["continuation-token"] = continuationToken;

    const { url, headers } = firmarPeticionS3({
      method: "GET",
      cfg,
      objectKey: "",
      payloadHash: sha256Hex(""),
      queryParams,
    });

    const resp = await fetch(url, { method: "GET", headers });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      console.error(`[s3-storage] ListObjectsV2 falló (${resp.status}): ${txt.slice(0, 180)}`);
      break;
    }

    const xml = await resp.text();
    const bloques = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
    for (const bloque of bloques) {
      const keyMatch = bloque.match(/<Key>([\s\S]*?)<\/Key>/);
      const etagMatch = bloque.match(/<ETag>([\s\S]*?)<\/ETag>/);
      if (!keyMatch || !etagMatch) continue;
      const key = decodeXmlEntities(keyMatch[1]);
      const etag = decodeXmlEntities(etagMatch[1]).replace(/["'\s]/g, "").toLowerCase();
      if (buscados.has(etag)) {
        const existente = resultado.get(etag);
        if (!existente || key.startsWith("respuestas-rapidas/")) {
          const keyLimpia = key.replace(/^\/+/, "");
          resultado.set(etag, {
            key: keyLimpia,
            url: `${cfg.publicUrl}/${encodeRfc3986Path(keyLimpia)}`,
          });
        }
      }
    }

    if (resultado.size >= buscados.size) break;
    const truncado = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
    const tokenMatch = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/);
    if (!truncado || !tokenMatch?.[1]) break;
    continuationToken = decodeXmlEntities(tokenMatch[1]);
  }

  return resultado;
}

/** Descarga un objeto directamente desde el bucket S3/R2 mediante petición firmada. */
export async function descargarObjetoDeS3PorKey(
  objectKey: string
): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const cfg = obtenerConfigS3();
  if (!cfg || !objectKey) return null;
  try {
    const keyLimpia = objectKey.replace(/^\/+/, "");
    const { url, headers } = firmarPeticionS3({
      method: "GET",
      cfg,
      objectKey: keyLimpia,
      payloadHash: sha256Hex(""),
    });
    const resp = await fetch(url, { method: "GET", headers });
    if (!resp.ok) return null;
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (!bytes.length) return null;
    const mime =
      (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    return { bytes, mime };
  } catch (e: any) {
    console.error("[s3-storage] Error leyendo objeto de S3/R2:", e?.message || e);
    return null;
  }
}
