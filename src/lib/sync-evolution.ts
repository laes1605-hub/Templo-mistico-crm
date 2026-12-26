/**
 * Sincronización DIRECTA Evolution API ↔ Supabase (WhatsApp Personal).
 *
 * ¿Por qué existe?
 * -----------------
 * Antes, los mensajes del WhatsApp Personal recorrían:
 *   WhatsApp → Evolution → Puente interno Evolution→Chatwoot → Chatwoot → CRM.
 * Si ese puente interno fallaba (token vencido, timeout en Contabo, contacto
 * con @lid sin número, caída puntual de Chatwoot), el mensaje se perdía para
 * siempre aunque sí hubiera llegado a Evolution.
 *
 * Esta librería conecta Evolution directamente al CRM por dos vías:
 *   1) Webhook en vivo: POST /api/evolution/webhook (MESSAGES_UPSERT + CONNECTION_UPDATE)
 *   2) Reconciliación directa: GET/POST /api/evolution/sync (consulta directo
 *      /chat/findChats y /chat/findMessages de Evolution como red de seguridad).
 *
 * Convive sin duplicados con Chatwoot y /api/send-message gracias al índice
 * único (conversacion_id, whatsapp_message_id) y a la deduplicación por huella.
 */

import { subirMediaAStorage } from "./media-storage";
import { nombreBaseDeTipo } from "./media-ingest";
import { chatwootAuthHeaders, chatwootConfig } from "./chatwoot";

// ---------------------------------------------------------------------------
// Configuración Supabase (mismo patrón servidor que sync-chatwoot.ts)
// ---------------------------------------------------------------------------

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  "https://zcljlddtcoyfyvshlyfk.supabase.co"
).replace(/\/$/, "");

const SERVICE_ROLE_N8N =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpjbGpsZGR0Y295Znl2c2hseWZrIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4ODQ0NTQ4NCwiZXhwIjoyMTA0MDIxNDg0fQ._iG5UHv6fUc4QvhA56WbJ_P7WhIg1vyz1R3B5EWUU90";

const SUPABASE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  SERVICE_ROLE_N8N
).trim();

function sbHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    apikey: SUPABASE_KEY,
    // Las nuevas llaves `sb_secret_` / `sb_publishable_` de Supabase no son JWT:
    // solo deben viajar en `apikey`, nunca como `Authorization: Bearer`.
    ...(SUPABASE_KEY.startsWith("sb_") ? {} : { Authorization: `Bearer ${SUPABASE_KEY}` }),
    "Content-Type": "application/json",
    ...extra,
  };
}

type Resp = { status: number; ok: boolean; json: any; texto: string };

async function sbFetch(
  ruta: string,
  init: RequestInit = {},
  timeoutMs = 15000
): Promise<Resp> {
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);
  try {
    const respuesta = await fetch(`${SUPABASE_URL}/rest/v1${ruta}`, {
      ...init,
      headers: sbHeaders(init.headers as Record<string, string>),
      signal: controlador.signal,
    });
    const texto = await respuesta.text();
    let json: any = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      json = null;
    }
    return { status: respuesta.status, ok: respuesta.ok, json, texto };
  } catch (e: any) {
    const motivo =
      e?.name === "AbortError" ? "tiempo de espera agotado" : e?.message || "error de red";
    return { status: 0, ok: false, json: null, texto: motivo };
  } finally {
    clearTimeout(timer);
  }
}

let cacheColumnas: { expira: number; tablas: Record<string, Set<string>> } | null = null;

async function columnasDe(tabla: string): Promise<Set<string> | null> {
  const ahora = Date.now();
  if (!cacheColumnas || cacheColumnas.expira < ahora) {
    const spec = await sbFetch("/", { headers: { Prefer: "count=none" } }, 15000);
    const tablas: Record<string, Set<string>> = {};
    if (spec.ok && spec.json) {
      const defs = spec.json?.definitions || spec.json?.components?.schemas || {};
      for (const [nombre, def] of Object.entries<any>(defs)) {
        tablas[nombre.toLowerCase()] = new Set(
          Object.keys(def?.properties || {}).map((c) => c.toLowerCase())
        );
      }
    }
    cacheColumnas = { expira: ahora + 60 * 60_000, tablas };
  }
  return cacheColumnas.tablas[tabla.toLowerCase()] || null;
}

async function depurar<T extends Record<string, any>>(tabla: string, payload: T): Promise<T> {
  const columnas = await columnasDe(tabla);
  if (!columnas || columnas.size === 0) return payload;
  const salida: any = {};
  for (const [k, v] of Object.entries(payload)) {
    if (columnas.has(k.toLowerCase())) salida[k] = v;
  }
  return salida;
}

// ---------------------------------------------------------------------------
// Configuración y llamadas a Evolution API
// ---------------------------------------------------------------------------

export function evolutionConfig() {
  return {
    url: (process.env.EVOLUTION_API_URL || "https://evo-crmesteban.duckdns.org").replace(/\/$/, ""),
    key: (process.env.EVOLUTION_API_KEY || "").trim(),
    instance: (process.env.EVOLUTION_INSTANCE || "personal").trim(),
  };
}

