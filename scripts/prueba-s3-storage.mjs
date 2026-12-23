#!/usr/bin/env node
/**
 * Pruebas para redirección de Storage/Egress fuera de Supabase:
 *   1. `s3-storage.ts` (firma AWS4, subida PUT, borrado DELETE, detección de URL)
 *   2. `media-format.ts` (`esUrlDeStorage` reconoce URLs externas R2/S3)
 *   3. `download-media.ts` (`urlMediaConCache` redirige sólo Supabase Storage al
 *      proxy cacheado por Vercel CDN, sin tocar Chatwoot ni R2/S3).
 *
 * Uso: node scripts/prueba-s3-storage.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function cargarTs(relPath, reemplazos = []) {
  let src = fs.readFileSync(path.join(raiz, relPath), "utf8");
  for (const [buscar, poner] of reemplazos) {
    src = src.replaceAll(buscar, poner);
  }
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
}

// 1) Sin variables → desactivado
delete process.env.MEDIA_S3_ENDPOINT;
delete process.env.R2_ENDPOINT;
delete process.env.S3_ENDPOINT;
const s3Mod = await cargarTs("src/lib/s3-storage.ts");
assert.equal(s3Mod.almacenamientoExternoConfigurado(), false);

// 2) Con variables R2/S3 → activo y firma AWS4 válida
process.env.MEDIA_S3_ENDPOINT = "https://123456.r2.cloudflarestorage.com";
process.env.MEDIA_S3_BUCKET = "templo-media";
process.env.MEDIA_S3_ACCESS_KEY_ID = "AKIA_TEST_KEY";
process.env.MEDIA_S3_SECRET_ACCESS_KEY = "SECRET_TEST_KEY_123456";
process.env.MEDIA_S3_PUBLIC_URL = "https://media.templomistico.com";
process.env.MEDIA_S3_REGION = "auto";

assert.equal(s3Mod.almacenamientoExternoConfigurado(), true);

const cfg = s3Mod.obtenerConfigS3();
assert.ok(cfg);
const firma = s3Mod.firmarPeticionS3({
  method: "PUT",
  cfg,
  objectKey: "mensajes/2026-12/nota_de_voz.ogg",
  payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  contentType: "audio/ogg",
  cacheControl: "public, max-age=31536000, immutable",
  fecha: new Date("2026-12-21T10:00:00.000Z"),
});

assert.equal(firma.url, "https://123456.r2.cloudflarestorage.com/templo-media/mensajes/2026-12/nota_de_voz.ogg");
assert.match(
  firma.headers.Authorization,
  /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/20261221\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/
);
assert.equal(firma.headers["x-amz-date"], "20261221T100000Z");

// 3) Mock fetch para PUT y DELETE
const llamadasFetch = [];
const fetchOrig = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  llamadasFetch.push({ url: String(url), method: init.method || "GET", headers: init.headers || {} });
  return { ok: true, status: init.method === "DELETE" ? 204 : 200, text: async () => "" };
};

try {
  const urlSubida = await s3Mod.subirBytesAS3(new Uint8Array([1, 2, 3, 4]), "audio/ogg", "mensajes/2026-12/prueba.ogg");
  assert.equal(urlSubida, "https://media.templomistico.com/mensajes/2026-12/prueba.ogg");
  assert.equal(llamadasFetch[0].method, "PUT");
  assert.equal(s3Mod.esUrlDeAlmacenamientoExterno(urlSubida), true);
  assert.equal(s3Mod.esUrlDeAlmacenamientoExterno("https://otro.com/x.ogg"), false);

  const borrado = await s3Mod.borrarObjetoDeS3(urlSubida);
  assert.equal(borrado, true);
  assert.equal(llamadasFetch[1].method, "DELETE");

  // 3b) probarConexionS3 ok (PUT + DELETE)
  const pruebaOk = await s3Mod.probarConexionS3();
  assert.equal(pruebaOk.ok, true);
  assert.equal(llamadasFetch[2].method, "PUT");
  assert.equal(llamadasFetch[3].method, "DELETE");
} finally {
  globalThis.fetch = fetchOrig;
}

// 3c) Auto-limpieza de endpoint si viene con `/<bucket>` al final (caso común en R2)
process.env.MEDIA_S3_ENDPOINT = "https://123456.r2.cloudflarestorage.com/templo-media";
const cfgConSufijo = s3Mod.obtenerConfigS3();
assert.equal(cfgConSufijo?.endpoint, "https://123456.r2.cloudflarestorage.com");
process.env.MEDIA_S3_ENDPOINT = "https://123456.r2.cloudflarestorage.com";

// 3d) Error en R2: subirBytesAS3ConDetalle devuelve el detalle y probarConexionS3 reporta ok=false
globalThis.fetch = async () => ({
  ok: false,
  status: 403,
  statusText: "Forbidden",
  text: async () => "<Code>SignatureDoesNotMatch</Code>",
});
try {
  const resErr = await s3Mod.subirBytesAS3ConDetalle(new Uint8Array([1, 2]), "audio/ogg", "mensajes/x.ogg");
  assert.equal(resErr.url, null);
  assert.match(resErr.error || "", /403/);
  assert.match(resErr.error || "", /SignatureDoesNotMatch/);

  const pruebaErr = await s3Mod.probarConexionS3();
  assert.equal(pruebaErr.ok, false);
  assert.match(pruebaErr.error || "", /403/);
} finally {
  globalThis.fetch = fetchOrig;
}

// 3e) ListObjectsV2 por ETag (recuperación de respuestas rápidas ya migradas a R2) + descargarObjetoDeS3PorKey
const firmaList = s3Mod.firmarPeticionS3({
  method: "GET",
  cfg,
  objectKey: "",
  payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  queryParams: { "list-type": "2", "max-keys": "1000" },
  fecha: new Date("2026-12-21T10:00:00.000Z"),
});
assert.equal(firmaList.url, "https://123456.r2.cloudflarestorage.com/templo-media?list-type=2&max-keys=1000");

let paginaLista = 0;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes("list-type=2")) {
    paginaLista += 1;
    if (paginaLista === 1) {
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0" encoding="UTF-8"?>
          <ListBucketResult>
            <IsTruncated>true</IsTruncated>
            <NextContinuationToken>tok-2</NextContinuationToken>
            <Contents>
              <Key>mensajes/2026-12/123-nota_de_voz.ogg</Key>
              <ETag>&quot;d2724a85d98773fc1db093e90c58d97f&quot;</ETag>
            </Contents>
          </ListBucketResult>`,
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => `<?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult>
          <IsTruncated>false</IsTruncated>
          <Contents>
            <Key>respuestas-rapidas/faf3b01ead5940851b0a20cc2a73f99b.ogg</Key>
            <ETag>"faf3b01ead5940851b0a20cc2a73f99b"</ETag>
          </Contents>
        </ListBucketResult>`,
    };
  }
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "audio/ogg" }),
    arrayBuffer: async () => new Uint8Array([79, 103, 103, 83]).buffer,
  };
};
try {
  const encontrados = await s3Mod.buscarObjetosPorETagEnS3(
    new Set(["d2724a85d98773fc1db093e90c58d97f", "faf3b01ead5940851b0a20cc2a73f99b"])
  );
  assert.equal(encontrados.size, 2);
  assert.equal(
    encontrados.get("d2724a85d98773fc1db093e90c58d97f")?.key,
    "mensajes/2026-12/123-nota_de_voz.ogg"
  );
  assert.equal(
    encontrados.get("faf3b01ead5940851b0a20cc2a73f99b")?.url,
    "https://media.templomistico.com/respuestas-rapidas/faf3b01ead5940851b0a20cc2a73f99b.ogg"
  );

  const descargado = await s3Mod.descargarObjetoDeS3PorKey("mensajes/2026-12/123-nota_de_voz.ogg");
  assert.ok(descargado);
  assert.equal(descargado.mime, "audio/ogg");
  assert.equal(descargado.bytes.length, 4);
} finally {
  globalThis.fetch = fetchOrig;
}

// 4) media-format.ts reconoce URLs externas R2/S3 además de Supabase Storage
const mfMod = await cargarTs("src/lib/media-format.ts");
assert.equal(mfMod.esUrlDeStorage("https://media.templomistico.com/mensajes/2026-12/prueba.ogg"), true);
assert.equal(
  mfMod.esUrlDeStorage("https://zcljlddtcoyfyvshlyfk.supabase.co/storage/v1/object/public/media-mensajes/mensajes/a.jpg"),
  true
);
assert.equal(mfMod.esUrlDeStorage("https://crmesteban.duckdns.org/rails/active_storage/blobs/a.ogg"), false);

// 5) urlMediaConCache redirige sólo Supabase Storage en web (no Chatwoot ni R2)
const dmMod = await cargarTs("src/lib/download-media.ts", [
  ['import { Capacitor } from "@capacitor/core";', "const Capacitor = { isNativePlatform: () => false };"],
]);
globalThis.window = { location: { protocol: "https:", origin: "https://templo-mistico-crm.vercel.app" } };
const urlSb = "https://zcljlddtcoyfyvshlyfk.supabase.co/storage/v1/object/public/media-mensajes/mensajes/2026-10/foto.jpg";
const urlR2 = "https://media.templomistico.com/mensajes/2026-12/foto.jpg";
const urlCw = "https://crmesteban.duckdns.org/rails/active_storage/blobs/redirect/abc/nota.ogg";

assert.equal(dmMod.esUrlSupabaseStorage(urlSb), true);
assert.equal(dmMod.esUrlSupabaseStorage(urlR2), false);
assert.equal(
  dmMod.urlMediaConCache(urlSb),
  `/api/media/download?url=${encodeURIComponent(urlSb)}`
);
assert.equal(dmMod.urlMediaConCache(urlR2), urlR2);
assert.equal(dmMod.urlMediaConCache(urlCw), urlCw);
assert.equal(dmMod.urlMediaConCache("data:image/png;base64,AAA"), "data:image/png;base64,AAA");
delete globalThis.window;

console.log("✅ Pruebas de redirección de Storage / Egress S3-R2-CDN OK (todas pasaron)");
