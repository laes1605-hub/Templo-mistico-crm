/**
 * Prueba local (sin desplegar) de la sincronización Chatwoot → Supabase.
 * Simula fetch: Chatwoot (1 conversación abierta con actividad reciente) y
 * PostgREST de Supabase (mapa de conversaciones, dedupe de mensajes, etc.).
 *
 * Corre:  node scripts/prueba-sincronizacion-rapida.mjs
 * Compila el TS on-the-fly con esbuild (devDependency del repo).
 *
 * El mock de Chatwoot imita su MessageFinder real: el endpoint de mensajes
 * IGNORA per_page; sin cursor devuelve los últimos 20, con ?after=<id> hasta
 * 100 (ascendente) y con ?before=<id> los 20 anteriores. Así se prueba de
 * verdad la recuperación de lo acumulado tras días con la app cerrada.
 */
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";

// Compilar el módulo TS con esbuild (dependencia transitiva de Next, ya instalada).
let esbuild;
try {
  esbuild = await import("esbuild");
} catch {
  console.log("esbuild no disponible: prueba saltada (usa `npm run build` para validar tipos).");
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "tm-sync-"));
const outFile = join(dir, "sync.mjs");
const entry = join(process.cwd(), "src/lib/sync-chatwoot.ts");
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: outFile,
  external: [],
  define: { "process.env.SUPABASE_URL": JSON.stringify("https://sb.test") },
});

// ------------------------------ estado simulado ------------------------------
const nowSec = Math.floor(Date.now() / 1000);
const nowMs = Date.now();
const iso = (t) => new Date(t).toISOString();

const estado = {
  conversacionesCw: [
    {
      id: 77,
      inbox_id: 5,
      last_non_activity_message_at: nowSec + 60,
      last_activity_at: nowSec + 60,
      custom_attributes: {},
      meta: { sender: { name: "Ana", phone_number: "+573001112233", identifier: "3001112233", avatar_url: null } },
    },
    {
      id: 78,
      inbox_id: 3,
      last_non_activity_message_at: nowSec - 86400,
      last_activity_at: nowSec - 86400,
      custom_attributes: {},
      meta: { sender: { name: "Beto", phone_number: "+573004445566", identifier: "3004445566", avatar_url: null } },
    },
  ],
  mensajesCw77: [
    { id: 901, message_type: 0, content: "Hola, ¿me puede ayudar?", created_at: nowSec, private: false, attachments: null },
    { id: 902, message_type: 1, content: "Claro, cuéntame", created_at: nowSec + 1, private: false, attachments: null },
    { id: 903, message_type: 0, content: "¿Tiene disponible hoy?", created_at: nowSec + 60, private: false, attachments: null },
  ],
  mensajesCw78: [
    { id: 801, message_type: 0, content: "viejo", created_at: nowSec - 86400, private: false, attachments: null },
  ],
  // Conversación 80: el MISMO cliente (Ana) pero en el inbox de WhatsApp
  // Personal (Evolution). El CRM une las dos en una sola fila por cliente.
  mensajesCw80: [],
  // Supabase
  clientes: [{ id: "cli-1", telefono: "+573001112233", nombre: "Ana", foto_url: null }],
  conversaciones: [
    {
      id: "conv-1",
      chatwoot_conversation_id: "77",
      cliente_id: "cli-1",
      ultimo_mensaje_en: iso(nowMs + 1000), // ya tiene el 902
      no_leidos: 0,
      ultimo_leido_en: iso(nowMs + 1000),
      ultimo_mensaje: "Claro, cuéntame",
      numero_whatsapp: "+573001112233",
      fuente: "meta_business",
    },
    {
      id: "conv-2",
      chatwoot_conversation_id: "78",
      cliente_id: "cli-2",
      ultimo_mensaje_en: iso((nowSec - 86400) * 1000),
      no_leidos: 0,
      ultimo_leido_en: null,
      ultimo_mensaje: "viejo",
      numero_whatsapp: "+573004445566",
      fuente: "evolution",
    },
  ],
  mensajes: [
    { id: "m-1", conversacion_id: "conv-1", chatwoot_message_id: "901", tipo: "recibido", tipo_contenido: "texto", contenido: "Hola, ¿me puede ayudar?", url_archivo: null, creado_en: iso(nowMs) },
    { id: "m-2", conversacion_id: "conv-1", chatwoot_message_id: "902", tipo: "enviado", tipo_contenido: "texto", contenido: "Claro, cuéntame", url_archivo: null, creado_en: iso(nowMs + 1000) },
    { id: "m-3", conversacion_id: "conv-2", chatwoot_message_id: "801", tipo: "recibido", tipo_contenido: "texto", contenido: "viejo", url_archivo: null, creado_en: iso((nowSec - 86400) * 1000) },
  ],
  llamadas: [],
  rpcFalla: false,
};

