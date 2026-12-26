export const SEGUIMIENTO_MAX_DIAS_SIN_RESPUESTA = 6;
export const SEGUIMIENTO_MS_SIN_RESPUESTA = SEGUIMIENTO_MAX_DIAS_SIN_RESPUESTA * 24 * 60 * 60 * 1000;
export const SEGUIMIENTO_HORA_INICIO = 8;
export const SEGUIMIENTO_MINUTO_MAX = 30;
export const CARPETA_SEGUIMIENTO_AUDIOS = "seguimiento-audios";

export type GeneroCliente = "hombre" | "mujer";

const BOGOTA_OFFSET_MS = -5 * 60 * 60 * 1000; // America/Bogota es UTC-5 todo el año

export interface AudioSeguimiento {
  id?: string;
  genero: GeneroCliente;
  slot: number;
  titulo: string;
  url: string;
  mime: string;
  hash_bytes?: string | null;
  activo: boolean;
}

export interface RelojBogota {
  fecha: string; // YYYY-MM-DD
  hora: number; // 0..23
  minuto: number; // 0..59
  totalMinutos: number;
  hm: string; // HH:MM
}

export function normalizarGeneroCliente(raw: unknown): GeneroCliente | null {
  if (typeof raw !== "string") return null;
  const g = raw.trim().toLowerCase();
  if (g === "hombre" || g === "mujer") return g;
  return null;
}

/** Convierte un Date (o epoch ms) a fecha/hora calendario en America/Bogota (UTC-5). */
export function obtenerRelojBogota(fechaInput: Date | number = new Date()): RelojBogota {
  const ms = typeof fechaInput === "number" ? fechaInput : fechaInput.getTime();
  const shifted = new Date(ms + BOGOTA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hora = shifted.getUTCHours();
  const minuto = shifted.getUTCMinutes();
  return {
    fecha: `${year}-${month}-${day}`,
    hora,
    minuto,
    totalMinutos: hora * 60 + minuto,
    hm: `${String(hora).padStart(2, "0")}:${String(minuto).padStart(2, "0")}`,
  };
}

/** Elige un minuto aleatorio entre 0 y 30 (08:00–08:30), evitando repetir el anterior. */
export function elegirMinutoAleatorio8a830(
  minutoAnterior?: number | null,
  rng: () => number = Math.random
): number {
  const candidatos: number[] = [];
  for (let m = 0; m <= SEGUIMIENTO_MINUTO_MAX; m++) {
    if (minutoAnterior !== null && minutoAnterior !== undefined && m === minutoAnterior) continue;
    candidatos.push(m);
  }
  const idx = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * candidatos.length);
  return candidatos[idx] ?? 0;
}

