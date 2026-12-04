/**
 * Lógica pura de Cartera por Cobrar y paginación completa de clientes/pagos.
 *
 * Garantías que protege este módulo:
 *   1. Todo cliente (no spam) con al menos un cobro pendiente aparece en Cartera,
 *      sin importar cuántos clientes o pagos existan en Supabase (> 1.000 filas).
 *   2. Ningún cobro pendiente se pierde aunque la ficha del cliente todavía no
 *      esté en `todosClientes` (se resuelve también desde `conversaciones`,
 *      `clienteActual` o como respaldo mínimo mientras carga).
 *   3. Normaliza `estado` y `fecha_vencimiento` para no descartar pagos por
 *      mayúsculas, espacios, estado vacío o fechas con timestamp / vacías.
 *
 * Sin dependencias de React ni Supabase para poder probarlo con `npm run test:cartera`.
 */

export type GrupoCartera = "personal" | "templo";
export type FiltroGrupoCartera = "todas" | GrupoCartera;
export type EstadoPagoNormalizado = "pendiente" | "pagado" | "cancelado";

export const FILAS_POR_PAGINA_SUPABASE = 1000;
export const MAX_PAGINAS_SUPABASE = 50;

/** Normaliza el estado de un pago: vacío/nulo/mayúsculas cuentan como pendiente. */
export function estadoPagoNormalizado(pago: any): EstadoPagoNormalizado {
  const raw = String(pago?.estado ?? "").trim().toLowerCase();
  if (raw === "pagado") return "pagado";
  if (raw === "cancelado") return "cancelado";
  return "pendiente";
}

export function esPagoPendiente(pago: any): boolean {
  return estadoPagoNormalizado(pago) === "pendiente";
}

export function esPagoPagado(pago: any): boolean {
  return estadoPagoNormalizado(pago) === "pagado";
}

export function esPagoCancelado(pago: any): boolean {
  return estadoPagoNormalizado(pago) === "cancelado";
}