globalThis.fetch = async (urlRaw, init = {}) => {
  const url = new URL(urlRaw);
  const method = (init.method || "GET").toUpperCase();
  estado.llamadas.push({ host: url.host, path: url.pathname + url.search, method, body: init.body ? JSON.parse(init.body) : null });

  if (url.host.includes("sb.test")) {
    // PostgREST simulado
    if (url.pathname === "/rest/v1/") return Resp(200, { definitions: {} });
    if (url.pathname === "/rest/v1/conversaciones") {
      if (method === "PATCH") {
        const patch = init.body ? JSON.parse(init.body) : {};
        const idQ = url.searchParams.get("id");
        for (const c of estado.conversaciones) if (idQ === `eq.${c.id}`) Object.assign(c, patch);
        return Resp(204, null);
      }
      const cwQ = url.searchParams.get("chatwoot_conversation_id");
      if (cwQ) {
        const id = cwQ.replace("eq.", "");
        return Resp(200, estado.conversaciones.filter((c) => c.chatwoot_conversation_id === id));
      }
      return Resp(200, estado.conversaciones); // mapa completo
    }
    if (url.pathname === "/rest/v1/clientes") {
      const tQ = url.searchParams.get("telefono");
      if (tQ) return Resp(200, estado.clientes.filter((c) => c.telefono === tQ.replace("eq.", "")));
      return Resp(201, init.body ? JSON.parse(init.body) : []);
    }
    if (url.pathname === "/rest/v1/mensajes") {
      if (method === "POST") {
        for (const fila of init.body ? JSON.parse(init.body) : []) {
          estado.mensajes.push({ id: `m-${estado.mensajes.length + 1}`, conversacion_id: fila.conversacion_id, ...fila });
        }
        return Resp(201, null);
      }
      if (method === "PATCH") return Resp(204, null);
      const convIdParam = url.searchParams.get("conversacion_id");
      let rows = convIdParam
        ? estado.mensajes.filter((m) => m.conversacion_id === convIdParam.replace("eq.", ""))
        : estado.mensajes.slice();
      const orden = url.searchParams.get("order");
      if (orden === "creado_en.desc") rows.sort((a, b) => Date.parse(b.creado_en) - Date.parse(a.creado_en));
      const tipoParam = url.searchParams.get("tipo");
      if (tipoParam && tipoParam.startsWith("neq.")) {
        const exc = tipoParam.slice(4);
        rows = rows.filter((m) => m.tipo !== exc);
      }
      const desde = url.searchParams.get("creado_en");
      if (desde) {
        if (desde.startsWith("gt.")) rows = rows.filter((m) => Date.parse(m.creado_en) > Date.parse(desde.slice(3)));
        else rows = rows.filter((m) => Date.parse(m.creado_en) >= Date.parse(desde.replace("gte.", "")));
      }
      const idsQ = url.searchParams.get("chatwoot_message_id");
      if (idsQ && idsQ.startsWith("in.")) {
        const ids = idsQ.slice(4, -1).split(",");
        const convId = convIdParam ? convIdParam.replace("eq.", "") : null;
        rows = estado.mensajes.filter((m) => ids.includes(String(m.chatwoot_message_id)) && (!convId || m.conversacion_id === convId));
      }
      const limite = Number(url.searchParams.get("limit") || 0);
      if (limite > 0) rows = rows.slice(0, limite);
      return Resp(200, rows);
    }
    if (url.pathname === "/rest/v1/rpc/sincronizar_no_leidos") {
      if (estado.rpcFalla) return Resp(500, { message: "UPDATE requires a WHERE clause" });
      return Resp(200, null);
    }
    return Resp(404, { error: "ruta no simulada: " + url.pathname });
  }

  // Chatwoot simulado
  if (url.pathname.endsWith("/conversations") && method === "GET") {
    return Resp(200, { payload: estado.conversacionesCw });
  }
  const det = url.pathname.match(/\/conversations\/(\d+)$/);
  if (det) {
    const conv = estado.conversacionesCw.find((c) => String(c.id) === det[1]);
    return conv ? Resp(200, conv) : Resp(404, {});
  }
  const msgs = url.pathname.match(/\/conversations\/(\d+)\/messages$/);
  if (msgs) {
    const pool = { 77: estado.mensajesCw77, 78: estado.mensajesCw78, 80: estado.mensajesCw80 }[msgs[1]] || [];
    // MessageFinder de Chatwoot (verificado en su código): per_page se ignora.
    const ordenado = pool.slice().sort((a, b) => a.id - b.id);
    const after = Number(url.searchParams.get("after") || 0);
    const before = Number(url.searchParams.get("before") || 0);
    let rows;
    if (after) rows = ordenado.filter((m) => m.id > after).slice(0, 100);      // asc, máx. 100
    else if (before) rows = ordenado.filter((m) => m.id < before).slice(-20);  // 20 previos
    else rows = ordenado.slice(-20);                                           // últimos 20
    return Resp(200, { payload: rows });
  }
  return Resp(404, {});
};
function Resp(status, json) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return json == null ? "" : JSON.stringify(json); },
  };
}