export function formatearHoraObjetivo(minuto: number): string {
  const m = Math.max(0, Math.min(SEGUIMIENTO_MINUTO_MAX, Math.floor(minuto)));
  return `${String(SEGUIMIENTO_HORA_INICIO).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parsearConfigHoraHoy(raw: string | null | undefined): {
  fecha: string | null;
  minuto: number | null;
} {
  if (!raw) return { fecha: null, minuto: null };
  const partes = String(raw).trim().split("|");
  if (partes.length !== 2) return { fecha: null, minuto: null };
  const [fecha, hm] = partes;
  const match = /^08:(\d{2})$/.exec(hm.trim());
  if (!match) return { fecha: null, minuto: null };
  const min = Number(match[1]);
  if (!Number.isFinite(min) || min < 0 || min > SEGUIMIENTO_MINUTO_MAX) {
    return { fecha: null, minuto: null };
  }
  return { fecha: fecha.trim(), minuto: min };
}

export function parseMs(val: string | number | Date | null | undefined): number {
  if (!val) return 0;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? 0 : val.getTime();
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  const t = Date.parse(String(val));
  return Number.isFinite(t) ? t : 0;
}

/**
 * Determina si un cliente en seguimiento superó los 6 días sin respuesta.
 * Toma el más reciente entre `seguimientoDesde` (cuando entró al seguimiento)
 * y `ultimoEntranteCliente` (su último mensaje recibido).
 */
export function debeEliminarDeSeguimiento(opts: {
  seguimientoDesde?: string | number | Date | null;
  ultimoEntranteCliente?: string | number | Date | null;
  creadoEn?: string | number | Date | null;
  ahora?: Date | number;
}): boolean {
  const ahoraMs = parseMs(opts.ahora ?? Date.now());
  const desdeMs = parseMs(opts.seguimientoDesde);
  const entranteMs = parseMs(opts.ultimoEntranteCliente);
  const refMs = Math.max(desdeMs, entranteMs) || parseMs(opts.creadoEn);
  if (!refMs || !ahoraMs) return false;
  return ahoraMs - refMs > SEGUIMIENTO_MS_SIN_RESPUESTA;
}

/** Selecciona aleatoriamente 1 audio activo de la lista (hasta 5). */
export function elegirAudioAleatorio<T extends { url?: string; activo?: boolean }>(
  audios: T[],
  rng: () => number = Math.random
): T | null {
  const disponibles = (audios || []).filter((a) => a && a.url && a.activo !== false);
  if (disponibles.length === 0) return null;
  const idx = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * disponibles.length);
  return disponibles[idx] ?? disponibles[0];
}

/**
 * Selecciona aleatoriamente 1 de los 5 audios correspondientes al género del cliente
 * ('hombre' o 'mujer'). Si el cliente no tiene género marcado o no hay audios
 * activos para ese género, devuelve `null` (nunca mezcla audios de otro género).
 */
export function elegirAudioAleatorioPorGenero<
  T extends { url?: string; activo?: boolean; genero?: string | null }
>(audios: T[], generoCliente: unknown, rng: () => number = Math.random): T | null {
  const genero = normalizarGeneroCliente(generoCliente);
  if (!genero) return null;
  const delGenero = (audios || []).filter(
    (a) => a && a.url && a.activo !== false && normalizarGeneroCliente(a.genero) === genero
  );
  return elegirAudioAleatorio(delGenero, rng);
}

/**
 * Devuelve el timestamp UTC del último corte diario de las 08:00 AM en America/Bogota.
 * Si todavía no son las 08:00 AM Bogotá, devuelve las 08:00 AM de ayer.
 */
export function obtenerCorteSeguimientoBogotaMs(ahora: Date | number = new Date()): number {
  const ms = typeof ahora === "number" ? ahora : ahora.getTime();
  const shifted = new Date(ms + BOGOTA_OFFSET_MS);
  const corteShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    SEGUIMIENTO_HORA_INICIO,
    0,
    0,
    0
  );
  if (ms + BOGOTA_OFFSET_MS < corteShifted) {
    return corteShifted - 24 * 60 * 60 * 1000 - BOGOTA_OFFSET_MS;
  }
  return corteShifted - BOGOTA_OFFSET_MS;
}

/**
 * Indica si el cliente está actualmente pendiente dentro de la carpeta "En seguimiento"
 * (es decir, tiene `en_seguimiento = true` y aún no ha sido revisado/saludado hoy
 * después del corte de las 08:00 AM Bogotá).
 */
export function estaPendienteSeguimientoHoyBogota(
  cliente: {
    en_seguimiento?: boolean | null;
    es_spam?: boolean | null;
    seguimiento_revisado_en?: string | number | Date | null;
  } | null | undefined,
  ahora: Date | number = new Date()
): boolean {
  if (!cliente || !cliente.en_seguimiento || cliente.es_spam) return false;
  const revisadoMs = parseMs(cliente.seguimiento_revisado_en);
  if (!revisadoMs) return true;
  return revisadoMs < obtenerCorteSeguimientoBogotaMs(ahora);
}