/** Fecha local actual en formato YYYY-MM-DD (evita el salto de día por UTC). */
export function fechaHoyLocalISO(ahora: Date = new Date()): string {
  const y = ahora.getFullYear();
  const m = String(ahora.getMonth() + 1).padStart(2, "0");
  const d = String(ahora.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Extrae YYYY-MM-DD válido desde una fecha simple o un timestamp ISO. */
export function normalizarFechaISO(fecha: unknown): string | null {
  if (!fecha) return null;
  const s = String(fecha).trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m) return null;
  const iso = m[1];
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return iso;
}

/** Timestamp local de vencimiento para ordenar (Infinity si falta o es inválida). */
export function fechaVencimientoMs(fecha: unknown): number {
  const iso = normalizarFechaISO(fecha);
  if (!iso) return Number.POSITIVE_INFINITY;
  const ms = new Date(`${iso}T00:00:00`).getTime();
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/** Días enteros hasta la fecha de vencimiento (negativo = vencido, null = sin fecha). */
export function diasHastaFecha(fecha: unknown, ahoraMs: number = Date.now()): number | null {
  const iso = normalizarFechaISO(fecha);
  if (!iso) return null;
  const hoy = new Date(ahoraMs);
  hoy.setHours(0, 0, 0, 0);
  const objetivo = new Date(`${iso}T00:00:00`);
  objetivo.setHours(0, 0, 0, 0);
  return Math.round((objetivo.getTime() - hoy.getTime()) / 86400000);
}

/** Formatea una fecha de pago sin producir "Invalid Date". */
export function formatearFechaPago(fecha: unknown, conAnio = false): string {
  const iso = normalizarFechaISO(fecha);
  if (!iso) return "Sin fecha";
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString(
    "es-CO",
    conAnio
      ? { day: "2-digit", month: "short", year: "numeric" }
      : { day: "2-digit", month: "short" },
  );
}

/**
 * Detecta si un error de Supabase al insertar en `pagos` se debe a que faltan
 * las columnas opcionales de divisas (para usar el fallback compatible).
 */
export function esErrorColumnaOpcionalPagos(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "42703" || code === "PGRST204") return true;
  const msg = String(error.message || "").toLowerCase();
  return (
    msg.includes("moneda") ||
    msg.includes("monto_original") ||
    msg.includes("monto_convertido_cop") ||
    msg.includes("comision_porcentaje") ||
    msg.includes("tasa_cambio") ||
    msg.includes("schema cache")
  );
}

/** Fusiona pagos nuevos en la lista actual sin duplicar por `id`. */
export function fusionarPagos<T extends { id?: any }>(actuales: T[], nuevos: T[]): T[] {
  if (!nuevos || nuevos.length === 0) return actuales;
  const porId = new Map<string, T>();
  const sinId: T[] = [];
  for (const p of actuales) {
    if (p?.id != null) porId.set(String(p.id), p);
    else sinId.push(p);
  }
  for (const p of nuevos) {
    if (p?.id != null) porId.set(String(p.id), p);
    else sinId.push(p);
  }
  return [...porId.values(), ...sinId];
}

/** Asegura que `cliente` esté presente y actualizado en la lista `clientes`. */
export function asegurarClienteEnLista<T extends { id?: any }>(
  clientes: T[],
  cliente: T | null | undefined,
): T[] {
  if (!cliente || cliente.id == null) return clientes;
  const id = String(cliente.id);
  let encontrado = false;
  const next = clientes.map((c) => {
    if (String(c?.id) === id) {
      encontrado = true;
      return { ...c, ...cliente };
    }
    return c;
  });
  return encontrado ? next : [...next, cliente];
}

/**
 * Mapa unificado de clientes por ID combinando `conversaciones`, `todosClientes`
 * y `clienteActual`. Evita que un cliente con pagos quede invisible si alguna
 * lista aún no lo incluye.
 */
export function construirMapaClientes(params: {
  todosClientes: any[];
  conversaciones?: any[];
  clienteActual?: any;
}): Map<string, any> {
  const mapa = new Map<string, any>();
  const incorporar = (cli: any) => {
    if (!cli || cli.id == null) return;
    const id = String(cli.id);
    const prev = mapa.get(id);
    mapa.set(id, prev ? { ...prev, ...cli } : cli);
  };
  for (const conv of params.conversaciones || []) {
    if (conv?.clientes) incorporar(conv.clientes);
  }
  for (const cli of params.todosClientes || []) {
    incorporar(cli);
  }
  if (params.clienteActual) {
    incorporar(params.clienteActual);
  }
  return mapa;
}

/** Devuelve los `cliente_id` presentes en `pagos` que aún no existen en `todosClientes`. */
export function idsClientesFaltantesEnLista(pagos: any[], todosClientes: any[]): string[] {
  const conocidos = new Set<string>();
  for (const c of todosClientes || []) {
    if (c?.id != null) conocidos.add(String(c.id));
  }
  const faltantes = new Set<string>();
  for (const p of pagos || []) {
    if (p?.cliente_id == null) continue;
    const id = String(p.cliente_id);
    if (id && !conocidos.has(id)) faltantes.add(id);
  }
  return Array.from(faltantes);
}

/**
 * Carga todas las filas de una tabla de Supabase paginando con `.range(desde, hasta)`
 * para superar el tope por defecto de 1.000 filas por consulta.
 */
export async function obtenerTodasLasFilasPaginadas<T extends { id?: any }>(
  cargarPagina: (desde: number, hasta: number) => Promise<{ data: T[] | null; error?: any }>,
  tamanoPagina: number = FILAS_POR_PAGINA_SUPABASE,
  maxPaginas: number = MAX_PAGINAS_SUPABASE,
): Promise<{ data: T[]; error: any | null }> {
  const acumulado: T[] = [];
  const vistos = new Set<string>();

  for (let pagina = 0; pagina < maxPaginas; pagina++) {
    const desde = pagina * tamanoPagina;
    const hasta = desde + tamanoPagina - 1;
    const { data, error } = await cargarPagina(desde, hasta);
    if (error) {
      return { data: acumulado, error };
    }
    if (!data || data.length === 0) break;

    for (const fila of data) {
      if (fila && fila.id != null) {
        const clave = String(fila.id);
        if (vistos.has(clave)) continue;
        vistos.add(clave);
      }
      acumulado.push(fila);
    }

    if (data.length < tamanoPagina) break;
  }

  return { data: acumulado, error: null };
}

export type FilaCartera = {
  cliente: any;
  grupo: GrupoCartera;
  pagos: any[];
  pendientes: any[];
  proximoPago: any | null;
  diasRest: number | null;
  vencido: boolean;
  venceHoy: boolean;
  totalServicioCOP: number;
  pendienteCOP: number;
  pagadoCOP: number;
};

export type ResultadoCartera = {
  /** Filas visibles según el filtro de grupo (o búsqueda global). */
  filas: FilaCartera[];
  /** Conteo real de clientes con pagos pendientes (no spam) por grupo. */
  conteos: {
    todas: number;
    personal: number;
    templo: number;
  };
};

/**
 * Construye la Cartera real por cobrar partiendo de TODOS los pagos pendientes,
 * garantizando que ningún cliente con cobro activo quede fuera.
 */
export function construirFilasCartera(params: {
  pagos: any[];
  todosClientes: any[];
  conversaciones?: any[];
  clienteActual?: any;
  grupoFiltro: FiltroGrupoCartera;
  buscando?: boolean;
  getGrupoCliente: (cliente: any) => GrupoCartera;
  calcularCOP: (pago: any) => number;
  ahoraMs?: number;
  coincidencia?: (cliente: any) => boolean;
}): ResultadoCartera {
  const ahoraMs = params.ahoraMs ?? Date.now();
  const mapaClientes = construirMapaClientes({
    todosClientes: params.todosClientes,
    conversaciones: params.conversaciones,
    clienteActual: params.clienteActual,
  });

  // Agrupar todos los pagos por cliente_id
  const pagosPorCliente = new Map<string, any[]>();
  for (const pago of params.pagos || []) {
    if (!pago || pago.cliente_id == null) continue;
    const cid = String(pago.cliente_id);
    if (!cid) continue;
    let lista = pagosPorCliente.get(cid);
    if (!lista) {
      lista = [];
      pagosPorCliente.set(cid, lista);
    }
    lista.push(pago);
  }

  const todasFilas: FilaCartera[] = [];

  for (const [cid, pagosCliente] of pagosPorCliente.entries()) {
    const pendientes = pagosCliente
      .filter(esPagoPendiente)
      .sort((a, b) => fechaVencimientoMs(a.fecha_vencimiento) - fechaVencimientoMs(b.fecha_vencimiento));

    if (pendientes.length === 0) continue;

    // Si el cliente aún no cargó en todosClientes ni conversaciones, usar respaldo mínimo
    // para que el cobro pendiente nunca desaparezca de la vista.
    const cliente = mapaClientes.get(cid) || { id: cid };
    if (cliente.es_spam === true) continue;

    const grupo = params.getGrupoCliente(cliente);
    const proximoPago = pendientes[0] || null;
    const diasRest = proximoPago ? diasHastaFecha(proximoPago.fecha_vencimiento, ahoraMs) : null;
    const totalServicioCOP = pagosCliente
      .filter((p) => !esPagoCancelado(p))
      .reduce((s, p) => s + params.calcularCOP(p), 0);
    const pendienteCOP = pendientes.reduce((s, p) => s + params.calcularCOP(p), 0);
    const pagadoCOP = pagosCliente
      .filter(esPagoPagado)
      .reduce((s, p) => s + params.calcularCOP(p), 0);

    todasFilas.push({
      cliente,
      grupo,
      pagos: pagosCliente,
      pendientes,
      proximoPago,
      diasRest,
      vencido: diasRest !== null && diasRest < 0,
      venceHoy: diasRest === 0,
      totalServicioCOP,
      pendienteCOP,
      pagadoCOP,
    });
  }

  const conteos = {
    todas: todasFilas.length,
    personal: todasFilas.filter((r) => r.grupo === "personal").length,
    templo: todasFilas.filter((r) => r.grupo === "templo").length,
  };

  const filas = todasFilas
    .filter((r) => params.buscando || params.grupoFiltro === "todas" || r.grupo === params.grupoFiltro)
    .filter((r) => !params.buscando || !params.coincidencia || params.coincidencia(r.cliente))
    .sort((a, b) => {
      // Vencidos primero, luego por próxima fecha de pago (el más urgente arriba; sin fecha al final)
      if (a.vencido !== b.vencido) return a.vencido ? -1 : 1;
      const da = a.diasRest ?? Number.POSITIVE_INFINITY;
      const db = b.diasRest ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return String(a.cliente?.id || "").localeCompare(String(b.cliente?.id || ""));
    });

  return { filas, conteos };
}