const mod = await import(outFile);
let fallos = 0;
const check = (nombre, cond, detalle = "") => {
  console.log(`${cond ? "✅" : "❌"} ${nombre}${cond ? "" : " — " + detalle}`);
  if (!cond) fallos++;
};
const conv1 = estado.conversaciones.find((c) => c.id === "conv-1");
const sbWrites = () => estado.llamadas.filter((l) => l.host.includes("sb.test") && (l.method === "PATCH" || l.method === "POST") && !l.path.includes("/rpc/"));

// ============ 1) Pasada delta FRÍA: encuentra y repara el 903 ============
estado.llamadas.length = 0;
let r = await mod.sincronizarTodo({ rapido: true });
const insertado = estado.mensajes.find((m) => m.chatwoot_message_id === "903");
check("delta con novedad: inserta el mensaje 903", Boolean(insertado) && r.mensajes_nuevos === 1, JSON.stringify(r));
check("delta con novedad: actualiza el resumen de la conversación", conv1.ultimo_mensaje === "¿Tiene disponible hoy?" && conv1.ultimo_mensaje_en === iso((nowSec + 60) * 1000), conv1.ultimo_mensaje + " / " + conv1.ultimo_mensaje_en);
check("delta: NO toca clientes cuando la conversación existe", !sbWrites().some((l) => l.path.includes("/clientes")));
check("delta: no vuelve a buscar la conversación dos veces", estado.llamadas.filter((l) => l.path.includes("chatwoot_conversation_id=eq.77")).length === 0, JSON.stringify(estado.llamadas.map((l) => l.method + " " + l.path.split("?")[0] + "?" + [...new URLSearchParams(l.path.split("?")[1] || "").keys()].join(","))));

// ============ 2) Pasadas CALIENTES: convergen a 0 escrituras y luego 2 lecturas ============
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({ rapido: true }); // dedupe confirma, marca caché
check("2ª pasada: 0 escrituras en Supabase", sbWrites().length === 0, JSON.stringify(sbWrites()));
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({ rapido: true }); // caliente: nada que hacer
check("3ª pasada (idle): 1 sola consulta a Chatwoot (status=all)", estado.llamadas.filter((l) => !l.host.includes("sb.test")).length === 1, JSON.stringify(estado.llamadas));
// El mapa de conversaciones vive 10 s en memoria: 0 lecturas si aún está
// caliente, 1 (el mapa) si ya expiró. Nunca más.
check("3ª pasada (idle): ≤1 lectura a Supabase (el mapa)", estado.llamadas.filter((l) => l.host.includes("sb.test")).length <= 1, JSON.stringify(estado.llamadas));
check("3ª pasada (idle): 0 escrituras", sbWrites().length === 0);
// La actividad vista se reporta aunque no haya nada nuevo (señal para el
// dashboard: "Chatwoot va adelantado a lo que estás pintando").
check("3ª pasada (idle): reporta la actividad máxima de Chatwoot", r.actividad_maxima_ms === (nowSec + 60) * 1000 || r.actividad_maxima_ms === (nowSec + 120) * 1000, JSON.stringify(r));
// llega un mensaje nuevo del cliente → la caché se invalida sola (actividad distinta)
estado.mensajesCw77.push({ id: 905, message_type: 0, content: "¿Sigue disponible?", created_at: nowSec + 120, private: false, attachments: null });
estado.conversacionesCw[0].last_non_activity_message_at = nowSec + 120;
estado.conversacionesCw[0].last_activity_at = nowSec + 120;
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({ rapido: true });
check("mensaje nuevo: se detecta pese a la caché (inserta 905)", Boolean(estado.mensajes.find((m) => m.chatwoot_message_id === "905")) && r.mensajes_nuevos === 1, JSON.stringify(r));

