/**
 * Prueba unitaria/integración de `src/lib/sync-evolution.ts` (con fetch simulado).
 * Ejecución: node scripts/prueba-evolution-directo.mjs
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

process.env.EVOLUTION_API_KEY = "evo-test-key";
process.env.EVOLUTION_API_URL = "https://evo.local";
process.env.EVOLUTION_INSTANCE = "personal";
process.env.SUPABASE_URL = "https://sb.local";
process.env.SUPABASE_SERVICE_ROLE_KEY = "sb-test-key";

// Estado simulado en memoria
const db = {
  clientes: [
    { id: "cli-1", telefono: "+573001112233", nombre: "Ana María", nombre_manual: "Ana VIP", foto_url: null },
  ],
  conversaciones: [
    {
      id: "conv-1",
      cliente_id: "cli-1",
      numero_whatsapp: "+573001112233",
      fuente: "evolution",
      ultimo_mensaje: "hola",
      ultimo_mensaje_en: "2026-12-01T10:00:00.000Z",
      ultimo_entrante_en: "2026-12-01T10:00:00.000Z",
      no_leidos: 0,
      ultimo_leido_en: "2026-12-01T10:00:00.000Z",
    },
  ],
  mensajes: [
    {
      id: "msg-crm-1",
      conversacion_id: "conv-1",
      tipo: "enviado",
      tipo_contenido: "texto",
      contenido: "Enviado desde CRM",
      url_archivo: null,
      creado_en: new Date(Date.now() - 10_000).toISOString(),
      whatsapp_message_id: null,
    },
  ],
  config_general: [],
  rpcNoLeidos: 0,
};

let evoState = "open";
const evoChats = [
  {
    remoteJid: "573001112233@s.whatsapp.net",
    conversationTimestamp: Math.floor(Date.now() / 1000) + 5,
    pushName: "Ana",
  },
];
const evoMessagesByJid = new Map([
  [
    "573001112233@s.whatsapp.net",
    [
      {
        key: { id: "WA-RECOVER-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
        message: { conversation: "Mensaje recuperado directo de Evolution" },
        messageTimestamp: Math.floor(Date.now() / 1000) + 5,
        pushName: "Ana",
      },
    ],
  ],
]);

let mediaDownloadCalls = 0;
const evoProfileByJid = new Map();

global.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(String(init.body)) : null;

  // --- Evolution API mock ---
  if (u.origin === "https://evo.local") {
    if (u.pathname === "/instance/connectionState/personal") {
      return new Response(JSON.stringify({ instance: { state: evoState } }), { status: 200 });
    }
    if (u.pathname === "/webhook/find/personal") {
      return new Response(JSON.stringify({ enabled: true, url: "https://crm.local/api/evolution/webhook" }), { status: 200 });
    }
    if (u.pathname === "/chat/getBase64FromMediaMessage/personal") {
      mediaDownloadCalls += 1;
      return new Response("Not Found", { status: 404 });
    }
    if (u.pathname === "/chat/findChats/personal") {
      return new Response(JSON.stringify(evoChats), { status: 200 });
    }
    if (u.pathname === "/chat/findContacts/personal") {
      const where = body?.where || {};
      if (!where.remoteJid && !where.id) {
        return new Response(
          JSON.stringify([
            {
              id: "cm6a7b105510419xyz",
              remoteJid: "44455566677788@lid",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/609363080_1488644643262855_560873053281366337_n.jpg?oh=abc&oe=def",
            },
            {
              id: "cm999realcontact01",
              remoteJid: "573228889900@s.whatsapp.net",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/999999999_1111111111111111_222222222222222222_n.jpg?oh=abc&oe=def",
            },
            {
              id: "cm888dualcontact01",
              remoteJid: "573119998877@s.whatsapp.net",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/888888888_3333333333333333_444444444444444444_n.jpg?oh=abc&oe=def",
            },
            {
              id: "cm888duallid01",
              remoteJid: "11223344556677@lid",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/888888888_3333333333333333_444444444444444444_n.jpg?oh=abc&oe=def",
            },
          ]),
          { status: 200 }
        );
      }
      if (where.remoteJid === "44455566677788@lid") {
        return new Response(
          JSON.stringify([
            {
              id: "cm6a7b105510419xyz",
              remoteJid: "44455566677788@lid",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/609363080_1488644643262855_560873053281366337_n.jpg?oh=xyz&oe=uvw",
            },
          ]),
          { status: 200 }
        );
      }
      if (where.remoteJid === "33344455566677@lid") {
        return new Response(
          JSON.stringify([
            {
              remoteJid: "33344455566677@lid",
              profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/999999999_1111111111111111_222222222222222222_n.jpg?oh=xyz&oe=uvw",
            },
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.pathname === "/chat/fetchProfile/personal") {
      const num = String(body?.number || "");
      const pic = evoProfileByJid.get(num);
      return new Response(JSON.stringify(pic ? { picture: pic } : []), { status: 200 });
    }
    if (u.pathname === "/chat/whatsappNumbers/personal") {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.pathname === "/chat/findMessages/personal") {
      const jid = body?.where?.key?.remoteJid;
      if (!jid) {
        const todos = Array.from(evoMessagesByJid.values()).flat();
        return new Response(JSON.stringify({ messages: { records: todos } }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: { records: evoMessagesByJid.get(jid) || [] } }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }

  // --- Supabase REST mock ---
  if (u.origin === "https://sb.local") {
    if (u.pathname === "/rest/v1/") {
      return new Response(
        JSON.stringify({
          definitions: {
            clientes: { properties: { id: {}, telefono: {}, telefono_display: {}, nombre: {}, nombre_manual: {}, foto_url: {}, estado: {}, actualizado_en: {} } },
            conversaciones: { properties: { id: {}, cliente_id: {}, numero_whatsapp: {}, fuente: {}, ultimo_mensaje: {}, ultimo_mensaje_en: {}, ultimo_entrante_en: {}, no_leidos: {}, ultimo_leido_en: {}, actualizado_en: {} } },
            mensajes: { properties: { id: {}, conversacion_id: {}, tipo: {}, tipo_contenido: {}, contenido: {}, url_archivo: {}, creado_en: {}, whatsapp_message_id: {} } },
            config_general: { properties: { clave: {}, valor: {}, descripcion: {}, actualizado_en: {} } },
          },
        }),
        { status: 200 }
      );
    }

    if (u.pathname === "/rest/v1/rpc/sincronizar_no_leidos") {
      db.rpcNoLeidos += 1;
      return new Response(null, { status: 204 });
    }

    if (u.pathname === "/rest/v1/config_general") {
      if (method === "GET") {
        const clave = u.searchParams.get("clave")?.replace(/^eq\./, "");
        const rows = db.config_general.filter((c) => !clave || c.clave === clave);
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (method === "POST") {
        for (const row of body) {
          const idx = db.config_general.findIndex((c) => c.clave === row.clave);
          if (idx >= 0) db.config_general[idx] = row;
          else db.config_general.push(row);
        }
        return new Response("", { status: 201 });
      }
    }

    if (u.pathname === "/rest/v1/clientes") {
      if (method === "GET") {
        const tel = u.searchParams.get("telefono")?.replace(/^eq\./, "");
        const foto = u.searchParams.get("foto_url")?.replace(/^ilike\./, "");
        let rows = db.clientes.filter((c) => !tel || c.telefono === tel);
        if (foto) {
          const needle = foto.replace(/\*/g, "").toLowerCase();
          rows = rows.filter((c) => String(c.foto_url || "").toLowerCase().includes(needle));
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (method === "POST") {
        const row = { id: `cli-${db.clientes.length + 1}`, ...body[0] };
        db.clientes.push(row);
        return new Response(JSON.stringify([row]), { status: 201 });
      }
      if (method === "PATCH") {
        const id = u.searchParams.get("id")?.replace(/^eq\./, "");
        const row = db.clientes.find((c) => c.id === id);
        if (row) Object.assign(row, body);
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        const id = u.searchParams.get("id")?.replace(/^eq\./, "");
        db.clientes = db.clientes.filter((c) => c.id !== id);
        return new Response(null, { status: 204 });
      }
    }

    if (u.pathname === "/rest/v1/conversaciones") {
      if (method === "GET") {
        const cid = u.searchParams.get("cliente_id")?.replace(/^eq\./, "");
        const idIn = u.searchParams.get("id");
        let rows = db.conversaciones.filter((c) => !cid || c.cliente_id === cid);
        if (idIn?.startsWith("in.(")) {
          const set = new Set(idIn.slice(4, -1).split(",").map(decodeURIComponent));
          rows = rows.filter((c) => set.has(c.id));
        }
        rows = rows.map((c) => ({
          ...c,
          clientes: db.clientes.find((cl) => cl.id === c.cliente_id) || null,
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (method === "POST") {
        const row = { id: `conv-${db.conversaciones.length + 1}`, no_leidos: 0, ultimo_leido_en: null, ...body[0] };
        db.conversaciones.push(row);
        return new Response(JSON.stringify([row]), { status: 201 });
      }
      if (method === "PATCH") {
        const id = u.searchParams.get("id")?.replace(/^eq\./, "");
        const cid = u.searchParams.get("cliente_id")?.replace(/^eq\./, "");
        for (const row of db.conversaciones) {
          if ((id && row.id === id) || (cid && row.cliente_id === cid)) {
            Object.assign(row, body);
          }
        }
        return new Response(null, { status: 204 });
      }
    }

    if (u.pathname === "/rest/v1/mensajes") {
      if (method === "GET") {
        const convId = u.searchParams.get("conversacion_id")?.replace(/^eq\./, "");
        const waIn = u.searchParams.get("whatsapp_message_id");
        const urlFilter = u.searchParams.get("url_archivo");
        const creadoFilters = u.searchParams.getAll("creado_en");
        const orFilter = u.searchParams.get("or");
        let rows = db.mensajes.filter((m) => !convId || m.conversacion_id === convId);
        for (const cf of creadoFilters) {
          if (cf.startsWith("gte.")) {
            const minMs = Date.parse(cf.slice(4)) || 0;
            rows = rows.filter((m) => (Date.parse(m.creado_en) || 0) >= minMs);
          } else if (cf.startsWith("lte.")) {
            const maxMs = Date.parse(cf.slice(4)) || Infinity;
            rows = rows.filter((m) => (Date.parse(m.creado_en) || 0) <= maxMs);
          }
        }
        if (orFilter) {
          const decoded = decodeURIComponent(orFilter);
          const ventanas = [];
          const re = /creado_en\.gte\.([^,)]+),creado_en\.lte\.([^,)]+)/g;
          let m;
          while ((m = re.exec(decoded))) {
            ventanas.push([Date.parse(m[1]) || 0, Date.parse(m[2]) || Infinity]);
          }
          if (ventanas.length > 0) {
            rows = rows.filter((r) => {
              const t = Date.parse(r.creado_en) || 0;
              return ventanas.some(([a, b]) => t >= a && t <= b);
            });
          }
        }
        if (waIn?.startsWith("in.(")) {
          const set = new Set(waIn.slice(4, -1).split(",").map(decodeURIComponent));
          rows = rows.filter((m) => m.whatsapp_message_id && set.has(m.whatsapp_message_id));
        }
        if (urlFilter === "like.data:*") {
          rows = rows.filter((m) => typeof m.url_archivo === "string" && m.url_archivo.startsWith("data:"));
        } else if (urlFilter === "not.like.data:*") {
          rows = rows.filter((m) => typeof m.url_archivo !== "string" || !m.url_archivo.startsWith("data:"));
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (method === "POST") {
        for (const item of body) {
          if (
            item.whatsapp_message_id &&
            db.mensajes.some((m) => m.conversacion_id === item.conversacion_id && m.whatsapp_message_id === item.whatsapp_message_id)
          ) {
            return new Response(JSON.stringify({ code: "23505" }), { status: 409 });
          }
          db.mensajes.push({ id: `msg-${db.mensajes.length + 1}`, ...item });
        }
        return new Response(null, { status: 201 });
      }
      if (method === "PATCH") {
        const id = u.searchParams.get("id")?.replace(/^eq\./, "");
        const row = db.mensajes.find((m) => m.id === id);
        if (row) Object.assign(row, body);
        return new Response(null, { status: 204 });
      }
    }
  }

  return new Response("not found", { status: 404 });
};

const tmpDir = mkdtempSync(join(tmpdir(), "evo-test-"));
const outFile = join(tmpDir, "sync-evolution.mjs");
await esbuild.build({
  entryPoints: ["src/lib/sync-evolution.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: outFile,
});
const {
  diagnosticoEvolution,
  procesarWebhookEvolution,
  sincronizarEvolutionDirecto,
} = await import(pathToFileURL(outFile).href);

async function correr() {
  // 1) Webhook: mensaje entrante normal
  const r1 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-IN-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
      message: { conversation: "Hola desde mi teléfono" },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: "Ana",
    },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.mensajes_nuevos, 1);
  assert.equal(db.rpcNoLeidos, 1);
  console.log("✅ 1. Webhook mensaje entrante insertado y no_leidos recalculado");

  // 2) Webhook repetido (mismo whatsapp_message_id) -> 0 duplicados
  const r2 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-IN-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
      message: { conversation: "Hola desde mi teléfono" },
      messageTimestamp: Math.floor(Date.now() / 1000),
    },
  });
  assert.equal(r2.mensajes_nuevos, 0);
  console.log("✅ 2. Reintento con mismo whatsapp_message_id no duplica");

  // 3) Eco del mensaje enviado desde CRM (sin waId en BD) -> vincula whatsapp_message_id sin duplicar
  const r3 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-CRM-ECHO", remoteJid: "573001112233@s.whatsapp.net", fromMe: true },
      message: { conversation: "Enviado desde CRM" },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: "Mi Perfil Personal",
    },
  });
  assert.equal(r3.mensajes_nuevos, 0);
  assert.equal(r3.mensajes_vinculados, 1);
  assert.equal(db.mensajes.find((m) => m.id === "msg-crm-1")?.whatsapp_message_id, "WA-CRM-ECHO");
  assert.equal(db.clientes[0].nombre, "Ana María"); // nunca sobrescribe con pushName propio
  console.log("✅ 3. Eco de mensaje enviado desde CRM vincula ID sin duplicar ni pisar nombre");

  // 4) Mensaje nuevo con @lid + remoteJidAlt -> crea lead nuevo con teléfono real
  const r4 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: {
        id: "WA-LID-1",
        remoteJid: "12345678901234@lid",
        remoteJidAlt: "573159998877@s.whatsapp.net",
        fromMe: false,
      },
      message: { extendedTextMessage: { text: "Info de consulta" } },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: "Carlos Nuevo",
    },
  });
  assert.equal(r4.mensajes_nuevos, 1);
  assert.ok(db.clientes.some((c) => c.telefono === "+573159998877" && c.nombre === "Carlos Nuevo"));
  console.log("✅ 4. Resolución de @lid vía remoteJidAlt crea el lead con su número real");

  // 5) Evento connection.update -> guarda estado en config_general
  const r5 = await procesarWebhookEvolution({
    event: "connection.update",
    instance: "personal",
    data: { state: "close" },
  });
  assert.equal(r5.estado_conexion, "close");
  assert.equal(db.config_general.find((c) => c.clave === "evolution_personal_estado")?.valor, "close");
  console.log("✅ 5. Evento connection.update guarda estado de desconexión en config_general");

  // 6) Reconciliación directa contra Evolution recupera mensaje perdido sin pasar por Chatwoot
  const r6 = await sincronizarEvolutionDirecto({ rapido: true });
  assert.equal(r6.ok, true);
  assert.equal(r6.mensajes_nuevos, 1);
  assert.ok(db.mensajes.some((m) => m.whatsapp_message_id === "WA-RECOVER-1"));
  console.log("✅ 6. Reconciliación directa (findChats + findMessages) recupera mensaje perdido");

  // 7) Media vieja (>48h) ya guardada sin url_archivo NO dispara getBase64FromMediaMessage en sync
  const hace72hIso = new Date(Date.now() - 72 * 3600_000).toISOString();
  const hace72hSeg = Math.floor((Date.now() - 72 * 3600_000) / 1000);
  db.mensajes.push({
    id: "msg-old-media",
    conversacion_id: "conv-1",
    tipo: "recibido",
    tipo_contenido: "imagen",
    contenido: "[Imagen]",
    url_archivo: null,
    creado_en: hace72hIso,
    whatsapp_message_id: "WA-OLD-MEDIA-1",
  });
  evoMessagesByJid.get("573001112233@s.whatsapp.net").push({
    key: { id: "WA-OLD-MEDIA-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
    message: { imageMessage: { mimetype: "image/jpeg" } },
    messageTimestamp: hace72hSeg,
  });
  const callsAntes = mediaDownloadCalls;
  await sincronizarEvolutionDirecto({ completa: true });
  assert.equal(mediaDownloadCalls, callsAntes);
  console.log("✅ 7. Sync omite getBase64FromMediaMessage para media antigua (>48h) evitando bloqueos 404");

  // 8) Diagnóstico devuelve webhook, chats_top10 y mensajes_recientes_top15
  const diag = await diagnosticoEvolution();
  assert.equal(diag.ok, true);
  assert.equal(diag.webhook?.enabled, true);
  assert.ok(Array.isArray(diag.chats_top10) && diag.chats_top10.length >= 1);
  assert.ok(Array.isArray(diag.mensajes_recientes_top15) && diag.mensajes_recientes_top15.length >= 1);
  console.log("✅ 8. Diagnóstico Evolution devuelve webhook, chats_top10 y mensajes_recientes_top15");

  // 9) @lid sin remoteJidAlt ni contacto resuelto NO se descarta en webhook
  const r9 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-LID-ONLY-1", remoteJid: "25031220445347@lid", remoteJidAlt: null, fromMe: false },
      message: { conversation: "No me confirmaste nada" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 10,
      pushName: "Estban Rojas",
    },
  });
  assert.equal(r9.mensajes_nuevos, 1);
  assert.ok(db.clientes.some((c) => c.telefono === "25031220445347@lid" && c.nombre === "Estban Rojas"));
  console.log("✅ 9. Mensaje @lid sin remoteJidAlt se guarda sin perderse bajo el JID @lid");

  // 10) Sync directo también recupera chats @lid sin remoteJidAlt
  evoChats.unshift({
    remoteJid: "80157729632483@lid",
    remoteJidAlt: null,
    conversationTimestamp: Math.floor(Date.now() / 1000) + 20,
    pushName: "Cliente Lid Sync",
  });
  evoMessagesByJid.set("80157729632483@lid", [
    {
      key: { id: "WA-LID-SYNC-1", remoteJid: "80157729632483@lid", fromMe: false },
      message: { conversation: "Mensaje desde chat @lid" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 20,
      pushName: "Cliente Lid Sync",
    },
  ]);
  const r10 = await sincronizarEvolutionDirecto({ rapido: true });
  assert.equal(r10.ok, true);
  assert.ok(db.mensajes.some((m) => m.whatsapp_message_id === "WA-LID-SYNC-1"));
  console.log("✅ 10. Sync directo recupera mensajes de chats @lid aunque remoteJidAlt sea null");

  // 11) Cuando luego llega el número real del mismo @lid, se promueve/fusiona sin duplicar
  const r11 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: {
        id: "WA-LID-RESOLVED-1",
        remoteJid: "25031220445347@lid",
        remoteJidAlt: "573112223344@s.whatsapp.net",
        fromMe: false,
      },
      message: { conversation: "Ahora sí con número real" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 30,
      pushName: "Estban Rojas",
    },
  });
  assert.equal(r11.mensajes_nuevos, 1);
  assert.ok(db.clientes.some((c) => c.telefono === "+573112223344"));
  assert.ok(!db.clientes.some((c) => c.telefono === "25031220445347@lid"));
  const convEstban = db.conversaciones.find((c) => c.numero_whatsapp === "+573112223344");
  assert.ok(convEstban);
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convEstban.id && m.whatsapp_message_id === "WA-LID-ONLY-1"));
  console.log("✅ 11. Cuando un @lid obtiene número real se fusiona en el cliente real sin duplicar");

  // 12) Cruce por ID de foto de perfil resuelve @lid a contacto @s.whatsapp.net existente
  const r12 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-LID-PHOTO-1", remoteJid: "33344455566677@lid", fromMe: false },
      message: { conversation: "Hola por foto de perfil" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 40,
      pushName: "Laura Foto",
    },
  });
  assert.equal(r12.mensajes_nuevos, 1);
  assert.ok(db.clientes.some((c) => c.telefono === "+573228889900"));
  console.log("✅ 12. Cruce por ID único de foto de perfil resuelve @lid al teléfono real");

  // 13) CUID de Prisma en Contact.id con muchos dígitos NUNCA se convierte en teléfono falso (+67105510419)
  const r13 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-CUID-GUARD-1", remoteJid: "44455566677788@lid", fromMe: false },
      message: { conversation: "Prueba CUID" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 50,
      pushName: "Prueba CUID",
    },
  });
  assert.equal(r13.mensajes_nuevos, 1);
  assert.ok(!db.clientes.some((c) => c.telefono === "+67105510419"));
  assert.ok(db.clientes.some((c) => c.telefono === "44455566677788@lid"));
  console.log("✅ 13. CUID alfanumérico de Evolution jamás se interpreta como número de teléfono");

  // 14) Si Supabase tiene una fila vieja contaminada con la misma foto, SIEMPRE gana Evolution (@s.whatsapp.net)
  db.clientes.push({
    id: "cli-corrupto",
    telefono: "+67105510419",
    nombre: "Viejo Corrupto",
    foto_url: "https://pps.whatsapp.net/v/t61.24694-24/999999999_1111111111111111_222222222222222222_n.jpg?oh=old",
  });
  const r14 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-PRIORITY-EVO-1", remoteJid: "33344455566677@lid", fromMe: false },
      message: { conversation: "Debe ir al teléfono real de Evolution" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 60,
      pushName: "Laura Foto",
    },
  });
  assert.equal(r14.mensajes_nuevos, 1);
  const convRealLaura = db.conversaciones.find((c) => c.numero_whatsapp === "+573228889900");
  assert.ok(convRealLaura);
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convRealLaura.id && m.whatsapp_message_id === "WA-PRIORITY-EVO-1"));
  console.log("✅ 14. Prioridad de foto: Evolution (@s.whatsapp.net) siempre gana sobre filas viejas de Supabase");

  // 15) Abrir chat puntual (@lid o teléfono real cuyo historial en Evolution vive en @lid) sincroniza sus mensajes
  evoMessagesByJid.set("33344455566677@lid", [
    {
      key: { id: "WA-PUNTUAL-LID-1", remoteJid: "33344455566677@lid", fromMe: false },
      message: { conversation: "Mensaje al abrir @lid puntual" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 70,
      pushName: "Laura Foto",
    },
  ]);
  const r15a = await sincronizarEvolutionDirecto({ jid: "33344455566677@lid", completa: true });
  assert.equal(r15a.ok, true);
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convRealLaura.id && m.whatsapp_message_id === "WA-PUNTUAL-LID-1"));

  evoMessagesByJid.get("33344455566677@lid").push({
    key: { id: "WA-PUNTUAL-TEL-1", remoteJid: "33344455566677@lid", fromMe: false },
    message: { conversation: "Mensaje descubierto al abrir por teléfono real" },
    messageTimestamp: Math.floor(Date.now() / 1000) + 80,
    pushName: "Laura Foto",
  });
  const r15b = await sincronizarEvolutionDirecto({ telefono: "+573228889900", completa: true });
  assert.equal(r15b.ok, true);
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convRealLaura.id && m.whatsapp_message_id === "WA-PUNTUAL-TEL-1"));
  console.log("✅ 15. Abrir chat puntual (@lid o teléfono real) sincroniza y vincula mensajes de Evolution");

  // 16) Chat @lid sin foto ni remoteJidAlt cuyo pushName es "Você" se conecta por huella de mensajes al cliente real
  const tsHuella = Math.floor(Date.now() / 1000) + 120;
  db.clientes.push({
    id: "cli-ivamor",
    telefono: "+595986539036",
    nombre: "Ivamor y Marta",
    nombre_manual: "Ivamor y Marta",
    foto_url: null,
  });
  db.conversaciones.push({
    id: "conv-ivamor",
    cliente_id: "cli-ivamor",
    numero_whatsapp: "+595986539036",
    fuente: "chatwoot",
    ultimo_mensaje: "Hola buenas tardes quiero consultar por mi caso",
    ultimo_mensaje_en: new Date(tsHuella * 1000).toISOString(),
    no_leidos: 0,
  });
  db.mensajes.push({
    id: "msg-ivamor-1",
    conversacion_id: "conv-ivamor",
    tipo: "recibido",
    tipo_contenido: "texto",
    contenido: "Hola buenas tardes quiero consultar por mi caso",
    creado_en: new Date(tsHuella * 1000).toISOString(),
  });
  evoMessagesByJid.set("99988877766655@lid", [
    {
      key: { id: "WA-HUELLA-1", remoteJid: "99988877766655@lid", fromMe: false },
      message: { conversation: "Hola buenas tardes quiero consultar por mi caso" },
      messageTimestamp: tsHuella + 3,
      pushName: "Você",
    },
    {
      key: { id: "WA-HUELLA-2", remoteJid: "99988877766655@lid", fromMe: false },
      message: { conversation: "Este segundo mensaje también debe caer en Ivamor y Marta" },
      messageTimestamp: tsHuella + 15,
      pushName: "Você",
    },
  ]);
  const r16 = await sincronizarEvolutionDirecto({ jid: "99988877766655@lid", completa: true });
  assert.equal(r16.ok, true);
  assert.ok(!db.clientes.some((c) => c.telefono === "99988877766655@lid"));
  assert.ok(!db.clientes.some((c) => c.nombre === "Você"));
  assert.ok(db.mensajes.some((m) => m.whatsapp_message_id === "WA-HUELLA-2" && m.conversacion_id !== "conv-999"));
  const convsIvamor = db.conversaciones.filter((c) => c.cliente_id === "cli-ivamor").map((c) => c.id);
  assert.ok(db.mensajes.some((m) => convsIvamor.includes(m.conversacion_id) && m.whatsapp_message_id === "WA-HUELLA-2"));
  console.log("✅ 16. @lid con pushName 'Você' sin foto se vincula por huella de mensajes al cliente real (+595986539036)");

  // 17) @lid sin número real nunca guarda 'WhatsApp 544433' en telefono_display y limpia filas viejas contaminadas
  db.clientes.push({
    id: "cli-viejo-544433",
    telefono: "77766655544433@lid",
    telefono_display: "WhatsApp 544433",
    nombre: "Você",
    foto_url: null,
  });
  const r17 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-CLEAN-544433", remoteJid: "77766655544433@lid", fromMe: false },
      message: { conversation: "Hola prueba limpieza" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 200,
      pushName: "Você",
    },
  });
  assert.equal(r17.mensajes_nuevos, 1);
  const cliLimpio = db.clientes.find((c) => c.telefono === "77766655544433@lid");
  assert.ok(cliLimpio);
  assert.equal(cliLimpio.telefono_display, null);
  assert.equal(cliLimpio.nombre, "Cliente WhatsApp");
  console.log("✅ 17. @lid sin número limpia telefono_display 'WhatsApp 544433' (nunca +544433) y nombre 'Você'");

  // 18) Si un teléfono real (+573119998877) tiene mensajes viejos en @s.whatsapp.net Y nuevos en @lid, abrir el chat trae AMBOS
  const tsDual = Math.floor(Date.now() / 1000) + 300;
  evoMessagesByJid.set("573119998877@s.whatsapp.net", [
    {
      key: { id: "WA-DUAL-OLD", remoteJid: "573119998877@s.whatsapp.net", fromMe: false },
      message: { conversation: "Mensaje viejo en s.whatsapp.net" },
      messageTimestamp: tsDual,
      pushName: "Cliente Dual",
    },
  ]);
  evoMessagesByJid.set("11223344556677@lid", [
    {
      key: { id: "WA-DUAL-NEW-LID", remoteJid: "11223344556677@lid", fromMe: false },
      message: { conversation: "Mensaje nuevo que llegó por @lid" },
      messageTimestamp: tsDual + 30,
      pushName: "Cliente Dual",
    },
  ]);
  const r18 = await sincronizarEvolutionDirecto({ telefono: "+573119998877", completa: true });
  assert.equal(r18.ok, true);
  const convDual = db.conversaciones.find((c) => c.numero_whatsapp === "+573119998877");
  assert.ok(convDual);
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convDual.id && m.whatsapp_message_id === "WA-DUAL-OLD"));
  assert.ok(db.mensajes.some((m) => m.conversacion_id === convDual.id && m.whatsapp_message_id === "WA-DUAL-NEW-LID"));
  console.log("✅ 18. Abrir chat por teléfono real trae mensajes tanto de @s.whatsapp.net como del @lid equivalente");

  // 19) Actualiza fotos de perfil viejas/vencidas o faltantes de WhatsApp Personal (webhook y sync completa)
  const cliAna = db.clientes.find((c) => c.telefono === "+573001112233");
  assert.ok(cliAna);
  cliAna.foto_url = "https://pps.whatsapp.net/v/t61.24694-24/111_222_333_n.jpg?oe=EXPIRED";
  evoProfileByJid.set("573001112233@s.whatsapp.net", "https://pps.whatsapp.net/v/t61.24694-24/777_888_999_n.jpg?oe=FRESH1");
  const r19a = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-FOTO-UPD-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
      message: { conversation: "Cambié mi foto de perfil" },
      messageTimestamp: Math.floor(Date.now() / 1000) + 400,
      pushName: "Ana",
    },
  });
  assert.equal(r19a.mensajes_nuevos, 1);
  assert.equal(cliAna.foto_url, "https://pps.whatsapp.net/v/t61.24694-24/777_888_999_n.jpg?oe=FRESH1");

  evoChats.push({
    remoteJid: "573001112233@s.whatsapp.net",
    pushName: "Ana",
    profilePicUrl: "https://pps.whatsapp.net/v/t61.24694-24/777_888_999_n.jpg?oe=FRESH2",
    lastMessage: { messageTimestamp: Math.floor(Date.now() / 1000) + 400 },
  });
  const r19b = await sincronizarEvolutionDirecto({ completa: true });
  assert.equal(r19b.ok, true);
  assert.equal(cliAna.foto_url, "https://pps.whatsapp.net/v/t61.24694-24/777_888_999_n.jpg?oe=FRESH2");
  console.log("✅ 19. Actualiza fotos de perfil nuevas o vencidas de WhatsApp Personal en webhook y sync");

  // 20) Stickers entrantes de Evolution se guardan como [sticker] y resumen '✨ Sticker'
  const r20 = await procesarWebhookEvolution({
    event: "messages.upsert",
    instance: "personal",
    data: {
      key: { id: "WA-STICKER-1", remoteJid: "573001112233@s.whatsapp.net", fromMe: false },
      message: { stickerMessage: { mimetype: "image/webp" } },
      messageTimestamp: Math.floor(Date.now() / 1000) + 450,
      pushName: "Ana",
    },
  });
  assert.equal(r20.mensajes_nuevos, 1);
  const msgSticker = db.mensajes.find((m) => m.whatsapp_message_id === "WA-STICKER-1");
  assert.ok(msgSticker);
  assert.equal(msgSticker.contenido, "[sticker]");
  assert.equal(msgSticker.tipo_contenido, "imagen");
  const convAna = db.conversaciones.find((c) => c.id === msgSticker.conversacion_id);
  assert.equal(convAna.ultimo_mensaje, "✨ Sticker");

  const { isStickerMessage } = await import("../src/lib/download-media.ts");
  assert.equal(isStickerMessage({ url_archivo: "https://sb.local/sticker.webp", contenido: "[sticker]", tipo_contenido: "imagen" }), true);
  assert.equal(isStickerMessage({ url_archivo: "https://sb.local/foto.jpg", contenido: "Mi foto", tipo_contenido: "imagen" }), false);
  console.log("✅ 20. Stickers entrantes y salientes se distinguen con [sticker] y ✨ Sticker");

  console.log("\n🎉 TODAS LAS PRUEBAS DE EVOLUTION DIRECTO PASARON");
}

correr().catch((e) => {
  console.error(e);
  process.exit(1);
});
