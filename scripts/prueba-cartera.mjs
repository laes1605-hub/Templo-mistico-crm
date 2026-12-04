#!/usr/bin/env node
/**
 * Pruebas de src/lib/cartera.ts y validación de integración en src/app/page.tsx.
 *
 * Verifica que al agregar un cobro a cualquier cliente, TODOS los clientes con
 * pagos pendientes aparezcan en Cartera:
 *   · Grupo por defecto "todas" (incluye Personal y Templo / WhatsApp API).
 *   · Paginación más allá del límite de 1.000 filas de Supabase.
 *   · Clientes faltantes en `todosClientes` resueltos vía `conversaciones`,
 *     `clienteActual` o respaldo por `cliente_id` sin descartar cobros.
 *   · Normalización de `estado` y fechas nulas / ISO completas.
 *   · Fusión optimista tras agregar un cobro y detección de errores de columna.
 *
 * Uso:  npm run test:cartera
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origen = path.join(raiz, "src", "lib", "cartera.ts");
const js = ts.transpileModule(fs.readFileSync(origen, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

const {
  asegurarClienteEnLista,
  construirFilasCartera,
  construirMapaClientes,
  diasHastaFecha,
  esErrorColumnaOpcionalPagos,
  esPagoCancelado,
  esPagoPagado,
  esPagoPendiente,
  estadoPagoNormalizado,
  fechaHoyLocalISO,
  fechaVencimientoMs,
  formatearFechaPago,
  fusionarPagos,
  idsClientesFaltantesEnLista,
  normalizarFechaISO,
  obtenerTodasLasFilasPaginadas,
} = mod;

let fallos = 0;
let pruebas = 0;

function probar(nombre, real, esperado) {
  pruebas++;
  const ok = JSON.stringify(real) === JSON.stringify(esperado);
  if (!ok) {
    fallos++;
    console.log(`✗ ${nombre}\n    esperado: ${JSON.stringify(esperado)}\n    recibido: ${JSON.stringify(real)}`);
  } else {
    console.log(`✓ ${nombre}`);
  }
}

const getGrupo = (c) => (c?.grupo === "templo" ? "templo" : "personal");
const calcCOP = (p) => Number(p.monto_convertido_cop ?? p.monto ?? 0);
const AHORA = new Date("2026-12-04T12:00:00").getTime();

// ───────────────────────── Normalización de estado y fechas ─────────────────────────
console.log("\n— Estados y fechas —");
probar("estado pendiente estándar", estadoPagoNormalizado({ estado: "pendiente" }), "pendiente");
probar("estado con mayúsculas y espacios", estadoPagoNormalizado({ estado: "  Pendiente " }), "pendiente");
probar("estado nulo/vacío cuenta como pendiente", [esPagoPendiente({ estado: null }), esPagoPendiente({ estado: "" }), esPagoPendiente({})], [true, true, true]);
probar("estado pagado", [esPagoPagado({ estado: "Pagado " }), esPagoPendiente({ estado: "pagado" })], [true, false]);
probar("estado cancelado", [esPagoCancelado({ estado: "CANCELADO" }), esPagoPendiente({ estado: "cancelado" })], [true, false]);

probar("normalizarFechaISO simple y timestamp", [normalizarFechaISO("2026-12-04"), normalizarFechaISO("2026-12-04T18:30:00Z"), normalizarFechaISO(null), normalizarFechaISO("")], ["2026-12-04", "2026-12-04", null, null]);
probar("fechaVencimientoMs sin fecha va al final (Infinity)", fechaVencimientoMs(null), Number.POSITIVE_INFINITY);
probar("diasHastaFecha vencido / hoy / futuro / sin fecha", [
  diasHastaFecha("2026-12-02", AHORA),
  diasHastaFecha("2026-12-04", AHORA),
  diasHastaFecha("2026-12-09", AHORA),
  diasHastaFecha(null, AHORA),
], [-2, 0, 5, null]);
probar("formatearFechaPago no devuelve Invalid Date", [
  formatearFechaPago(null),
  formatearFechaPago(""),
  formatearFechaPago("2026-12-04T15:00:00Z").includes("Invalid"),
], ["Sin fecha", "Sin fecha", false]);
probar("fechaHoyLocalISO usa fecha local", fechaHoyLocalISO(new Date(2026, 11, 4, 23, 30, 0)), "2026-12-04");

// ───────────────────────── Cartera: inclusión de todos los grupos ─────────────────────────
console.log("\n— Inclusión de todos los clientes con cobro —");
const clientesBase = [
  { id: "c1", nombre_manual: "Ana Personal", grupo: "personal", es_spam: false },
  { id: "c2", nombre_manual: "Luis Templo", grupo: "templo", es_spam: false },
  { id: "c3", nombre_manual: "Sin Deuda", grupo: "personal", es_spam: false },
  { id: "c4", nombre_manual: "Spammer", grupo: "personal", es_spam: true },
];
const pagosBase = [
  { id: "p1", cliente_id: "c1", monto: 100000, estado: "pendiente", fecha_vencimiento: "2026-12-06" },
  { id: "p2", cliente_id: "c2", monto: 200000, estado: "pendiente", fecha_vencimiento: "2026-12-01" },
  { id: "p3", cliente_id: "c3", monto: 50000, estado: "pagado", fecha_vencimiento: "2026-11-20" },
  { id: "p4", cliente_id: "c4", monto: 90000, estado: "pendiente", fecha_vencimiento: "2026-12-01" },
];

const resTodas = construirFilasCartera({
  pagos: pagosBase,
  todosClientes: clientesBase,
  grupoFiltro: "todas",
  getGrupoCliente: getGrupo,
  calcularCOP: calcCOP,
  ahoraMs: AHORA,
});
probar("filtro 'todas' muestra Personal y Templo, excluye pagados y spam", resTodas.filas.map((f) => f.cliente.id), ["c2", "c1"]);
probar("conteos reales por grupo", resTodas.conteos, { todas: 2, personal: 1, templo: 1 });

const resSoloPersonal = construirFilasCartera({
  pagos: pagosBase,
  todosClientes: clientesBase,
  grupoFiltro: "personal",
  getGrupoCliente: getGrupo,
  calcularCOP: calcCOP,
  ahoraMs: AHORA,
});
probar("filtro 'personal' filtra filas pero conserva conteos globales", {
  ids: resSoloPersonal.filas.map((f) => f.cliente.id),
  conteos: resSoloPersonal.conteos,
}, {
  ids: ["c1"],
  conteos: { todas: 2, personal: 1, templo: 1 },
});

const resBuscando = construirFilasCartera({
  pagos: pagosBase,
  todosClientes: clientesBase,
  grupoFiltro: "personal",
  buscando: true,
  getGrupoCliente: getGrupo,
  calcularCOP: calcCOP,
  ahoraMs: AHORA,
  coincidencia: (c) => String(c.nombre_manual || "").toLowerCase().includes("luis"),
});
probar("búsqueda encuentra clientes de Templo aunque esté activo el filtro Personal", resBuscando.filas.map((f) => f.cliente.id), ["c2"]);

// ───────────────────────── Clientes ausentes de todosClientes ─────────────────────────
console.log("\n— Clientes ausentes de todosClientes (> 1.000 filas o recién creados) —");
const resFueraDeLista = construirFilasCartera({
  pagos: [
    { id: "p-conv", cliente_id: "c-en-conv", monto: 120000, estado: "pendiente", fecha_vencimiento: "2026-12-05" },
    { id: "p-act", cliente_id: "c-actual", monto: 150000, estado: "Pendiente", fecha_vencimiento: "2026-12-03" },
    { id: "p-huerf", cliente_id: "c-solo-pago", monto: 80000, estado: null, fecha_vencimiento: null },
  ],
  todosClientes: [], // Simula todosClientes incompleto / truncado
  conversaciones: [
    { id: "conv-1", cliente_id: "c-en-conv", clientes: { id: "c-en-conv", nombre_manual: "Desde Chat", grupo: "templo" } },
  ],
  clienteActual: { id: "c-actual", nombre_manual: "Cliente Recién Cobrado", grupo: "personal" },
  grupoFiltro: "todas",
  getGrupoCliente: getGrupo,
  calcularCOP: calcCOP,
  ahoraMs: AHORA,
});
probar("ningún pago pendiente se pierde aunque todosClientes esté vacío", resFueraDeLista.filas.map((f) => ({
  id: f.cliente.id,
  nombre: f.cliente.nombre_manual || null,
  vencido: f.vencido,
  diasRest: f.diasRest,
})), [
  { id: "c-actual", nombre: "Cliente Recién Cobrado", vencido: true, diasRest: -1 },
  { id: "c-en-conv", nombre: "Desde Chat", vencido: false, diasRest: 1 },
  { id: "c-solo-pago", nombre: null, vencido: false, diasRest: null },
]);

probar(
  "idsClientesFaltantesEnLista detecta los IDs de pagos que faltan en todosClientes",
  idsClientesFaltantesEnLista(
    [{ cliente_id: "c1" }, { cliente_id: "c1001" }, { cliente_id: "c1001" }, { cliente_id: "c1002" }],
    [{ id: "c1" }],
  ),
  ["c1001", "c1002"],
);

// ───────────────────────── Paginación > 1.000 filas ─────────────────────────
console.log("\n— Paginación completa (> 1.000 filas) —");
const totalSimulado = 2350;
const filasFake = Array.from({ length: totalSimulado }, (_, i) => ({ id: `id-${i + 1}`, n: i + 1 }));
let llamadasPagina = 0;
const paginado = await obtenerTodasLasFilasPaginadas(async (desde, hasta) => {
  llamadasPagina++;
  return { data: filasFake.slice(desde, hasta + 1), error: null };
}, 1000);
probar("carga todas las 2.350 filas en 3 páginas", [paginado.data.length, llamadasPagina, paginado.data[2349].id, paginado.error], [2350, 3, "id-2350", null]);

// ───────────────────────── Fusión optimista y errores de columna ─────────────────────────
console.log("\n— Fusión optimista y detección de columnas —");
probar(
  "fusionarPagos agrega sin duplicar y actualiza por id",
  fusionarPagos([{ id: "1", monto: 10 }, { id: "2", monto: 20 }], [{ id: "2", monto: 25 }, { id: "3", monto: 30 }]),
  [{ id: "1", monto: 10 }, { id: "2", monto: 25 }, { id: "3", monto: 30 }],
);
probar(
  "asegurarClienteEnLista agrega cliente nuevo y actualiza existente",
  asegurarClienteEnLista([{ id: "c1", nombre: "A" }], { id: "c2", nombre: "B" }).map((c) => c.id),
  ["c1", "c2"],
);
probar("construirMapaClientes prioriza clienteActual sobre todosClientes y conversaciones",
  construirMapaClientes({
    conversaciones: [{ clientes: { id: "c1", nombre_manual: "Viejo", grupo: "templo" } }],
    todosClientes: [{ id: "c1", nombre_manual: "DeTabla" }],
    clienteActual: { id: "c1", nombre_manual: "Editado" },
  }).get("c1"),
  { id: "c1", nombre_manual: "Editado", grupo: "templo" },
);
probar("esErrorColumnaOpcionalPagos reconoce columnas de divisas y códigos SQL/PostgREST", [
  esErrorColumnaOpcionalPagos({ message: "column moneda does not exist" }),
  esErrorColumnaOpcionalPagos({ message: "Could not find the 'monto_convertido_cop' column in the schema cache" }),
  esErrorColumnaOpcionalPagos({ code: "42703", message: "undefined column" }),
  esErrorColumnaOpcionalPagos({ code: "PGRST204", message: "missing" }),
  esErrorColumnaOpcionalPagos({ code: "42501", message: "permission denied" }),
], [true, true, true, true, false]);

// ───────────────────────── Verificación de integración en page.tsx ─────────────────────────
console.log("\n— Integración en src/app/page.tsx —");
const pageSrc = fs.readFileSync(path.join(raiz, "src", "app", "page.tsx"), "utf8");
probar(
  "carteraGrupoFiltro inicia por defecto en 'todas'",
  /useState<"personal" \| "templo" \| "todas">\("todas"\)/.test(pageSrc),
  true,
);
probar(
  "fetchTodosPagos y fetchTodosClientes usan paginación completa",
  (pageSrc.match(/obtenerTodasLasFilasPaginadas\(/g) || []).length >= 2,
  true,
);
probar(
  "abrir pestaña Cartera refresca pagos y clientes",
  /if \(tab !== "cartera"\) return;[\s\S]{0,120}fetchTodosPagos\(\)/.test(pageSrc),
  true,
);

console.log(`\nResultado: ${pruebas - fallos}/${pruebas} pruebas OK${fallos ? ` (${fallos} fallo(s))` : ""}.`);
process.exit(fallos ? 1 : 0);