// ============ 3) Webhook: mensaje nuevo en conversación conocida ============
estado.llamadas.length = 0;
r = await mod.procesarEventoWebhook({
  event: "message_created",
  id: 904,
  content: "¿Y a las 6pm?",
  message_type: 0,
  created_at: nowSec + 120,
  conversation: { id: 77, custom_attributes: {} },
  sender: { phone_number: "+573001112233", name: "Ana" },
});
check("webhook: inserta 904", Boolean(estado.mensajes.find((m) => m.chatwoot_message_id === "904")) && r.mensajes_nuevos === 1, JSON.stringify(r));
check("webhook: sin PATCH a clientes", !sbWrites().some((l) => l.path.includes("/clientes")));
const roundTrips = estado.llamadas.length;
// 1 búsqueda de la conversación + 3 lecturas ligeras de la ventana (ligeros /
// urls cortas / base64 — evita descargar adjuntos enormes para deduplicar) +
// 1 lectura por id exacto + PATCH del resumen + POST del mensaje + RPC de no
// leídos = 8. Antes eran 10 (la verificación por id hacía las 3 lecturas).
check("webhook: pocos round-trips (≤8)", roundTrips <= 8, `${roundTrips} llamadas: ${JSON.stringify(estado.llamadas.map((l) => l.method + " " + l.path.split("?")[0]))}`);

// ============ 4) Reintento del MISMO evento: idempotente ============
estado.llamadas.length = 0;
r = await mod.procesarEventoWebhook({
  event: "message_created",
  id: 904,
  content: "¿Y a las 6pm?",
  message_type: 0,
  created_at: nowSec + 120,
  conversation: { id: 77, custom_attributes: {} },
  sender: { phone_number: "+573001112233", name: "Ana" },
});
check("webhook duplicado: 0 inserciones", r.mensajes_nuevos === 0, JSON.stringify(r));
check("webhook duplicado: 0 escrituras", sbWrites().length === 0, JSON.stringify(sbWrites()));

// ============ 5) message_updated no crea filas ============
r = await mod.procesarEventoWebhook(
  {
    event: "message_updated",
    id: 5555, // mensaje que NO existe todavía → no debe insertarse
    content: "leído ✓",
    message_type: 1,
    created_at: nowSec + 200,
    conversation: { id: 77, custom_attributes: {} },
    sender: { phone_number: "+573001112233", name: "Ana" },
  },
  { soloActualizarExistentes: true }
);
check("message_updated: no inserta mensajes nuevos", !estado.mensajes.find((m) => m.chatwoot_message_id === "5555"), JSON.stringify(r));

// ============ 6) conversación NUEVA vía webhook: crea cliente + conv ============
estado.llamadas.length = 0;
r = await mod.procesarEventoWebhook({
  event: "message_created",
  id: 999,
  content: "Primera vez",
  message_type: 0,
  created_at: nowSec + 30,
  conversation: { id: 79, custom_attributes: {}, meta: { sender: { phone_number: "+573009998877", name: "Cinthia" } } },
  sender: { phone_number: "+573009998877", name: "Cinthia" },
});
check("webhook conv nueva: no revienta, reporta o crea", typeof r.ok === "boolean" && r.tardo_ms >= 0, JSON.stringify(r));