async function evoFetch(
  ruta: string,
  init: RequestInit = {},
  timeoutMs = 15000
): Promise<Resp> {
  const cfg = evolutionConfig();
  if (!cfg.key) {
    return { status: 0, ok: false, json: null, texto: "Falta EVOLUTION_API_KEY en el servidor." };
  }
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), timeoutMs);
  try {
    const respuesta = await fetch(`${cfg.url}${ruta}`, {
      ...init,
      headers: {
        apikey: cfg.key,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string>),
      },
      signal: controlador.signal,
    });
    const texto = await respuesta.text();
    let json: any = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      json = null;
    }
    return { status: respuesta.status, ok: respuesta.ok, json, texto };
  } catch (e: any) {
    const motivo =
      e?.name === "AbortError" ? "tiempo de espera agotado" : e?.message || "error de red";
    return { status: 0, ok: false, json: null, texto: motivo };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Teléfonos, JIDs y @lid
// ---------------------------------------------------------------------------

function soloDigitos(v: any): string {
  return String(v || "").replace(/\D/g, "");
}

function pareceTelefonoReal(v: any): boolean {
  const d = soloDigitos(v);
  if (d.length < 8 || d.length > 15) return false;
  if (/^0{2,}/.test(d)) return false;
  return true;
}

function normalizarTelefono(v: any): string {
  let d = soloDigitos(v);
  if (!d) return "";
  if (d.length === 10 && d.startsWith("3")) d = "57" + d;
  return "+" + d;
}

function esJidIgnorable(jid: string): boolean {
  const j = String(jid || "").toLowerCase().trim();
  if (!j) return true;
  if (j === "status@broadcast") return true;
  if (j.endsWith("@g.us")) return true;
  if (j.endsWith("@newsletter")) return true;
  if (j.endsWith("@broadcast")) return true;
  return false;
}

function esNombrePropioInvalido(nombre: unknown): boolean {
  const s = String(nombre || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (!s) return true;
  return (
    s === "voce" ||
    s === "you" ||
    s === "tu" ||
    s === "yo" ||
    s === "me" ||
    s === "cliente whatsapp" ||
    s === "sin nombre" ||
    s === "desconocido"
  );
}

function limpiarNombrePush(nombre: unknown): string | null {
  const raw = String(nombre || "").trim();
  if (!raw || esNombrePropioInvalido(raw)) return null;
  return raw;
}

function extraerDigitosDeJid(jid: string | null | undefined): string | null {
  const raw = String(jid || "").trim();
  if (!raw || esJidIgnorable(raw)) return null;
  if (raw.toLowerCase().endsWith("@lid")) return null;
  const parteLocal = raw.split("@")[0].split(":")[0];
  if (!/^\d{8,15}$/.test(parteLocal)) return null;
  return pareceTelefonoReal(parteLocal) ? parteLocal : null;
}

// Caché corta en memoria de @lid -> teléfono real (o null si no se pudo resolver)
const cacheLidTelefono = new Map<string, { telefono: string | null; expira: number }>();
// Caché en memoria de teléfono normalizado -> remoteJid real en Evolution (10 minutos)
const cacheTelefonoAJid = new Map<string, { jid: string; expira: number }>();

function recordarJidDeTelefono(telefono: string, jid: string) {
  if (!telefono || !jid || esJidIgnorable(jid)) return;
  cacheTelefonoAJid.set(telefono, { jid, expira: Date.now() + 10 * 60_000 });
}

function extraerTelefonoDeObjetoEvo(obj: any): string | null {
  if (!obj || typeof obj !== "object") return null;
  const candidatos = [
    obj?.remoteJidAlt,
    obj?.phoneNumber,
    obj?.number,
    obj?.pn,
    obj?.phone,
    obj?.wuid,
    obj?.jid,
    obj?.senderPn,
    obj?.participantPn,
    obj?.key?.remoteJidAlt,
    obj?.key?.participantAlt,
    obj?.key?.senderPn,
    obj?.key?.participantPn,
    obj?.remoteJid,
  ];
  for (const cand of candidatos) {
    if (typeof cand !== "string" && typeof cand !== "number") continue;
    const s = String(cand).trim();
    if (!s || s.toLowerCase().endsWith("@lid")) continue;
    const dig =
      extraerDigitosDeJid(s) ||
      (!s.includes("@") && /^\+?[\d\s\-()]{8,20}$/.test(s) && pareceTelefonoReal(s)
        ? soloDigitos(s)
        : null);
    if (dig) return normalizarTelefono(dig);
  }
  return null;
}

async function buscarTelefonoLidEnChatwoot(lidJid: string): Promise<string | null> {
  const cw = chatwootConfig();
  if (!cw.url || !cw.token) return null;

  const lidDigits = soloDigitos(lidJid);
  if (!lidDigits) return null;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(
      `${cw.url}/api/v1/accounts/${cw.accountId}/contacts/search?q=${encodeURIComponent(lidDigits)}`,
      { headers: chatwootAuthHeaders(cw.token), signal: ctrl.signal }
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const lista = Array.isArray(json?.payload) ? json.payload : [];
    for (const c of lista) {
      const ident = String(c?.identifier || "").trim().toLowerCase();
      if (ident !== lidJid.toLowerCase() && ident !== lidDigits) continue;
      const phone = c?.phone_number ? String(c.phone_number) : "";
      if (pareceTelefonoReal(phone) && soloDigitos(phone) !== lidDigits) {
        return normalizarTelefono(phone);
      }
    }
  } catch {
    // ignorar fallos puntuales de Chatwoot
  } finally {
    clearTimeout(t);
  }
  return null;
}

function whatsappPhotoKey(url: unknown): string | null {
  if (!url) return null;
  const s = String(url).trim();
  const m = /\/([0-9]+_[0-9]+_[0-9]+_n\.[a-z0-9]+)(?:\?|$)/i.exec(s);
  return m ? m[1] : null;
}

let cacheContactosEvo: {
  expira: number;
  porFoto: Map<string, string[]>;
  lidPorFoto: Map<string, string[]>;
  fotoPorTel: Map<string, string>;
  urlPorTel: Map<string, string>;
  urlPorJid: Map<string, string>;
} | null = null;

const cacheFotoUrlEvo = new Map<string, { url: string | null; expira: number }>();

function esUrlFotoValida(url: unknown): url is string {
  const s = String(url || "").trim();
  return /^https?:\/\//i.test(s);
}

function debeActualizarFotoCliente(fotoActual: unknown, fotoNueva: unknown): boolean {
  if (!esUrlFotoValida(fotoNueva)) return false;
  const actual = String(fotoActual || "").trim();
  if (!actual) return true;
  if (actual === fotoNueva) return false;
  // Si la foto actual ya fue copiada a Supabase Storage y tiene la misma photoKey, conservarla
  const kActual = whatsappPhotoKey(actual);
  const kNueva = whatsappPhotoKey(fotoNueva);
  if (actual.includes("supabase.co/storage") && kActual && kNueva && kActual === kNueva) {
    return false;
  }
  return true;
}

function indexarItemsEnMapaFotos(
  items: any[],
  porFoto: Map<string, string[]>,
  lidPorFoto: Map<string, string[]>,
  fotoPorTel: Map<string, string>,
  urlPorTel: Map<string, string>,
  urlPorJid: Map<string, string>
) {
  for (const c of items) {
    const rawUrl = c?.profilePicUrl || c?.picture;
    const urlValida = esUrlFotoValida(rawUrl) ? String(rawUrl).trim() : "";
    const jid = String(c?.remoteJid || c?.id || "").trim();
    if (urlValida && jid && !urlPorJid.has(jid)) {
      urlPorJid.set(jid, urlValida);
    }
    const tel = extraerTelefonoDeObjetoEvo(c);
    if (urlValida && tel && !urlPorTel.has(tel)) {
      urlPorTel.set(tel, urlValida);
    }
    const key = whatsappPhotoKey(rawUrl);
    if (!key) continue;
    if (tel) {
      const arr = porFoto.get(key) || [];
      if (!arr.includes(tel)) arr.push(tel);
      porFoto.set(key, arr);
      if (!fotoPorTel.has(tel)) fotoPorTel.set(tel, key);
    }
    if (jid.toLowerCase().endsWith("@lid")) {
      const arrLid = lidPorFoto.get(key) || [];
      if (!arrLid.includes(jid)) arrLid.push(jid);
      lidPorFoto.set(key, arrLid);
    }
  }
}

async function cargarMapaFotosEvo(chatsExtra: any[] = []) {
  const cfg = evolutionConfig();
  if (!cfg.key) return null;

  if (!cacheContactosEvo || cacheContactosEvo.expira <= Date.now()) {
    const porFoto = new Map<string, string[]>();
    const lidPorFoto = new Map<string, string[]>();
    const fotoPorTel = new Map<string, string>();
    const urlPorTel = new Map<string, string>();
    const urlPorJid = new Map<string, string>();
    const r = await evoFetch(
      `/chat/findContacts/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({}) },
      8000
    );
    const lista: any[] = Array.isArray(r.json)
      ? r.json
      : Array.isArray(r.json?.contacts)
        ? r.json.contacts
        : Array.isArray(r.json?.data)
          ? r.json.data
          : [];
    indexarItemsEnMapaFotos(lista, porFoto, lidPorFoto, fotoPorTel, urlPorTel, urlPorJid);
    cacheContactosEvo = { expira: Date.now() + 10 * 60_000, porFoto, lidPorFoto, fotoPorTel, urlPorTel, urlPorJid };
  }

  if (chatsExtra.length > 0 && cacheContactosEvo) {
    indexarItemsEnMapaFotos(
      chatsExtra,
      cacheContactosEvo.porFoto,
      cacheContactosEvo.lidPorFoto,
      cacheContactosEvo.fotoPorTel,
      cacheContactosEvo.urlPorTel,
      cacheContactosEvo.urlPorJid
    );
  }
  return cacheContactosEvo;
}

async function obtenerFotoPerfilEvo(
  jid: string,
  telefono?: string | null,
  ignorarCacheNegativa = false
): Promise<string | null> {
  const clave = `${jid}|${telefono || ""}`;
  const hit = cacheFotoUrlEvo.get(clave);
  if (hit && hit.expira > Date.now() && (hit.url || !ignorarCacheNegativa)) return hit.url;

  const mapa = cacheContactosEvo && cacheContactosEvo.expira > Date.now() ? cacheContactosEvo : null;
  const desdeMapa =
    (jid ? mapa?.urlPorJid.get(jid) : null) ||
    (telefono ? mapa?.urlPorTel.get(telefono) : null) ||
    null;
  if (esUrlFotoValida(desdeMapa)) {
    cacheFotoUrlEvo.set(clave, { url: desdeMapa, expira: Date.now() + 10 * 60_000 });
    return desdeMapa;
  }

  const cfg = evolutionConfig();
  if (!cfg.key) return null;

  const candidatos: string[] = [];
  if (jid) candidatos.push(jid);
  const dig = telefono && !String(telefono).includes("@") ? soloDigitos(telefono) : "";
  if (dig && !candidatos.includes(dig) && !candidatos.includes(`${dig}@s.whatsapp.net`)) {
    candidatos.push(dig);
  }

  for (const num of candidatos) {
    const rProf = await evoFetch(
      `/chat/fetchProfile/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({ number: num }) },
      3000
    );
    const pic = rProf.ok ? (rProf.json?.picture || rProf.json?.profilePicUrl) : null;
    if (esUrlFotoValida(pic)) {
      const limpia = String(pic).trim();
      cacheFotoUrlEvo.set(clave, { url: limpia, expira: Date.now() + 10 * 60_000 });
      return limpia;
    }
  }

  cacheFotoUrlEvo.set(clave, { url: null, expira: Date.now() + 60_000 });
  return null;
}

async function buscarTelefonoPorFotoEnEvo(photoKey: string): Promise<string | null> {
  if (!photoKey) return null;
  const mapa = await cargarMapaFotosEvo();
  if (!mapa) return null;
  const hits = mapa.porFoto.get(photoKey) || [];
  return hits.length === 1 ? hits[0] : null;
}

async function buscarLidPorTelefonoEnEvo(telefonoNorm: string): Promise<string | null> {
  const cfg = evolutionConfig();
  if (!cfg.key || !telefonoNorm) return null;
  const cacheado = cacheTelefonoAJid.get(telefonoNorm);
  if (cacheado && cacheado.expira > Date.now() && cacheado.jid.toLowerCase().endsWith("@lid")) {
    return cacheado.jid;
  }

  const mapa = await cargarMapaFotosEvo();
  let photoKey = mapa?.fotoPorTel.get(telefonoNorm) || null;
  if (!photoKey) {
    const dig = soloDigitos(telefonoNorm);
    if (dig) {
      const rProf = await evoFetch(
        `/chat/fetchProfile/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ number: dig }) },
        4000
      );
      if (rProf.ok && rProf.json) {
        photoKey = whatsappPhotoKey(rProf.json?.picture || rProf.json?.profilePicUrl);
      }
    }
  }
  if (!photoKey) {
    const rCli = await sbFetch(
      `/clientes?telefono=eq.${encodeURIComponent(telefonoNorm)}&select=foto_url&limit=1`
    );
    if (rCli.ok && Array.isArray(rCli.json) && rCli.json[0]?.foto_url) {
      photoKey = whatsappPhotoKey(rCli.json[0].foto_url);
    }
  }
  if (!photoKey) return null;

  let lids = mapa?.lidPorFoto.get(photoKey) || [];
  if (lids.length === 0) {
    const rChats = await evoFetch(
      `/chat/findChats/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({}) },
      8000
    );
    if (rChats.ok && rChats.json) {
      const mapaAct = await cargarMapaFotosEvo(extraerListaChatsEvo(rChats.json));
      lids = mapaAct?.lidPorFoto.get(photoKey) || [];
    }
  }
  if (lids.length === 1) {
    recordarJidDeTelefono(telefonoNorm, lids[0]);
    return lids[0];
  }
  return null;
}

async function buscarTelefonoPorFotoEnSupabase(photoKey: string): Promise<string | null> {
  if (!photoKey) return null;
  const r = await sbFetch(
    `/clientes?foto_url=ilike.${encodeURIComponent(`*${photoKey}*`)}&select=telefono&limit=5`
  );
  if (!r.ok || !Array.isArray(r.json)) return null;
  const reales = new Set<string>();
  for (const row of r.json) {
    const t = String(row?.telefono || "").trim();
    if (!t || t.toLowerCase().endsWith("@lid")) continue;
    if (pareceTelefonoReal(t)) reales.add(normalizarTelefono(t));
  }
  return reales.size === 1 ? Array.from(reales)[0] : null;
}

function normalizarTextoHuella(v: unknown): string {
  return String(v || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function esContenidoAptoParaHuella(contenidoNorm: string): boolean {
  if (contenidoNorm.length < 8) return false;
  if (/^\[(?:imagen|audio|video|archivo|documento|sticker|nota de voz|ubicaci[oó]n|contacto)\]$/i.test(contenidoNorm)) {
    return false;
  }
  return true;
}

/**
 * Si un chat @lid de Evolution tiene mensajes idénticos (mismo texto no genérico
 * y misma fecha ±120 s) a una ÚNICA conversación con teléfono real ya guardada
 * en Supabase (p. ej. sincronizada vía Chatwoot), devuelve ese teléfono real.
 */
async function buscarTelefonoPorHuellaDeMensajes(
  mensajes: Array<{ contenido?: string; creado_en?: string }>
): Promise<string | null> {
  const todos = mensajes
    .map((m) => ({
      texto: normalizarTextoHuella(m.contenido),
      ts: Date.parse(String(m.creado_en || "")) || 0,
    }))
    .filter((m) => m.ts > 0 && esContenidoAptoParaHuella(m.texto));
  if (todos.length === 0) return null;

  // Tomar hasta 16 candidatos repartidos (más antiguos + más recientes) para no
  // depender solo de los últimos 8 mensajes si hubo audios o mensajes solo en Evolution.
  const candidatos =
    todos.length <= 16
      ? todos
      : [...todos.slice(0, 6), ...todos.slice(Math.floor(todos.length / 2) - 2, Math.floor(todos.length / 2) + 2), ...todos.slice(-6)];

  const minMs = Math.min(...candidatos.map((c) => c.ts)) - 120_000;
  const maxMs = Math.max(...candidatos.map((c) => c.ts)) + 120_000;
  let queryFiltro: string;
  if (maxMs - minMs <= 6 * 3600_000) {
    queryFiltro = `creado_en=gte.${encodeURIComponent(new Date(minMs).toISOString())}&creado_en=lte.${encodeURIComponent(new Date(maxMs).toISOString())}`;
  } else {
    // Agrupar en hasta 6 ventanas compactas de ±120 s para cubrir días/semanas en 1 consulta
    const ordenados = [...candidatos].sort((a, b) => a.ts - b.ts);
    const ventanas: Array<{ gte: number; lte: number }> = [];
    for (const c of ordenados) {
      const ult = ventanas[ventanas.length - 1];
      if (ult && c.ts - 120_000 <= ult.lte) {
        ult.lte = Math.max(ult.lte, c.ts + 120_000);
      } else {
        ventanas.push({ gte: c.ts - 120_000, lte: c.ts + 120_000 });
      }
    }
    const seleccion = ventanas.slice(-6);
    const partes = seleccion.map(
      (v) => `and(creado_en.gte.${new Date(v.gte).toISOString()},creado_en.lte.${new Date(v.lte).toISOString()})`
    );
    queryFiltro = `or=(${encodeURIComponent(partes.join(","))})`;
  }

  const rMsgs = await sbFetch(
    `/mensajes?${queryFiltro}&select=conversacion_id,contenido,creado_en&limit=250`
  );
  if (!rMsgs.ok || !Array.isArray(rMsgs.json) || rMsgs.json.length === 0) return null;

  const matchesPorConv = new Map<string, { count: number; maxLen: number; minDelta: number }>();
  for (const row of rMsgs.json) {
    const convId = String(row?.conversacion_id || "").trim();
    if (!convId) continue;
    const rowTexto = normalizarTextoHuella(row?.contenido);
    const rowTs = Date.parse(String(row?.creado_en || "")) || 0;
    if (!rowTs || !esContenidoAptoParaHuella(rowTexto)) continue;
    for (const c of candidatos) {
      const delta = Math.abs(rowTs - c.ts);
      if (delta <= 120_000 && rowTexto === c.texto) {
        const prev = matchesPorConv.get(convId) || { count: 0, maxLen: 0, minDelta: Infinity };
        prev.count += 1;
        prev.maxLen = Math.max(prev.maxLen, c.texto.length);
        prev.minDelta = Math.min(prev.minDelta, delta);
        matchesPorConv.set(convId, prev);
        break;
      }
    }
  }
  if (matchesPorConv.size === 0) return null;

  const convIds = Array.from(matchesPorConv.keys()).slice(0, 20);
  const rConvs = await sbFetch(
    `/conversaciones?id=in.(${convIds.map((id) => encodeURIComponent(id)).join(",")})&select=id,numero_whatsapp,clientes(telefono)`
  );
  if (!rConvs.ok || !Array.isArray(rConvs.json)) return null;

  const statsPorTel = new Map<string, { count: number; maxLen: number; minDelta: number }>();
  for (const row of rConvs.json) {
    const convId = String(row?.id || "").trim();
    const st = matchesPorConv.get(convId);
    if (!st) continue;
    const candidatosTel = [row?.clientes?.telefono, row?.numero_whatsapp];
    let telReal: string | null = null;
    for (const t of candidatosTel) {
      const raw = String(t || "").trim();
      if (!raw || raw.toLowerCase().endsWith("@lid")) continue;
      if (pareceTelefonoReal(raw)) {
        telReal = normalizarTelefono(raw);
        break;
      }
    }
    if (!telReal) continue;
    const prev = statsPorTel.get(telReal) || { count: 0, maxLen: 0, minDelta: Infinity };
    prev.count += st.count;
    prev.maxLen = Math.max(prev.maxLen, st.maxLen);
    prev.minDelta = Math.min(prev.minDelta, st.minDelta);
    statsPorTel.set(telReal, prev);
  }

  if (statsPorTel.size !== 1) return null;
  const [telUnico, st] = Array.from(statsPorTel.entries())[0];
  if (st.count >= 2 || (st.count === 1 && st.maxLen >= 18 && st.minDelta <= 60_000)) {
    return telUnico;
  }
  return null;
}

async function resolverLidATelefono(
  lidJid: string,
  opciones: { omitirMensajes?: boolean; photoUrlHint?: string | null } = {}
): Promise<string | null> {
  const clave = String(lidJid || "").trim();
  if (!clave) return null;
  const hit = cacheLidTelefono.get(clave);
  if (hit && hit.expira > Date.now()) return hit.telefono;

  const cfg = evolutionConfig();
  if (!cfg.key) return null;

  let photoKey: string | null = whatsappPhotoKey(opciones.photoUrlHint);

  // 1) Evolution v2: Contact usa `remoteJid` (y `id` es cuid en Prisma)
  for (const where of [{ remoteJid: clave }, { id: clave }]) {
    const r = await evoFetch(
      `/chat/findContacts/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({ where }) },
      5000
    );
    const lista: any[] = Array.isArray(r.json)
      ? r.json
      : Array.isArray(r.json?.contacts)
        ? r.json.contacts
        : Array.isArray(r.json?.data)
          ? r.json.data
          : [];
    for (const c of lista) {
      if (!photoKey) photoKey = whatsappPhotoKey(c?.profilePicUrl || c?.picture);
      const tel = extraerTelefonoDeObjetoEvo(c);
      if (tel) {
        cacheLidTelefono.set(clave, { telefono: tel, expira: Date.now() + 15 * 60_000 });
        return tel;
      }
    }
  }

  // 2) Cruce por ID único de foto en Evolution (@s.whatsapp.net): 1 sola consulta cacheada 10 min
  if (photoKey) {
    const telEvo = await buscarTelefonoPorFotoEnEvo(photoKey);
    if (telEvo) {
      cacheLidTelefono.set(clave, { telefono: telEvo, expira: Date.now() + 15 * 60_000 });
      return telEvo;
    }
  }

  // 3) fetchProfile en Evolution v2 (a veces devuelve `wuid` con @s.whatsapp.net)
  const rProf = await evoFetch(
    `/chat/fetchProfile/${encodeURIComponent(cfg.instance)}`,
    { method: "POST", body: JSON.stringify({ number: clave }) },
    4000
  );
  if (rProf.ok && rProf.json) {
    if (!photoKey) photoKey = whatsappPhotoKey(rProf.json?.picture || rProf.json?.profilePicUrl);
    const tel = extraerTelefonoDeObjetoEvo(rProf.json);
    if (tel) {
      cacheLidTelefono.set(clave, { telefono: tel, expira: Date.now() + 15 * 60_000 });
      return tel;
    }
  }

  // 4) whatsappNumbers en Evolution v2.3.8+ (por si resuelve @lid → jid real)
  const rWaNum = await evoFetch(
    `/chat/whatsappNumbers/${encodeURIComponent(cfg.instance)}`,
    { method: "POST", body: JSON.stringify({ numbers: [clave] }) },
    4000
  );
  if (rWaNum.ok && rWaNum.json) {
    const lista = Array.isArray(rWaNum.json) ? rWaNum.json : [rWaNum.json];
    for (const item of lista) {
      const tel = extraerTelefonoDeObjetoEvo({ ...item, remoteJid: item?.jid || item?.remoteJid });
      if (tel && soloDigitos(tel) !== soloDigitos(clave)) {
        cacheLidTelefono.set(clave, { telefono: tel, expira: Date.now() + 15 * 60_000 });
        return tel;
      }
    }
  }

  // 5) Mensajes del mismo chat en Evolution (alguno puede traer remoteJidAlt/senderPn
  //    o coincidir por huella de texto/fecha con un chat real ya guardado en Supabase)
  if (!opciones.omitirMensajes) {
    const rMsgs = await evoFetch(
      `/chat/findMessages/${encodeURIComponent(cfg.instance)}`,
      {
        method: "POST",
        body: JSON.stringify({ where: { key: { remoteJid: clave } }, page: 1, offset: 25 }),
      },
      5000
    );
    if (rMsgs.ok && rMsgs.json) {
      const listaMsgs = extraerListaMensajesEvo(rMsgs.json);
      for (const m of listaMsgs) {
        const tel = extraerTelefonoDeObjetoEvo(m);
        if (tel) {
          cacheLidTelefono.set(clave, { telefono: tel, expira: Date.now() + 15 * 60_000 });
          return tel;
        }
      }
      const mapeadosHuella = listaMsgs
        .map((m) => mapMensajeEvolution(m))
        .filter((m): m is MensajeEvoMapeado => Boolean(m));
      const telHuella = await buscarTelefonoPorHuellaDeMensajes(mapeadosHuella);
      if (telHuella) {
        cacheLidTelefono.set(clave, { telefono: telHuella, expira: Date.now() + 15 * 60_000 });
        return telHuella;
      }
    }
  }

  // 6) Chatwoot (si Evolution le sincronizó este @lid con teléfono real)
  const telCw = await buscarTelefonoLidEnChatwoot(clave);
  if (telCw) {
    cacheLidTelefono.set(clave, { telefono: telCw, expira: Date.now() + 15 * 60_000 });
    return telCw;
  }

  // 7) Respaldo por ID de foto en Supabase (solo si Evolution no tuvo contacto @s.whatsapp.net)
  if (photoKey) {
    const telEvo2 = await buscarTelefonoPorFotoEnEvo(photoKey);
    if (telEvo2) {
      cacheLidTelefono.set(clave, { telefono: telEvo2, expira: Date.now() + 15 * 60_000 });
      return telEvo2;
    }
    const telSb = await buscarTelefonoPorFotoEnSupabase(photoKey);
    if (telSb) {
      cacheLidTelefono.set(clave, { telefono: telSb, expira: Date.now() + 15 * 60_000 });
      return telSb;
    }
  }

  cacheLidTelefono.set(clave, { telefono: null, expira: Date.now() + 3 * 60_000 });
  return null;
}

async function resolverTelefonoDeItem(
  item: any,
  mapaLidLocal?: Map<string, string>
): Promise<{ telefono: string; display: string; jid: string } | null> {
  const key = item?.key || {};
  const remoteJid = String(key.remoteJid || item?.remoteJid || "").trim();
  if (!remoteJid || esJidIgnorable(remoteJid)) return null;

  const candidatosDirectos = [
    key.remoteJidAlt,
    item?.remoteJidAlt,
    item?.senderPn,
    item?.participantPn,
    key.participantAlt,
    remoteJid,
  ];
  for (const cand of candidatosDirectos) {
    const dig = extraerDigitosDeJid(cand) || (typeof cand === "string" && !cand.includes("@") && pareceTelefonoReal(cand) ? soloDigitos(cand) : null);
    if (dig) {
      const tel = normalizarTelefono(dig);
      recordarJidDeTelefono(tel, remoteJid);
      return { telefono: tel, display: tel, jid: remoteJid };
    }
  }

  if (remoteJid.toLowerCase().endsWith("@lid")) {
    const local = mapaLidLocal?.get(remoteJid);
    if (local) {
      recordarJidDeTelefono(local, remoteJid);
      return { telefono: local, display: local, jid: remoteJid };
    }
    const resuelto = await resolverLidATelefono(remoteJid);
    if (resuelto) {
      recordarJidDeTelefono(resuelto, remoteJid);
      return { telefono: resuelto, display: resuelto, jid: remoteJid };
    }
    // Último recurso: NO descartar mensajes de WhatsApp cuando Evolution aún
    // no entrega el número real para un @lid; guardar usando el JID @lid.
    const push = limpiarNombrePush(item?.pushName);
    recordarJidDeTelefono(remoteJid, remoteJid);
    return {
      telefono: remoteJid,
      display: push || `WhatsApp ${soloDigitos(remoteJid).slice(-6) || remoteJid}`,
      jid: remoteJid,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Mapeo de mensajes de Evolution / Baileys
// ---------------------------------------------------------------------------

type MensajeEvoMapeado = {
  whatsapp_message_id: string;
  tipo: "recibido" | "enviado";
  contenido: string;
  tipo_contenido: "texto" | "audio" | "imagen" | "video" | "archivo";
  hasMedia: boolean;
  creado_en: string;
  rawItem: any;
};

function fechaIsoDeTimestamp(ts: any): string {
  if (ts && typeof ts === "object" && typeof ts.low === "number") {
    ts = ts.low;
  }
  const n = Number(ts);
  if (Number.isFinite(n) && n > 0) {
    return new Date(n > 1e12 ? n : n * 1000).toISOString();
  }
  if (typeof ts === "string") {
    const p = Date.parse(ts);
    if (!Number.isNaN(p)) return new Date(p).toISOString();
  }
  return new Date().toISOString();
}

function desenvolverMensaje(msg: any): any {
  let actual = msg;
  for (let i = 0; i < 5 && actual && typeof actual === "object"; i += 1) {
    if (actual.ephemeralMessage?.message) { actual = actual.ephemeralMessage.message; continue; }
    if (actual.viewOnceMessage?.message) { actual = actual.viewOnceMessage.message; continue; }
    if (actual.viewOnceMessageV2?.message) { actual = actual.viewOnceMessageV2.message; continue; }
    if (actual.viewOnceMessageV2Extension?.message) { actual = actual.viewOnceMessageV2Extension.message; continue; }
    if (actual.documentWithCaptionMessage?.message) { actual = actual.documentWithCaptionMessage.message; continue; }
    if (actual.editedMessage?.message) { actual = actual.editedMessage.message; continue; }
    break;
  }
  return actual;
}

function mapMensajeEvolution(item: any): MensajeEvoMapeado | null {
  const key = item?.key;
  if (!key?.id) return null;

  const rawMsg = desenvolverMensaje(item?.message);
  if (!rawMsg || typeof rawMsg !== "object") return null;

  // Ignorar mensajes técnicos o reacciones (no son burbujas reales)
  if (
    rawMsg.protocolMessage ||
    rawMsg.senderKeyDistributionMessage ||
    rawMsg.reactionMessage ||
    rawMsg.keepInChatMessage
  ) {
    return null;
  }

  let tipoContenido: MensajeEvoMapeado["tipo_contenido"] = "texto";
  let hasMedia = false;
  let contenido = "";

  if (typeof rawMsg.conversation === "string") {
    contenido = rawMsg.conversation;
  } else if (rawMsg.extendedTextMessage?.text) {
    contenido = String(rawMsg.extendedTextMessage.text);
  } else if (rawMsg.imageMessage) {
    tipoContenido = "imagen";
    hasMedia = true;
    contenido = String(rawMsg.imageMessage.caption || "").trim() || "[imagen]";
  } else if (rawMsg.stickerMessage) {
    tipoContenido = "imagen";
    hasMedia = true;
    contenido = "[sticker]";
  } else if (rawMsg.videoMessage) {
    tipoContenido = "video";
    hasMedia = true;
    contenido = String(rawMsg.videoMessage.caption || "").trim() || "[video]";
  } else if (rawMsg.audioMessage) {
    tipoContenido = "audio";
    hasMedia = true;
    contenido = "[audio]";
  } else if (rawMsg.documentMessage) {
    tipoContenido = "archivo";
    hasMedia = true;
    contenido =
      String(rawMsg.documentMessage.caption || rawMsg.documentMessage.fileName || "").trim() ||
      "[archivo]";
  } else if (rawMsg.buttonsResponseMessage?.selectedDisplayText) {
    contenido = String(rawMsg.buttonsResponseMessage.selectedDisplayText);
  } else if (rawMsg.listResponseMessage?.title) {
    contenido = String(rawMsg.listResponseMessage.title);
  } else if (rawMsg.templateButtonReplyMessage?.selectedDisplayText) {
    contenido = String(rawMsg.templateButtonReplyMessage.selectedDisplayText);
  } else if (rawMsg.locationMessage) {
    const loc = rawMsg.locationMessage;
    contenido = loc.name ? `📍 ${loc.name}` : "📍 Ubicación";
  } else if (rawMsg.contactMessage) {
    contenido = `👤 Contacto: ${rawMsg.contactMessage.displayName || ""}`.trim();
  } else if (rawMsg.contactsArrayMessage) {
    contenido = "👤 Contactos compartidos";
  }

  contenido = String(contenido || "").trim();
  if (!contenido && !hasMedia) return null;

  return {
    whatsapp_message_id: String(key.id),
    tipo: key.fromMe === true ? "enviado" : "recibido",
    contenido: contenido || `[${tipoContenido}]`,
    tipo_contenido: tipoContenido,
    hasMedia,
    creado_en: fechaIsoDeTimestamp(item?.messageTimestamp),
    rawItem: item,
  };
}

function resumenParaLista(m: MensajeEvoMapeado): string {
  if (m.tipo_contenido === "audio") return "[audio]";
  if (m.tipo_contenido === "imagen") {
    if (m.contenido === "[sticker]") return "✨ Sticker";
    return m.contenido === "[imagen]" ? "[imagen]" : `📷 ${m.contenido}`;
  }
  if (m.tipo_contenido === "video") {
    return m.contenido === "[video]" ? "[video]" : `🎥 ${m.contenido}`;
  }
  return m.contenido;
}

// ---------------------------------------------------------------------------
// Descarga de adjunto directo desde Evolution → Supabase Storage
// ---------------------------------------------------------------------------

const cacheMediaFallida = new Map<string, number>();

async function descargarYSubirMediaEvolution(
  item: any,
  tipoContenido: MensajeEvoMapeado["tipo_contenido"],
  opciones: { creadoEn?: string; maxEdadMs?: number; timeoutMs?: number } = {}
): Promise<string | null> {
  const cfg = evolutionConfig();
  const keyId = item?.key?.id ? String(item.key.id) : "";
  if (!cfg.key || !keyId) return null;

  const exp = cacheMediaFallida.get(keyId);
  if (exp && exp > Date.now()) return null;

  if (opciones.maxEdadMs && opciones.creadoEn) {
    const ts = Date.parse(opciones.creadoEn);
    if (Number.isFinite(ts) && Date.now() - ts > opciones.maxEdadMs) {
      return null;
    }
  }

  const r = await evoFetch(
    `/chat/getBase64FromMediaMessage/${encodeURIComponent(cfg.instance)}`,
    {
      method: "POST",
      body: JSON.stringify({
        message: { key: item.key, message: item.message },
        convertToMp4: false,
      }),
    },
    opciones.timeoutMs || 12_000
  );

  if (!r.ok || !r.json) {
    cacheMediaFallida.set(keyId, Date.now() + 30 * 60_000);
    return null;
  }
  const rawBase64 = String(r.json?.base64 || "");
  if (!rawBase64) {
    cacheMediaFallida.set(keyId, Date.now() + 30 * 60_000);
    return null;
  }

  let mime = String(r.json?.mimetype || "").split(";")[0].trim().toLowerCase();
  let puro = rawBase64;
  const mDataUri = /^data:([^;]+);base64,(.+)$/i.exec(rawBase64);
  if (mDataUri) {
    if (!mime) mime = mDataUri[1].toLowerCase();
    puro = mDataUri[2];
  }
  if (!mime) {
    mime =
      tipoContenido === "audio" ? "audio/ogg"
      : tipoContenido === "imagen" ? "image/jpeg"
      : tipoContenido === "video" ? "video/mp4"
      : "application/octet-stream";
  }

  let bytes: Buffer;
  try {
    bytes = Buffer.from(puro, "base64");
  } catch {
    return null;
  }
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) return null;

  const url = await subirMediaAStorage(
    new Uint8Array(bytes),
    mime,
    nombreBaseDeTipo(tipoContenido)
  );
  if (url) return url;

  // Plan B si Storage falló temporalmente y el archivo es pequeño
  if (bytes.length <= 1_500_000) {
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Estado de conexión en config_general
// ---------------------------------------------------------------------------

let ultimoEstadoCache: { estado: string; en: number } | null = null;
let ultimaConsultaEstado = 0;

export async function registrarEstadoEvolution(
  estadoRaw: unknown,
  forzar = false
): Promise<string | null> {
  const estado = String(estadoRaw || "").trim().toLowerCase();
  if (!estado) return null;

  const ahoraMs = Date.now();
  if (
    !forzar &&
    ultimoEstadoCache &&
    ultimoEstadoCache.estado === estado &&
    ahoraMs - ultimoEstadoCache.en < 5 * 60_000
  ) {
    return estado;
  }

  const ahora = new Date(ahoraMs).toISOString();
  const resp = await sbFetch("/config_general?on_conflict=clave", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([
      {
        clave: "evolution_personal_estado",
        valor: estado,
        descripcion: "Último estado de conexión de WhatsApp Personal (Evolution)",
        actualizado_en: ahora,
      },
      {
        clave: "evolution_personal_actualizado_en",
        valor: ahora,
        descripcion: "Última verificación del estado de Evolution",
        actualizado_en: ahora,
      },
    ]),
  });
  if (resp.ok) {
    ultimoEstadoCache = { estado, en: ahoraMs };
  }
  return estado;
}

export async function consultarEstadoEvolution(): Promise<{
  conectado: boolean;
  estado: string | null;
  error: string | null;
}> {
  const cfg = evolutionConfig();
  if (!cfg.key) {
    return { conectado: false, estado: null, error: "Falta EVOLUTION_API_KEY en Vercel" };
  }
  ultimaConsultaEstado = Date.now();
  const r = await evoFetch(`/instance/connectionState/${encodeURIComponent(cfg.instance)}`, {}, 8000);
  if (!r.ok) {
    return { conectado: false, estado: null, error: `HTTP ${r.status}: ${r.texto.slice(0, 120)}` };
  }
  const estado = String(r.json?.instance?.state || r.json?.state || "").toLowerCase() || null;
  if (estado) {
    void registrarEstadoEvolution(estado);
  }
  return {
    conectado: estado === "open",
    estado,
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Cliente y conversación unificada en Supabase
// ---------------------------------------------------------------------------

type ConvSb = {
  id: string;
  cliente_id: string | null;
  numero_whatsapp: string | null;
  fuente: string | null;
  ultimo_mensaje: string | null;
  ultimo_mensaje_en: string | null;
  ultimo_entrante_en?: string | null;
  no_leidos: number | null;
  ultimo_leido_en: string | null;
};

let cacheMapaEvo: {
  expira: number;
  mapa: Map<string, ConvSb & { clientes?: { id?: string; foto_url?: string | null } | null }>;
} | null = null;

async function asegurarClienteYConversacion(opts: {
  telefono: string;
  display: string;
  pushName: string | null;
  pushNameConfiable?: boolean;
  fotoUrl: string | null;
  esEntrante: boolean;
  resumen: string;
  fechaIso: string;
  lidJid?: string | null;
}): Promise<ConvSb | null> {
  // 1) Buscar o crear cliente por teléfono
  let clienteId: string | null = null;
  let clienteExistente: any = null;
  const busq = await sbFetch(
    `/clientes?telefono=eq.${encodeURIComponent(opts.telefono)}&select=id,nombre,nombre_manual,foto_url,telefono_display&limit=1`
  );
  if (busq.ok && Array.isArray(busq.json) && busq.json.length > 0) {
    clienteExistente = busq.json[0];
    clienteId = clienteExistente.id;
  }

  const displayReal =
    !opts.telefono.toLowerCase().endsWith("@lid") &&
    !/[a-z]/i.test(String(opts.display || "").trim()) &&
    pareceTelefonoReal(opts.display)
      ? normalizarTelefono(opts.display)
      : null;

  // Si antes se guardó temporalmente bajo @lid y ahora ya conocemos el teléfono real,
  // reutilizar o fusionar esa ficha temporal para no duplicar la conversación.
  if (
    opts.lidJid &&
    opts.lidJid.toLowerCase().endsWith("@lid") &&
    !opts.telefono.toLowerCase().endsWith("@lid")
  ) {
    const rTemp = await sbFetch(
      `/clientes?telefono=eq.${encodeURIComponent(opts.lidJid)}&select=id,nombre,nombre_manual,foto_url,telefono_display&limit=1`
    );
    const cliTemp = rTemp.ok && Array.isArray(rTemp.json) ? rTemp.json[0] : null;
    if (cliTemp?.id && cliTemp.id !== clienteId) {
      if (!clienteId) {
        // Promover el cliente temporal al teléfono real
        const promo = await depurar("clientes", {
          telefono: opts.telefono,
          telefono_display: displayReal || opts.telefono,
          actualizado_en: new Date().toISOString(),
        });
        const updCli = await sbFetch(`/clientes?id=eq.${cliTemp.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(promo),
        });
        if (updCli.ok) {
          await sbFetch(`/conversaciones?cliente_id=eq.${cliTemp.id}`, {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify(
              await depurar("conversaciones", {
                numero_whatsapp: opts.telefono,
                actualizado_en: new Date().toISOString(),
              })
            ),
          });
          clienteId = cliTemp.id;
          clienteExistente = cliTemp;
        }
      } else {
        // Ya existía el cliente real: mover conversaciones del temporal al real
        await sbFetch(`/conversaciones?cliente_id=eq.${cliTemp.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(
            await depurar("conversaciones", {
              cliente_id: clienteId,
              numero_whatsapp: opts.telefono,
              actualizado_en: new Date().toISOString(),
            })
          ),
        });
        await sbFetch(`/clientes?id=eq.${cliTemp.id}`, { method: "DELETE" });
      }
    }
  }

  const pushLimpio = limpiarNombrePush(opts.pushName);
  const puedeUsarNombre = Boolean((opts.esEntrante || opts.pushNameConfiable) && pushLimpio);

  if (!clienteId) {
    const nombreInicial = puedeUsarNombre
      ? String(pushLimpio)
      : "Cliente WhatsApp";
    const nuevoCli = await depurar("clientes", {
      telefono: opts.telefono,
      telefono_display: displayReal,
      nombre: nombreInicial,
      foto_url: opts.fotoUrl,
      estado: "nuevo_lead",
    });
    const creacion = await sbFetch("/clientes", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify([nuevoCli]),
    });
    if (creacion.ok && Array.isArray(creacion.json) && creacion.json.length > 0) {
      clienteId = creacion.json[0].id;
    } else {
      // Carrera con Chatwoot/otro evento
      const rebusq = await sbFetch(
        `/clientes?telefono=eq.${encodeURIComponent(opts.telefono)}&select=id&limit=1`
      );
      if (rebusq.ok && Array.isArray(rebusq.json) && rebusq.json.length > 0) {
        clienteId = rebusq.json[0].id;
      }
    }
  } else {
    const cambios: Record<string, any> = {};
    const nombreActual = String(clienteExistente?.nombre || "").trim();
    const tieneManual = Boolean(String(clienteExistente?.nombre_manual || "").trim());
    if (
      !tieneManual &&
      puedeUsarNombre &&
      esNombrePropioInvalido(nombreActual)
    ) {
      cambios.nombre = String(pushLimpio);
    } else if (!tieneManual && nombreActual && nombreActual !== "Cliente WhatsApp" && esNombrePropioInvalido(nombreActual)) {
      cambios.nombre = "Cliente WhatsApp";
    }
    const dispActual = String(clienteExistente?.telefono_display || "").trim();
    if (dispActual && (/[a-z]/i.test(dispActual) || !pareceTelefonoReal(dispActual))) {
      cambios.telefono_display = displayReal;
    }
    if (debeActualizarFotoCliente(clienteExistente?.foto_url, opts.fotoUrl)) {
      cambios.foto_url = opts.fotoUrl;
    }
    if (Object.keys(cambios).length > 0) {
      cambios.actualizado_en = new Date().toISOString();
      await sbFetch(`/clientes?id=eq.${clienteId}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(await depurar("clientes", cambios)),
      });
    }
  }

  if (!clienteId) return null;

  // 2) Buscar conversación unificada del cliente (prioriza fuente='evolution')
  const rConv = await sbFetch(
    `/conversaciones?cliente_id=eq.${encodeURIComponent(clienteId)}&select=id,cliente_id,numero_whatsapp,fuente,ultimo_mensaje,ultimo_mensaje_en,ultimo_entrante_en,no_leidos,ultimo_leido_en&order=ultimo_mensaje_en.desc.nullslast`
  );
  const filas: ConvSb[] = rConv.ok && Array.isArray(rConv.json) ? rConv.json : [];
  let conv = filas.find((f) => f.fuente === "evolution") || filas[0] || null;

  if (!conv) {
    const nuevaConv = await depurar("conversaciones", {
      cliente_id: clienteId,
      numero_whatsapp: opts.telefono,
      fuente: "evolution",
      ultimo_mensaje: opts.resumen,
      ultimo_mensaje_en: opts.fechaIso,
      ...(opts.esEntrante ? { ultimo_entrante_en: opts.fechaIso } : {}),
      actualizado_en: new Date().toISOString(),
    });
    const insConv = await sbFetch("/conversaciones", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify([nuevaConv]),
    });
    if (insConv.ok && Array.isArray(insConv.json) && insConv.json.length > 0) {
      cacheMapaEvo = null;
      return insConv.json[0] as ConvSb;
    }
    cacheMapaEvo = null;
    const rRe = await sbFetch(
      `/conversaciones?cliente_id=eq.${encodeURIComponent(clienteId)}&select=id,cliente_id,numero_whatsapp,fuente,ultimo_mensaje,ultimo_mensaje_en,ultimo_entrante_en,no_leidos,ultimo_leido_en&limit=1`
    );
    return rRe.ok && Array.isArray(rRe.json) && rRe.json.length > 0 ? (rRe.json[0] as ConvSb) : null;
  }

  // Actualizar resumen solo si este mensaje es más reciente (o completa ultimo_entrante_en)
  const tsActual = Date.parse(conv.ultimo_mensaje_en || "1970-01-01T00:00:00Z") || 0;
  const tsNuevo = Date.parse(opts.fechaIso) || 0;
  const esMasReciente = tsNuevo >= tsActual - 3000;
  const tsEntranteActual = Date.parse(conv.ultimo_entrante_en || "1970-01-01T00:00:00Z") || 0;
  const actualizarEntrante = opts.esEntrante && tsNuevo > tsEntranteActual;

  const cambiosConv: Record<string, any> = {};
  if (esMasReciente && (conv.ultimo_mensaje !== opts.resumen || conv.ultimo_mensaje_en !== opts.fechaIso)) {
    cambiosConv.ultimo_mensaje = opts.resumen;
    cambiosConv.ultimo_mensaje_en = opts.fechaIso;
  }
  if (actualizarEntrante) {
    cambiosConv.ultimo_entrante_en = opts.fechaIso;
  }
  if (Object.keys(cambiosConv).length > 0) {
    cambiosConv.actualizado_en = new Date().toISOString();
    await sbFetch(`/conversaciones?id=eq.${conv.id}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(await depurar("conversaciones", cambiosConv)),
    });
    if (cambiosConv.ultimo_mensaje !== undefined) conv.ultimo_mensaje = cambiosConv.ultimo_mensaje;
    if (cambiosConv.ultimo_mensaje_en !== undefined) conv.ultimo_mensaje_en = cambiosConv.ultimo_mensaje_en;
    if (cambiosConv.ultimo_entrante_en !== undefined) conv.ultimo_entrante_en = cambiosConv.ultimo_entrante_en;
  }

  return conv;
}

// ---------------------------------------------------------------------------
// Deduplicación e inserción de mensajes
// ---------------------------------------------------------------------------

const MARCADORES = new Set(["", "[audio]", "[imagen]", "[video]", "[archivo]", "[nota_de_voz]", "[sticker]"]);

function esMarcador(v: string | null | undefined): boolean {
  return MARCADORES.has(String(v || "").trim().toLowerCase());
}

type MsgSbExistente = {
  id: string;
  whatsapp_message_id: string | null;
  tipo: string | null;
  tipo_contenido: string | null;
  contenido: string | null;
  url_archivo: string | null;
  creado_en: string;
};

function coincideHuella(m: MensajeEvoMapeado, ex: MsgSbExistente): boolean {
  if ((ex.tipo || "") !== m.tipo) return false;
  if ((ex.tipo_contenido || "texto") !== m.tipo_contenido) return false;
  const tA = Date.parse(m.creado_en);
  const tB = Date.parse(ex.creado_en);
  const dif = Math.abs(tA - tB);
  if (Number.isNaN(tA) || Number.isNaN(tB) || dif > 90_000) return false;
  const cA = m.contenido.trim();
  const cB = String(ex.contenido || "").trim();
  if (cA === cB) return true;
  return m.tipo_contenido !== "texto" && dif <= 30_000 && (esMarcador(cA) || esMarcador(cB));
}

async function sincronizarMensajesDeConv(
  conv: ConvSb,
  mapeados: MensajeEvoMapeado[],
  res: ResultadoSyncEvo,
  opciones: { esWebhook?: boolean } = {}
): Promise<void> {
  if (mapeados.length === 0) return;

  const ordenados = [...mapeados].sort((a, b) => Date.parse(a.creado_en) - Date.parse(b.creado_en));
  const tMin = Math.min(...ordenados.map((m) => Date.parse(m.creado_en)));
  const desde = new Date((Number.isFinite(tMin) ? tMin : Date.now()) - 5 * 60_000).toISOString();
  const waIds = ordenados.map((m) => m.whatsapp_message_id);

  const colsMsg = await columnasDe("mensajes");
  const tieneColWaId = !colsMsg || colsMsg.has("whatsapp_message_id");
  const sel = tieneColWaId
    ? "id,whatsapp_message_id,tipo,tipo_contenido,contenido,creado_en"
    : "id,tipo,tipo_contenido,contenido,creado_en";

  const [rVentana, rUrls, rPesados, rPorId] = await Promise.all([
    sbFetch(`/mensajes?conversacion_id=eq.${conv.id}&creado_en=gte.${encodeURIComponent(desde)}&select=${sel}&order=creado_en.desc&limit=300`),
    sbFetch(`/mensajes?conversacion_id=eq.${conv.id}&creado_en=gte.${encodeURIComponent(desde)}&url_archivo=not.like.data:*&select=id,url_archivo&order=creado_en.desc&limit=300`),
    sbFetch(`/mensajes?conversacion_id=eq.${conv.id}&creado_en=gte.${encodeURIComponent(desde)}&url_archivo=like.data:*&select=id&order=creado_en.desc&limit=300`),
    tieneColWaId && waIds.length > 0
      ? sbFetch(`/mensajes?conversacion_id=eq.${conv.id}&whatsapp_message_id=in.(${waIds.map((x) => encodeURIComponent(x)).join(",")})&select=${sel}`)
      : Promise.resolve({ ok: true, status: 200, json: [], texto: "" } as Resp),
  ]);

  const mapaUrls = new Map<string, string>();
  for (const u of Array.isArray(rUrls.json) ? rUrls.json : []) {
    if (u?.id && u?.url_archivo) mapaUrls.set(String(u.id), String(u.url_archivo));
  }
  const conDataUri = new Set<string>(
    (Array.isArray(rPesados.json) ? rPesados.json : []).map((r: any) => String(r?.id))
  );

  const porIdExistente = new Map<string, MsgSbExistente>();
  for (const lista of [rVentana.json, rPorId.json]) {
    for (const row of Array.isArray(lista) ? lista : []) {
      if (!row?.id || porIdExistente.has(String(row.id))) continue;
      porIdExistente.set(String(row.id), {
        whatsapp_message_id: null,
        ...row,
        url_archivo:
          mapaUrls.get(String(row.id)) ??
          (conDataUri.has(String(row.id)) ? "data:archivo-omitido" : null),
      });
    }
  }
  const existentes = Array.from(porIdExistente.values());

  let huboEntranteNuevo = false;

  for (const m of ordenados) {
    const porWaId = existentes.find((e) => e.whatsapp_message_id && e.whatsapp_message_id === m.whatsapp_message_id);
    if (porWaId) {
      // Si faltaba el adjunto o tenía solo marcador y ahora trae pie, completar.
      const cambios: Record<string, any> = {};
      if (m.hasMedia && !porWaId.url_archivo) {
        const url = await descargarYSubirMediaEvolution(m.rawItem, m.tipo_contenido, {
          creadoEn: m.creado_en,
          maxEdadMs: opciones.esWebhook ? undefined : 24 * 3600_000,
          timeoutMs: opciones.esWebhook ? 12_000 : 4_500,
        });
        if (url) cambios.url_archivo = url;
      }
      if (!esMarcador(m.contenido) && esMarcador(porWaId.contenido)) {
        cambios.contenido = m.contenido;
      }
      if (Object.keys(cambios).length > 0) {
        const patch = await sbFetch(`/mensajes?id=eq.${porWaId.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(await depurar("mensajes", cambios)),
        });
        if (patch.ok) res.mensajes_actualizados += 1;
      }
      continue;
    }

    const gemelo = existentes.find((e) => coincideHuella(m, e));
    if (gemelo) {
      const cambios: Record<string, any> = {};
      if (tieneColWaId && !gemelo.whatsapp_message_id) {
        cambios.whatsapp_message_id = m.whatsapp_message_id;
      }
      if (!esMarcador(m.contenido) && esMarcador(gemelo.contenido)) {
        cambios.contenido = m.contenido;
      }
      if (m.hasMedia && !gemelo.url_archivo) {
        const url = await descargarYSubirMediaEvolution(m.rawItem, m.tipo_contenido, {
          creadoEn: m.creado_en,
          maxEdadMs: opciones.esWebhook ? undefined : 24 * 3600_000,
          timeoutMs: opciones.esWebhook ? 12_000 : 4_500,
        });
        if (url) cambios.url_archivo = url;
      }
      if (Object.keys(cambios).length > 0) {
        const patch = await sbFetch(`/mensajes?id=eq.${gemelo.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(await depurar("mensajes", cambios)),
        });
        if (patch.ok) {
          if (cambios.whatsapp_message_id) res.mensajes_vinculados += 1;
          else res.mensajes_actualizados += 1;
        }
      }
      continue;
    }

    let urlArchivo: string | null = null;
    if (m.hasMedia) {
      urlArchivo = await descargarYSubirMediaEvolution(m.rawItem, m.tipo_contenido, {
        creadoEn: m.creado_en,
        maxEdadMs: opciones.esWebhook ? undefined : 24 * 3600_000,
        timeoutMs: opciones.esWebhook ? 12_000 : 4_500,
      });
    }

    const fila = await depurar("mensajes", {
      conversacion_id: conv.id,
      tipo: m.tipo,
      contenido: m.contenido,
      tipo_contenido: m.tipo_contenido,
      url_archivo: urlArchivo,
      creado_en: m.creado_en,
      ...(tieneColWaId ? { whatsapp_message_id: m.whatsapp_message_id } : {}),
    });

    const ins = await sbFetch("/mensajes", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([fila]),
    });

    if (ins.ok) {
      res.mensajes_nuevos += 1;
      if (m.tipo === "recibido") huboEntranteNuevo = true;
      existentes.push({
        id: `nuevo-${m.whatsapp_message_id}`,
        whatsapp_message_id: m.whatsapp_message_id,
        tipo: m.tipo,
        tipo_contenido: m.tipo_contenido,
        contenido: m.contenido,
        url_archivo: urlArchivo,
        creado_en: m.creado_en,
      });
    } else if (ins.status === 409 || /duplicate key|23505/i.test(ins.texto || "")) {
      // Ya insertado en paralelo por otra carrera: no es error.
    } else {
      res.errores.push(`mensaje ${m.whatsapp_message_id}: (${ins.status}) ${ins.texto.slice(0, 140)}`);
    }
  }

  if (huboEntranteNuevo) {
    await sbFetch("/rpc/sincronizar_no_leidos", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: "{}",
    });
  }
}

// ---------------------------------------------------------------------------
// API pública 1: Webhook directo de Evolution
// ---------------------------------------------------------------------------

export type ResultadoSyncEvo = {
  ok: boolean;
  evento?: string;
  estado_conexion?: string | null;
  conversaciones_recorridas: number;
  mensajes_nuevos: number;
  mensajes_actualizados: number;
  mensajes_vinculados: number;
  errores: string[];
  actividad_maxima_ms: number;
  pendientes: number;
  tardo_ms: number;
};

function nuevoResultadoEvo(): ResultadoSyncEvo {
  return {
    ok: true,
    conversaciones_recorridas: 0,
    mensajes_nuevos: 0,
    mensajes_actualizados: 0,
    mensajes_vinculados: 0,
    errores: [],
    actividad_maxima_ms: 0,
    pendientes: 0,
    tardo_ms: 0,
  };
}

export async function registrarBreadcrumbWebhookEvolution(info: Record<string, any>): Promise<void> {
  try {
    const ahora = new Date().toISOString();
    await sbFetch("/config_general?on_conflict=clave", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([
        {
          clave: "evolution_ultimo_webhook",
          valor: JSON.stringify({ en: ahora, ...info }).slice(0, 2000),
          descripcion: "Último payload recibido en /api/evolution/webhook (solo metadatos)",
          actualizado_en: ahora,
        },
      ]),
    });
  } catch {
    // Nunca romper el webhook por telemetría
  }
}

export async function procesarWebhookEvolution(body: any): Promise<ResultadoSyncEvo> {
  const inicio = Date.now();
  const res = nuevoResultadoEvo();
  try {
    if (!body || typeof body !== "object") {
      res.tardo_ms = Date.now() - inicio;
      return res;
    }

    const evento = String(body.event || "").trim();
    const eventoNorm = evento.toLowerCase().replace(/_/g, ".");
    res.evento = eventoNorm || "desconocido";

    const cfg = evolutionConfig();
    if (body.instance && String(body.instance).trim() !== cfg.instance) {
      // Otra instancia en el mismo Evolution: ignorar sin error.
      res.tardo_ms = Date.now() - inicio;
      return res;
    }

    if (eventoNorm === "connection.update") {
      const estado = body?.data?.state ?? body?.state ?? null;
      if (estado) {
        res.estado_conexion = await registrarEstadoEvolution(estado, true);
      }
      res.tardo_ms = Date.now() - inicio;
      return res;
    }

    if (eventoNorm === "messages.upsert" || eventoNorm === "send.message") {
      const itemsRaw = Array.isArray(body.data)
        ? body.data
        : Array.isArray(body.data?.messages)
          ? body.data.messages
          : body.data
            ? [body.data]
            : [];

      if (itemsRaw[0] && typeof itemsRaw[0] === "object") {
        const primero = itemsRaw[0];
        void registrarBreadcrumbWebhookEvolution({
          autorizado: true,
          evento: eventoNorm,
          body_keys: Object.keys(body),
          data_keys: Object.keys(primero),
          key: primero?.key || null,
          senderPn: primero?.senderPn || null,
          participantPn: primero?.participantPn || null,
          remoteJidAlt: primero?.remoteJidAlt || null,
        });
      }

      // Agrupar por teléfono resuelto (normalmente llega 1 mensaje)
      const porTelefono = new Map<
        string,
        {
          telefono: string;
          display: string;
          jid: string;
          lidJid: string | null;
          pushName: string | null;
          esEntrante: boolean;
          mensajes: MensajeEvoMapeado[];
        }
      >();

      for (const item of itemsRaw) {
        const mapeado = mapMensajeEvolution(item);
        if (!mapeado) continue;
        const infoTel = await resolverTelefonoDeItem(item);
        if (!infoTel) continue;

        const ts = Date.parse(mapeado.creado_en) || 0;
        res.actividad_maxima_ms = Math.max(res.actividad_maxima_ms, ts);

        const actual = porTelefono.get(infoTel.telefono);
        const pushName = item?.pushName ? String(item.pushName) : null;
        const lidJid = infoTel.jid.toLowerCase().endsWith("@lid") ? infoTel.jid : null;
        if (!actual) {
          porTelefono.set(infoTel.telefono, {
            telefono: infoTel.telefono,
            display: infoTel.display,
            jid: infoTel.jid,
            lidJid,
            pushName: mapeado.tipo === "recibido" ? pushName : null,
            esEntrante: mapeado.tipo === "recibido",
            mensajes: [mapeado],
          });
        } else {
          if (!actual.lidJid && lidJid) actual.lidJid = lidJid;
          actual.mensajes.push(mapeado);
          if (mapeado.tipo === "recibido") {
            actual.esEntrante = true;
            if (!actual.pushName && pushName) actual.pushName = pushName;
          }
        }
      }

      for (const grupo of Array.from(porTelefono.values())) {
        res.conversaciones_recorridas += 1;
        const ordenados = [...grupo.mensajes].sort(
          (a, b) => Date.parse(a.creado_en) - Date.parse(b.creado_en)
        );
        const ultimo = ordenados[ordenados.length - 1];
        const fotoWebhook = await obtenerFotoPerfilEvo(grupo.jid, grupo.telefono, true);
        const conv = await asegurarClienteYConversacion({
          telefono: grupo.telefono,
          display: grupo.display,
          pushName: grupo.pushName,
          fotoUrl: fotoWebhook,
          esEntrante: grupo.esEntrante,
          resumen: resumenParaLista(ultimo),
          fechaIso: ultimo.creado_en,
          lidJid: grupo.lidJid,
        });
        if (!conv) {
          res.errores.push(`No se pudo garantizar la conversación para ${grupo.telefono}`);
          continue;
        }
        await sincronizarMensajesDeConv(conv, ordenados, res, { esWebhook: true });
      }
    }
  } catch (e: any) {
    res.errores.push(e?.message || "error inesperado en webhook Evolution");
  }

  res.tardo_ms = Date.now() - inicio;
  res.ok = res.errores.length === 0;
  return res;
}

// ---------------------------------------------------------------------------
// API pública 2: Reconciliación directa Evolution → Supabase (red de seguridad)
// ---------------------------------------------------------------------------

// Caché corta en memoria para chats ya limpios en sondeo rápido (10 min, se invalida si avanza timestamp)
const cacheChatsLimpiosEvo = new Map<string, { actMs: number; expira: number }>();

function extraerListaChatsEvo(json: any): any[] {
  if (Array.isArray(json)) return json;
  const cands = [json?.chats, json?.records, json?.data, json?.payload];
  for (const c of cands) if (Array.isArray(c)) return c;
  return [];
}

function extraerListaMensajesEvo(json: any): any[] {
  if (Array.isArray(json)) return json;
  const cands = [json?.messages?.records, json?.messages, json?.records, json?.data, json?.payload];
  for (const c of cands) if (Array.isArray(c)) return c;
  return [];
}

function timestampDeChatEvo(chat: any): number {
  const candidatos = [
    chat?.conversationTimestamp,
    chat?.lastMessage?.messageTimestamp,
    chat?.updatedAt,
  ];
  for (const c of candidatos) {
    if (!c) continue;
    const ms = Date.parse(fechaIsoDeTimestamp(c));
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

async function traerMensajesChatEvo(remoteJid: string, limit = 30): Promise<any[]> {
  const cfg = evolutionConfig();
  const r = await evoFetch(
    `/chat/findMessages/${encodeURIComponent(cfg.instance)}`,
    {
      method: "POST",
      body: JSON.stringify({
        where: { key: { remoteJid } },
        page: 1,
        offset: limit,
      }),
    },
    12_000
  );
  if (!r.ok) return [];
  return extraerListaMensajesEvo(r.json);
}

export async function sincronizarEvolutionDirecto(opciones: {
  rapido?: boolean;
  completa?: boolean;
  telefono?: string;
  jid?: string;
  presupuestoSeg?: number;
} = {}): Promise<ResultadoSyncEvo> {
  const inicio = Date.now();
  const presupuestoMs = Math.max(3, Math.min(25, Number(opciones.presupuestoSeg) || 7)) * 1000;
  const deadline = inicio + presupuestoMs;
  const res = nuevoResultadoEvo();
  const cfg = evolutionConfig();

  try {
    if (!cfg.key) {
      res.ok = false;
      res.errores.push("Falta EVOLUTION_API_KEY en el servidor.");
      res.tardo_ms = Date.now() - inicio;
      return res;
    }

    // 1) Estado en vivo de la instancia personal (evitamos consultarlo en el
    //    sondeo de chat abierto cada 2,5 s; en modo rápido basta cada 30 s)
    const esChatPuntual = Boolean(opciones.jid || opciones.telefono);
    if (!esChatPuntual && (!opciones.rapido || Date.now() - ultimaConsultaEstado > 30_000)) {
      const estadoInfo = await consultarEstadoEvolution();
      res.estado_conexion = estadoInfo.estado;
    } else if (ultimoEstadoCache) {
      res.estado_conexion = ultimoEstadoCache.estado;
    }

    // 2) Camino puntual para un chat abierto (por teléfono o JID)
    if (esChatPuntual) {
      const jidsSet = new Set<string>();
      const rawTel = opciones.telefono ? String(opciones.telefono).trim() : "";
      const telNorm = rawTel && !rawTel.includes("@") && pareceTelefonoReal(rawTel)
        ? normalizarTelefono(rawTel)
        : "";
      if (opciones.jid) {
        jidsSet.add(String(opciones.jid).trim());
      }
      if (rawTel) {
        if (rawTel.includes("@")) {
          jidsSet.add(rawTel);
        } else {
          const cacheado = telNorm ? cacheTelefonoAJid.get(telNorm) : null;
          if (cacheado && cacheado.expira > Date.now()) {
            jidsSet.add(cacheado.jid);
          }
          const d = soloDigitos(rawTel);
          if (d) {
            jidsSet.add(`${d}@s.whatsapp.net`);
          }
        }
      }
      const jids = Array.from(jidsSet);

      const procesarJidPuntual = async (jid: string) => {
        const cantMsgs = jid.toLowerCase().endsWith("@lid")
          ? (opciones.completa ? 100 : 60)
          : (opciones.completa ? 60 : 30);
        const items = await traerMensajesChatEvo(jid, cantMsgs);
        const mapeados: MensajeEvoMapeado[] = [];
        let pushName: string | null = null;
        let esEntrante = false;
        let telDesdeItem: string | null = null;
        for (const it of items) {
          if (!telDesdeItem) telDesdeItem = extraerTelefonoDeObjetoEvo(it);
          const m = mapMensajeEvolution(it);
          if (!m) continue;
          mapeados.push(m);
          const ts = Date.parse(m.creado_en) || 0;
          res.actividad_maxima_ms = Math.max(res.actividad_maxima_ms, ts);
          if (m.tipo === "recibido") {
            esEntrante = true;
            if (!pushName && it?.pushName) pushName = String(it.pushName);
          }
        }
        if (mapeados.length === 0) return;
        res.conversaciones_recorridas += 1;

        let telResueltoLid: string | null = null;
        if (!telDesdeItem && jid.toLowerCase().endsWith("@lid")) {
          telResueltoLid =
            (await resolverLidATelefono(jid, { omitirMensajes: true })) ||
            (await buscarTelefonoPorHuellaDeMensajes(mapeados));
        }

        const telDirectoOpt =
          telNorm
            ? { telefono: telNorm, display: telNorm, jid }
            : null;
        const telInfo =
          (telDesdeItem
            ? { telefono: telDesdeItem, display: telDesdeItem, jid }
            : null) ||
          (telResueltoLid
            ? { telefono: telResueltoLid, display: telResueltoLid, jid }
            : null) ||
          telDirectoOpt ||
          (rawTel && rawTel.includes("@")
            ? {
                telefono: rawTel,
                display: limpiarNombrePush(pushName) || `WhatsApp ${soloDigitos(rawTel).slice(-6)}`,
                jid,
              }
            : null) ||
          (await resolverTelefonoDeItem({ key: { remoteJid: jid }, pushName }));
        if (!telInfo) return;

        recordarJidDeTelefono(telInfo.telefono, jid);
        if (telResueltoLid && jid.toLowerCase().endsWith("@lid")) {
          cacheLidTelefono.set(jid, { telefono: telResueltoLid, expira: Date.now() + 15 * 60_000 });
        }
        mapeados.sort((a, b) => Date.parse(a.creado_en) - Date.parse(b.creado_en));
        const ultimo = mapeados[mapeados.length - 1];
        const fotoPuntual = await obtenerFotoPerfilEvo(jid, telInfo.telefono);
        const conv = await asegurarClienteYConversacion({
          telefono: telInfo.telefono,
          display: telInfo.display,
          pushName,
          fotoUrl: fotoPuntual,
          esEntrante,
          resumen: resumenParaLista(ultimo),
          fechaIso: ultimo.creado_en,
          lidJid: jid.toLowerCase().endsWith("@lid") ? jid : null,
        });
        if (conv) {
          await sincronizarMensajesDeConv(conv, mapeados, res);
        }
      };

      for (const jid of jids) {
        await procesarJidPuntual(jid);
      }

      // Si el chat real en Supabase tiene teléfono (+57...) pero sus mensajes recientes
      // en Evolution viven bajo un JID @lid aún no cacheado, buscarlo también por foto
      // aunque el JID @s.whatsapp.net tenga mensajes antiguos.
      if (telNorm && !jids.some((j) => j.toLowerCase().endsWith("@lid"))) {
        const lidDescubierto = await buscarLidPorTelefonoEnEvo(telNorm);
        if (lidDescubierto && !jidsSet.has(lidDescubierto)) {
          await procesarJidPuntual(lidDescubierto);
        }
      }

      res.tardo_ms = Date.now() - inicio;
      res.ok = res.errores.length === 0;
      return res;
    }

    // 3) Listado general de chats en Evolution (POST en v2, GET respaldo en v1)
    let rChats = await evoFetch(
      `/chat/findChats/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({}) },
      12_000
    );
    if (!rChats.ok && (rChats.status === 404 || rChats.status === 405)) {
      rChats = await evoFetch(`/chat/findChats/${encodeURIComponent(cfg.instance)}`, {}, 12_000);
    }
    if (!rChats.ok) {
      res.ok = false;
      res.errores.push(`Evolution findChats (${rChats.status}): ${rChats.texto.slice(0, 140)}`);
      res.tardo_ms = Date.now() - inicio;
      return res;
    }

    const chatsRaw = extraerListaChatsEvo(rChats.json)
      .filter((c) => {
        const jid = String(c?.remoteJid || c?.id || "");
        return jid && !esJidIgnorable(jid);
      })
      .sort((a, b) => timestampDeChatEvo(b) - timestampDeChatEvo(a));

    const mapaFotos =
      opciones.completa || chatsRaw.some((c) => String(c?.remoteJid || c?.id || "").toLowerCase().endsWith("@lid"))
        ? await cargarMapaFotosEvo(chatsRaw)
        : null;

    const topeChats = opciones.rapido ? 60 : 120;
    const chats = chatsRaw.slice(0, topeChats);
    res.conversaciones_recorridas = chats.length;

    // Cargar mapa rápido de conversaciones en Supabase (cacheado 45 s en modo rápido
    // para evitar bajar 1.000 filas + join clientes en cada sondeo y disparar el Egress).
    const usarCacheEvo = Boolean(opciones.rapido && !opciones.completa);
    let mapaPorTelefono: Map<string, ConvSb & { clientes?: { id?: string; foto_url?: string | null } | null }>;
    if (usarCacheEvo && cacheMapaEvo && cacheMapaEvo.expira > Date.now()) {
      mapaPorTelefono = cacheMapaEvo.mapa;
    } else {
      const limiteMapa = opciones.rapido ? 250 : 1000;
      const rSb = await sbFetch(
        `/conversaciones?select=id,cliente_id,numero_whatsapp,fuente,ultimo_mensaje,ultimo_mensaje_en,ultimo_entrante_en,no_leidos,ultimo_leido_en,clientes(id,foto_url)&order=ultimo_mensaje_en.desc.nullslast&limit=${limiteMapa}`
      );
      mapaPorTelefono = new Map<string, ConvSb & { clientes?: { id?: string; foto_url?: string | null } | null }>();
      for (const row of Array.isArray(rSb.json) ? rSb.json : []) {
        const rawNum = String(row?.numero_whatsapp || "").trim();
        if (!rawNum) continue;
        const claves = rawNum.includes("@")
          ? [rawNum]
          : [normalizarTelefono(rawNum)].filter(Boolean);
        for (const k of claves) {
          const previo = mapaPorTelefono.get(k);
          if (!previo || row.fuente === "evolution") {
            mapaPorTelefono.set(k, row as ConvSb);
          }
        }
      }
      if (usarCacheEvo) {
        cacheMapaEvo = { expira: Date.now() + 45_000, mapa: mapaPorTelefono };
      }
    }

    const aProcesar: Array<{
      chat: any;
      jid: string;
      tel: string;
      display: string;
      fotoChat: string | null;
      actMs: number;
      conv: ConvSb | null;
    }> = [];
    const ahora = Date.now();
    let lidConsultas = 0;
    let fotosActualizadas = 0;
    let fotosFetchProfile = 0;
    for (const c of chats) {
      const jid = String(c?.remoteJid || c?.id || "").trim();
      let telReal: string | null = null;
      const digDirecto =
        extraerDigitosDeJid(jid) ||
        extraerDigitosDeJid(c?.remoteJidAlt) ||
        extraerDigitosDeJid(c?.lastMessage?.key?.remoteJidAlt) ||
        extraerDigitosDeJid(c?.lastMessage?.senderPn);
      if (digDirecto) {
        telReal = normalizarTelefono(digDirecto);
      } else if (jid.toLowerCase().endsWith("@lid")) {
        const hit = cacheLidTelefono.get(jid);
        if (hit && hit.expira > ahora) {
          telReal = hit.telefono;
        } else if (lidConsultas < 40 && Date.now() < deadline) {
          lidConsultas += 1;
          telReal = await resolverLidATelefono(jid, {
            omitirMensajes: true,
            photoUrlHint: c?.profilePicUrl || null,
          });
        }
      }

      const esLid = jid.toLowerCase().endsWith("@lid");
      if (!telReal && !esLid) continue;

      const tel = telReal || jid;
      const pushChat = limpiarNombrePush(c?.name || c?.pushName || c?.lastMessage?.pushName);
      const display = telReal || pushChat || `WhatsApp ${soloDigitos(jid).slice(-6) || jid}`;
      recordarJidDeTelefono(tel, jid);

      const actMs = timestampDeChatEvo(c);
      res.actividad_maxima_ms = Math.max(res.actividad_maxima_ms, actMs);

      const conv = mapaPorTelefono.get(tel) || null;
      let fotoChat: string | null = esUrlFotoValida(c?.profilePicUrl)
        ? String(c.profilePicUrl).trim()
        : (mapaFotos?.urlPorJid.get(jid) || mapaFotos?.urlPorTel.get(tel) || null);

      if (
        !fotoChat &&
        opciones.completa &&
        conv?.cliente_id &&
        !conv?.clientes?.foto_url &&
        fotosFetchProfile < 8 &&
        Date.now() < deadline
      ) {
        fotosFetchProfile += 1;
        fotoChat = await obtenerFotoPerfilEvo(jid, telReal || null);
      }

      // Actualizar foto de perfil del WhatsApp Personal aunque el chat no tenga mensajes nuevos
      if (
        conv?.cliente_id &&
        fotoChat &&
        fotosActualizadas < 25 &&
        Date.now() < deadline &&
        debeActualizarFotoCliente(conv?.clientes?.foto_url, fotoChat)
      ) {
        fotosActualizadas += 1;
        const rFoto = await sbFetch(`/clientes?id=eq.${conv.cliente_id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(
            await depurar("clientes", {
              foto_url: fotoChat,
              actualizado_en: new Date().toISOString(),
            })
          ),
        });
        if (rFoto.ok && conv.clientes) {
          conv.clientes.foto_url = fotoChat;
        }
      }

      const sbMs = conv?.ultimo_mensaje_en ? Date.parse(conv.ultimo_mensaje_en) || 0 : 0;
      const tieneLidSinFusionar = Boolean(telReal && esLid && mapaPorTelefono.has(jid));

      if (!opciones.completa && !tieneLidSinFusionar) {
        const limpio = cacheChatsLimpiosEvo.get(jid);
        if (limpio && limpio.expira > ahora && actMs > 0 && actMs <= limpio.actMs) continue;
        // Tolerancia amplia (90 s) por posible desfase de reloj entre Contabo
        // y Vercel: si un cliente responde segundos después de enviar desde el
        // CRM, la caché de limpios absorbe los chats realmente quietos.
        if (conv && actMs > 0 && sbMs > 0 && actMs <= sbMs - 90_000) continue;
      }

      aProcesar.push({ chat: c, jid, tel, display, fotoChat, actMs, conv });
    }

    const maxPorPasada = opciones.rapido ? 6 : 20;
    for (let i = 0; i < aProcesar.length; i += 1) {
      if (i >= maxPorPasada || Date.now() >= deadline) {
        res.pendientes = aProcesar.length - i;
        break;
      }
      const { chat, jid, tel, display, fotoChat, actMs } = aProcesar[i];
      const items = await traerMensajesChatEvo(jid, opciones.completa ? 40 : 20);
      const mapeados: MensajeEvoMapeado[] = [];
      const pushNameChat = limpiarNombrePush(
        chat?.name
          ? String(chat.name)
          : chat?.pushName && chat?.lastMessage?.key?.fromMe !== true
            ? String(chat.pushName)
            : null
      );
      let pushName: string | null = pushNameChat;
      let esEntrante = false;
      let telEnMensajes: string | null = null;
      for (const it of items) {
        if (!telEnMensajes && tel.endsWith("@lid")) {
          telEnMensajes = extraerTelefonoDeObjetoEvo(it);
        }
        const m = mapMensajeEvolution(it);
        if (!m) continue;
        mapeados.push(m);
        if (m.tipo === "recibido") {
          esEntrante = true;
          if (!pushName && it?.pushName) pushName = limpiarNombrePush(it.pushName);
        }
      }
      if (mapeados.length === 0) {
        cacheChatsLimpiosEvo.set(jid, { actMs, expira: Date.now() + 10 * 60_000 });
        continue;
      }

      if (!telEnMensajes && tel.endsWith("@lid")) {
        telEnMensajes = await buscarTelefonoPorHuellaDeMensajes(mapeados);
      }

      const telFinal = telEnMensajes || tel;
      const displayFinal = telEnMensajes || display;
      if (telEnMensajes) {
        cacheLidTelefono.set(jid, { telefono: telEnMensajes, expira: Date.now() + 15 * 60_000 });
        recordarJidDeTelefono(telEnMensajes, jid);
      }

      mapeados.sort((a, b) => Date.parse(a.creado_en) - Date.parse(b.creado_en));
      const ultimo = mapeados[mapeados.length - 1];
      const fotoFinal = fotoChat || (await obtenerFotoPerfilEvo(jid, telFinal));
      const conv = await asegurarClienteYConversacion({
        telefono: telFinal,
        display: displayFinal,
        pushName,
        pushNameConfiable: Boolean(pushNameChat),
        fotoUrl: fotoFinal,
        esEntrante,
        resumen: resumenParaLista(ultimo),
        fechaIso: ultimo.creado_en,
        lidJid: jid.toLowerCase().endsWith("@lid") ? jid : null,
      });
      if (!conv) continue;

      const antes = res.mensajes_nuevos + res.mensajes_actualizados;
      await sincronizarMensajesDeConv(conv, mapeados, res);
      if (res.mensajes_nuevos + res.mensajes_actualizados === antes) {
        cacheChatsLimpiosEvo.set(jid, { actMs, expira: Date.now() + 10 * 60_000 });
      }
    }
  } catch (e: any) {
    res.ok = false;
    res.errores.push(e?.message || "error inesperado en sincronizarEvolutionDirecto");
  }

  res.tardo_ms = Date.now() - inicio;
  res.ok = res.ok && res.errores.length === 0;
  return res;
}

// ---------------------------------------------------------------------------
// API pública 3: Diagnóstico rápido de Evolution (webhook + chats + mensajes)
// ---------------------------------------------------------------------------

export async function diagnosticoEvolution() {
  const cfg = evolutionConfig();
  if (!cfg.key) {
    return {
      ok: false,
      error: "Falta EVOLUTION_API_KEY en el servidor.",
      instance: cfg.instance,
      url: cfg.url,
    };
  }

  const [rRoot, estado, rWebhook, rChats, rMsgs] = await Promise.all([
    evoFetch(`/`, {}, 5000),
    consultarEstadoEvolution(),
    evoFetch(`/webhook/find/${encodeURIComponent(cfg.instance)}`, {}, 8000),
    evoFetch(
      `/chat/findChats/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({}) },
      10_000
    ),
    evoFetch(
      `/chat/findMessages/${encodeURIComponent(cfg.instance)}`,
      { method: "POST", body: JSON.stringify({ page: 1, offset: 15 }) },
      10_000
    ),
  ]);

  const chatsOrdenados = extraerListaChatsEvo(rChats.json)
    .filter((c) => {
      const jid = String(c?.remoteJid || c?.id || "");
      return jid && !esJidIgnorable(jid);
    })
    .sort((a, b) => timestampDeChatEvo(b) - timestampDeChatEvo(a));

  const chatsTop10 = chatsOrdenados
    .slice(0, 10)
    .map((c) => {
      const actMs = timestampDeChatEvo(c);
      const last = c?.lastMessage || null;
      const mapped = last ? mapMensajeEvolution(last) : null;
      return {
        remoteJid: c?.remoteJid || c?.id || null,
        remoteJidAlt: c?.remoteJidAlt || last?.key?.remoteJidAlt || null,
        pushName: c?.pushName || c?.name || null,
        unreadCount: c?.unreadCount ?? null,
        actIso: actMs > 0 ? new Date(actMs).toISOString() : null,
        lastKeyId: last?.key?.id || null,
        lastFromMe: last?.key?.fromMe ?? null,
        lastPreview: mapped?.contenido?.slice(0, 80) || null,
      };
    });

  const mensajesTop15 = extraerListaMensajesEvo(rMsgs.json)
    .slice(0, 15)
    .map((m) => {
      const mapped = mapMensajeEvolution(m);
      return {
        keyId: m?.key?.id || null,
        remoteJid: m?.key?.remoteJid || null,
        remoteJidAlt: m?.key?.remoteJidAlt || null,
        fromMe: m?.key?.fromMe ?? null,
        pushName: m?.pushName || null,
        creado_en: mapped?.creado_en || fechaIsoDeTimestamp(m?.messageTimestamp),
        tipo_contenido: mapped?.tipo_contenido || null,
        preview: mapped?.contenido?.slice(0, 80) || null,
      };
    });

  const primerChatLid = chatsOrdenados.find((c) => String(c?.remoteJid || c?.id || "").endsWith("@lid")) || null;
  const primerLid = primerChatLid ? String(primerChatLid.remoteJid || primerChatLid.id) : null;
  let lidProbe: any = null;
  if (primerLid) {
    const [rContRemote, rProf, rWaNum, rLidMsgs] = await Promise.all([
      evoFetch(
        `/chat/findContacts/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ where: { remoteJid: primerLid } }) },
        5000
      ),
      evoFetch(
        `/chat/fetchProfile/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ number: primerLid }) },
        5000
      ),
      evoFetch(
        `/chat/whatsappNumbers/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ numbers: [primerLid] }) },
        5000
      ),
      evoFetch(
        `/chat/findMessages/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ where: { key: { remoteJid: primerLid } }, page: 1, offset: 5 }) },
        5000
      ),
    ]);

    const lidMsgsLista = extraerListaMensajesEvo(rLidMsgs.json);
    const pushPrimerLid =
      (Array.isArray(rContRemote.json) && rContRemote.json[0]?.pushName) ||
      rProf.json?.name ||
      lidMsgsLista[0]?.pushName ||
      primerChatLid?.pushName ||
      null;

    let contPushName: any = null;
    if (pushPrimerLid) {
      const rPush = await evoFetch(
        `/chat/findContacts/${encodeURIComponent(cfg.instance)}`,
        { method: "POST", body: JSON.stringify({ where: { pushName: String(pushPrimerLid) } }) },
        5000
      );
      contPushName = rPush.ok ? rPush.json : { status: rPush.status };
    }

    const cw = chatwootConfig();
    let chatwootProbe: any = { configurado: Boolean(cw.url && cw.token), token_de_entorno: cw.tokenDeEntorno };
    if (cw.url && cw.token) {
      try {
        const q = encodeURIComponent(pushPrimerLid ? String(pushPrimerLid) : soloDigitos(primerLid));
        const rCw = await fetch(`${cw.url}/api/v1/accounts/${cw.accountId}/contacts/search?q=${q}`, {
          headers: chatwootAuthHeaders(cw.token),
        });
        const jCw = await rCw.json().catch(() => null);
        chatwootProbe = {
          configurado: true,
          token_de_entorno: cw.tokenDeEntorno,
          status: rCw.status,
          muestra: (Array.isArray(jCw?.payload) ? jCw.payload : []).slice(0, 5).map((c: any) => ({
            id: c?.id,
            name: c?.name,
            identifier: c?.identifier,
            has_phone: Boolean(c?.phone_number),
            phone_tail: c?.phone_number ? String(c.phone_number).slice(-4) : null,
          })),
        };
      } catch (e: any) {
        chatwootProbe.error = e?.message || "error";
      }
    }

    const photoId = whatsappPhotoKey(
      (Array.isArray(rContRemote.json) && rContRemote.json[0]?.profilePicUrl) || rProf.json?.picture
    );
    const [fotoSb, fotoEvo, resueltoAhora] = await Promise.all([
      photoId ? buscarTelefonoPorFotoEnSupabase(photoId) : Promise.resolve(null),
      photoId ? buscarTelefonoPorFotoEnEvo(photoId) : Promise.resolve(null),
      resolverLidATelefono(primerLid),
    ]);

    lidProbe = {
      lid: primerLid,
      resuelto_ahora: resueltoAhora,
      foto_supabase: fotoSb,
      foto_evo: fotoEvo,
      photo_key: photoId,
      chat_raw_keys: primerChatLid ? Object.keys(primerChatLid) : [],
      chat_last_message_keys: primerChatLid?.lastMessage ? Object.keys(primerChatLid.lastMessage) : [],
      findContacts_remoteJid: rContRemote.ok ? rContRemote.json : { status: rContRemote.status },
      findContacts_pushName: contPushName,
      fetchProfile: rProf.ok ? rProf.json : { status: rProf.status },
      whatsappNumbers: rWaNum.ok ? rWaNum.json : { status: rWaNum.status },
      findMessages_raw_keys: lidMsgsLista[0] ? Object.keys(lidMsgsLista[0]) : [],
      findMessages_sample_keys: lidMsgsLista
        .slice(0, 3)
        .map((m) => ({
          key: m?.key || null,
          senderPn: m?.senderPn || null,
          participantPn: m?.participantPn || null,
          pushName: m?.pushName || null,
        })),
      chatwoot_probe: chatwootProbe,
    };
  }

  let webhookSanitizado = rWebhook.ok
    ? { ...rWebhook.json }
    : { status: rWebhook.status, error: rWebhook.texto.slice(0, 200) };
  if (typeof webhookSanitizado?.url === "string") {
    webhookSanitizado.url = webhookSanitizado.url.replace(/([?&]key=)[^&]+/i, "$1***");
  }

  let ultimoWebhook: any = null;
  try {
    const rUlt = await sbFetch(
      `/config_general?clave=eq.evolution_ultimo_webhook&select=valor,actualizado_en&limit=1`
    );
    const filaUlt = rUlt.ok && Array.isArray(rUlt.json) ? rUlt.json[0] : null;
    if (filaUlt?.valor) {
      try {
        ultimoWebhook = JSON.parse(String(filaUlt.valor));
      } catch {
        ultimoWebhook = { raw: String(filaUlt.valor) };
      }
    }
  } catch {
    ultimoWebhook = null;
  }

  const mapaDiag = await cargarMapaFotosEvo(chatsOrdenados);
  const lidsEnChats = await Promise.all(
    chatsOrdenados
      .filter((c) => String(c?.remoteJid || c?.id || "").toLowerCase().endsWith("@lid"))
      .slice(0, 15)
      .map(async (c) => {
        const jid = String(c?.remoteJid || c?.id || "");
        const pk = whatsappPhotoKey(c?.profilePicUrl || c?.picture);
        const fotoEvoTel = pk && mapaDiag ? (mapaDiag.porFoto.get(pk)?.[0] || null) : null;
        const resuelto = await resolverLidATelefono(jid, {
          omitirMensajes: true,
          photoUrlHint: c?.profilePicUrl || null,
        });
        const actMs = timestampDeChatEvo(c);
        return {
          remoteJid: jid,
          pushName: c?.name || c?.pushName || c?.lastMessage?.pushName || null,
          photo_key: pk,
          foto_evo: fotoEvoTel,
          resuelto_ahora: resuelto,
          actIso: actMs > 0 ? new Date(actMs).toISOString() : null,
        };
      })
  );

  return {
    ok: true,
    instance: cfg.instance,
    url: cfg.url,
    evo_version: rRoot.ok ? rRoot.json?.version || rRoot.json : null,
    webhook_secret_configurado: Boolean((process.env.EVOLUTION_WEBHOOK_SECRET || "").trim()),
    ultimo_webhook_recibido: ultimoWebhook,
    estado,
    webhook: webhookSanitizado,
    chats_total: extraerListaChatsEvo(rChats.json).length,
    chats_top10: chatsTop10,
    mensajes_status: rMsgs.status,
    mensajes_recientes_top15: mensajesTop15,
    lids_en_chats: lidsEnChats,
    lid_probe: lidProbe,
  };
}