// ============ 7) Chat unificado: sondeo de VARIAS conversaciones de Chatwoot ============
// Ana tiene la 77 (inbox WhatsApp API) y aparece la 80 (inbox WhatsApp
// Personal/Evolution) con un mensaje nuevo. El sondeo del chat abierto del CRM
// pasa "77,80": debe traer el mensaje de la Personal, que antes se perdía
// porque sólo se miraba la conversación principal.
estado.conversacionesCw.push({
  id: 80,
  inbox_id: 3,
  inbox: { id: 3, name: "WhatsApp Personal" },
  status: "open",
  last_non_activity_message_at: nowSec + 200,
  last_activity_at: nowSec + 200,
  custom_attributes: {},
  meta: { sender: { name: "Ana", phone_number: "+573001112233", identifier: "3001112233", avatar_url: null } },
});
estado.mensajesCw80.push({ id: 950, message_type: 0, content: "Hola desde el Personal", created_at: nowSec + 200, private: false, attachments: null });
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({ chatwootConversationId: "77,80" });
const msg950 = estado.mensajes.find((m) => m.chatwoot_message_id === "950");
const conv1Tras = estado.conversaciones.find((c) => c.id === "conv-1");
check("multi-id: inserta el mensaje de la conversación del Personal (80)", Boolean(msg950) && r.mensajes_nuevos === 1, JSON.stringify(r));
check("multi-id: recorre las 2 conversaciones", r.conversaciones_recorridas === 2, JSON.stringify(r));
check(
  "multi-id: la fila unifica los ids de Chatwoot (77 y 80)",
  Array.isArray(conv1Tras.chatwoot_conversation_ids) && conv1Tras.chatwoot_conversation_ids.includes("80"),
  JSON.stringify(conv1Tras.chatwoot_conversation_ids)
);
check(
  "multi-id: el mensaje del Personal queda en la conversación del cliente (unificada)",
  Boolean(msg950) && msg950.conversacion_id === "conv-1",
  JSON.stringify(msg950)
);
check("multi-id: reporta la actividad más nueva vista", r.actividad_maxima_ms === (nowSec + 200) * 1000, JSON.stringify(r.actividad_maxima_ms));

// ============ 8) Diagnóstico de la cadena (Evolution → Chatwoot → Supabase) ============
// Sin EVOLUTION_API_KEY en el entorno, el paso de Evolution queda "desconocido"
// (con su solución), pero el resto de la cadena sí se verifica.
const diag = await mod.diagnosticoCadena();
check(
  "diagnóstico: estructura completa (veredicto + hallazgos + estado)",
  typeof diag.veredicto === "string" && diag.veredicto.length > 0 && Array.isArray(diag.hallazgos) && diag.hallazgos.length > 0 && typeof diag.estado === "string",
  JSON.stringify(diag).slice(0, 300)
);
check(
  "diagnóstico: verifica Evolution (WhatsApp Personal) y dice cómo arreglarlo",
  diag.hallazgos.some((h) => h.paso.includes("Evolution") && h.detalle && h.solucion),
  JSON.stringify(diag.hallazgos)
);
check(
  "diagnóstico: Chatwoot conectado y con las 3 conversaciones vistas",
  diag.chatwoot.conectado === true && diag.chatwoot.conversaciones === 3,
  JSON.stringify(diag.chatwoot)
);
check(
  "diagnóstico: distingue la bandeja del WhatsApp Personal de la del API",
  diag.chatwoot.inboxes.some((i) => i.es_personal) && diag.chatwoot.inboxes.some((i) => !i.es_personal),
  JSON.stringify(diag.chatwoot.inboxes)
);
check(
  "diagnóstico: la sync Chatwoot → Supabase queda verificada (al día)",
  diag.hallazgos.some((h) => h.paso.includes("Sincronizaci\u00f3n") && h.estado === "ok"),
  JSON.stringify(diag.hallazgos)
);

// ============ 9) Backfill tras DÍAS con la app cerrada (>20 mensajes) ============
// Chatwoot ignora per_page: sin cursor sólo entrega los últimos 20 y el resto
// se perdía para siempre. Con el cursor `after` deben llegar TODOS los
// acumulados (120 nuevos → páginas de 100 + 20).
const base78 = nowSec + 1000;
for (let i = 1; i <= 120; i++) {
  estado.mensajesCw78.push({ id: 1000 + i, message_type: 0, content: `acumulado ${i}`, created_at: base78 + i, private: false, attachments: null });
}
estado.conversacionesCw[1].last_non_activity_message_at = base78 + 120;
estado.conversacionesCw[1].last_activity_at = base78 + 120;
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({});
check(
  "backfill: recupera los 120 mensajes acumulados (no sólo los últimos 20)",
  r.mensajes_nuevos === 120,
  JSON.stringify(r)
);
check(
  "backfill: el primero y el último del acumulado quedaron guardados",
  Boolean(estado.mensajes.find((m) => m.chatwoot_message_id === "1001")) &&
    Boolean(estado.mensajes.find((m) => m.chatwoot_message_id === "1120"))
);
check(
  "backfill: paginó con el cursor after (2 páginas)",
  estado.llamadas.filter((l) => l.path.includes("/conversations/78/messages") && l.path.includes("after=")).length === 2,
  JSON.stringify(estado.llamadas.filter((l) => l.path.includes("/messages")).map((l) => l.path))
);
check(
  "backfill: el resumen de la conversación apunta al último mensaje",
  estado.conversaciones.find((c) => c.id === "conv-2").ultimo_mensaje === "acumulado 120",
  JSON.stringify(estado.conversaciones.find((c) => c.id === "conv-2"))
);

// ============ 10) Presupuesto de tiempo: corta limpio y reporta pendientes ============
// Con mucho acumulado la pasada no debe morir con un 504 de Vercel: corta a
// tiempo, devuelve JSON válido con `pendientes` y la siguiente pasada completa.
estado.mensajesCw77.push({ id: 906, message_type: 0, content: "nuevo tras presupuesto", created_at: nowSec + 500, private: false, attachments: null });
estado.conversacionesCw[0].last_non_activity_message_at = nowSec + 500;
estado.conversacionesCw[0].last_activity_at = nowSec + 500;
r = await mod.sincronizarTodo({ presupuestoMs: 0 });
check(
  "presupuesto: no procesa nada y lo reporta como pendiente",
  r.mensajes_nuevos === 0 && r.pendientes >= 1,
  JSON.stringify(r)
);
check("presupuesto: la pasada sigue siendo ok (respuesta válida, sin 504)", r.ok === true, JSON.stringify(r));
r = await mod.sincronizarTodo({});
check(
  "presupuesto: la siguiente pasada completa el pendiente (inserta 906)",
  Boolean(estado.mensajes.find((m) => m.chatwoot_message_id === "906")) && r.pendientes === 0,
  JSON.stringify(r)
);

// ============ 11) Respuesta de Luna (saliente): NO quita el chat de "Por leer" ============
// Si el cliente ya envió datos (no_leidos > 0) y Luna responde (message_type: outgoing),
// aunque el RPC sincronizar_no_leidos falle (p. ej. pg-safeupdate), no_leidos NO debe
// ponerse en 0 ni bajar al tamaño del lote parcial.
estado.rpcFalla = true;
conv1.no_leidos = 2;
conv1.ultimo_leido_en = iso(nowMs - 60_000);
estado.llamadas.length = 0;
r = await mod.procesarEventoWebhook({
  event: "message_created",
  id: 907,
  content: "Perfecto, ya recibí tus datos. En breve te atendemos.",
  message_type: "outgoing",
  created_at: nowSec + 600,
  conversation: { id: 77, custom_attributes: {} },
  sender: { phone_number: "+573001112233", name: "Luna" },
});
check(
  "Luna webhook saliente: mantiene no_leidos intacto (no quita de Por leer)",
  r.mensajes_nuevos === 1 && conv1.no_leidos === 2,
  `no_leidos=${conv1.no_leidos}, r=${JSON.stringify(r)}`
);
check(
  "Luna webhook saliente: no invoca sincronizar_no_leidos en mensajes salientes",
  !estado.llamadas.some((l) => l.path.includes("sincronizar_no_leidos")),
  JSON.stringify(estado.llamadas.map((l) => l.path))
);

estado.mensajesCw77.push({
  id: 908,
  message_type: 1,
  content: "Seguimiento automático de Luna",
  created_at: nowSec + 610,
  private: false,
  attachments: null,
});
estado.conversacionesCw[0].last_non_activity_message_at = nowSec + 610;
estado.conversacionesCw[0].last_activity_at = nowSec + 610;
estado.llamadas.length = 0;
r = await mod.sincronizarTodo({ rapido: true });
check(
  "Luna sync delta saliente: mantiene no_leidos intacto (sigue en 2)",
  r.mensajes_nuevos >= 1 && conv1.no_leidos === 2,
  `no_leidos=${conv1.no_leidos}, r=${JSON.stringify(r)}`
);

estado.mensajesCw77.push({
  id: 909,
  message_type: 0,
  content: "Listo, quedo pendiente",
  created_at: nowSec + 620,
  private: false,
  attachments: null,
});
estado.conversacionesCw[0].last_non_activity_message_at = nowSec + 620;
estado.conversacionesCw[0].last_activity_at = nowSec + 620;
r = await mod.sincronizarTodo({ rapido: true });
check(
  "Entrante nuevo tras respuesta de Luna (RPC fallando): suma desde DB sin bajar a 1",
  conv1.no_leidos >= 2,
  `no_leidos=${conv1.no_leidos}`
);
estado.rpcFalla = false;

console.log(fallos === 0 ? "\n🎉 TODO OK" : `\n💥 ${fallos} fallo(s)`);
process.exit(fallos === 0 ? 0 : 1);
