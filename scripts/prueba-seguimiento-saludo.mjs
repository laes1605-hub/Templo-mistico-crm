#!/usr/bin/env node
/**
 * Pruebas de src/lib/seguimiento-saludo-core.ts
 *
 *   · Reloj America/Bogota (UTC-5) para calcular fecha y hora local.
 *   · Selección aleatoria rotativa entre 08:00 y 08:30 (sin repetir el minuto anterior).
 *   · Depuración automática después de >6 días sin respuesta del cliente.
 *   · Selección aleatoria de 1 audio entre hasta 5 slots activos.
 *
 * Uso:  npm run test:seguimiento
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origen = path.join(raiz, "src", "lib", "seguimiento-saludo-core.ts");
const js = ts.transpileModule(fs.readFileSync(origen, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

const {
  SEGUIMIENTO_MS_SIN_RESPUESTA,
  obtenerRelojBogota,
  elegirMinutoAleatorio8a830,
  formatearHoraObjetivo,
  parsearConfigHoraHoy,
  debeEliminarDeSeguimiento,
  elegirAudioAleatorio,
  elegirAudioAleatorioPorGenero,
  normalizarGeneroCliente,
  estaPendienteSeguimientoHoyBogota,
} = mod;

let pruebas = 0;
let fallos = 0;

function probar(nombre, real, esperado) {
  pruebas++;
  const ok = JSON.stringify(real) === JSON.stringify(esperado);
  if (!ok) {
    fallos++;
    console.error(`❌ ${nombre}\n   Esperado: ${JSON.stringify(esperado)}\n   Real:     ${JSON.stringify(real)}`);
  } else {
    console.log(`✅ ${nombre}`);
  }
}

// 1. Reloj Bogotá (UTC-5)
{
  // 2026-12-04T13:15:00Z = 08:15 AM en Bogotá
  const r = obtenerRelojBogota(Date.parse("2026-12-04T13:15:00.000Z"));
  probar("Reloj Bogotá 13:15Z -> 08:15", { fecha: r.fecha, hm: r.hm, totalMinutos: r.totalMinutos }, {
    fecha: "2026-12-04",
    hm: "08:15",
    totalMinutos: 8 * 60 + 15,
  });

  // 2026-12-05T02:00:00Z = 2026-12-04 21:00 en Bogotá (cambio de día)
  const rNoche = obtenerRelojBogota(Date.parse("2026-12-05T02:00:00.000Z"));
  probar("Reloj Bogotá 02:00Z -> día anterior 21:00", { fecha: rNoche.fecha, hm: rNoche.hm }, {
    fecha: "2026-12-04",
    hm: "21:00",
  });
}

// 2. Minuto aleatorio 08:00–08:30 sin repetir el anterior
{
  for (let prev = 0; prev <= 30; prev++) {
    const m = elegirMinutoAleatorio8a830(prev, () => 0);
    if (m === prev || m < 0 || m > 30) {
      fallos++;
      console.error(`❌ Repitió o fuera de rango para prev=${prev}: ${m}`);
    }
  }
  pruebas++;
  console.log("✅ elegirMinutoAleatorio8a830 nunca repite el minuto del día anterior (0..30)");

  probar("elegirMinutoAleatorio8a830 con rng alto cae en <= 30", elegirMinutoAleatorio8a830(30, () => 0.999), 29);
  probar("formatearHoraObjetivo(3) -> 08:03", formatearHoraObjetivo(3), "08:03");
  probar("formatearHoraObjetivo(15) -> 08:15", formatearHoraObjetivo(15), "08:15");
  probar("parsearConfigHoraHoy válido", parsearConfigHoraHoy("2026-12-04|08:10"), {
    fecha: "2026-12-04",
    minuto: 10,
  });
  probar("parsearConfigHoraHoy fuera de rango (08:45)", parsearConfigHoraHoy("2026-12-04|08:45"), {
    fecha: null,
    minuto: null,
  });
}

// 3. Regla de > 6 días sin respuesta
{
  const ahora = Date.parse("2026-12-10T13:10:00.000Z");
  const haceExacto6Dias = ahora - SEGUIMIENTO_MS_SIN_RESPUESTA;
  const hace6DiasY1Min = ahora - SEGUIMIENTO_MS_SIN_RESPUESTA - 60_000;
  const hace2Dias = ahora - 2 * 24 * 60 * 60 * 1000;

  probar("Exactamente 6 días -> NO elimina aún", debeEliminarDeSeguimiento({
    seguimientoDesde: haceExacto6Dias,
    ahora,
  }), false);

  probar("6 días + 1 minuto sin respuesta -> SÍ elimina", debeEliminarDeSeguimiento({
    seguimientoDesde: hace6DiasY1Min,
    ahora,
  }), true);

  probar("Entró hace 10 días pero respondió hace 2 días -> NO elimina", debeEliminarDeSeguimiento({
    seguimientoDesde: hace6DiasY1Min - 4 * 24 * 60 * 60 * 1000,
    ultimoEntranteCliente: hace2Dias,
    ahora,
  }), false);

  probar("Sin fechas de referencia -> NO elimina", debeEliminarDeSeguimiento({
    seguimientoDesde: null,
    ultimoEntranteCliente: null,
    creadoEn: null,
    ahora,
  }), false);
}

// 4. Selección aleatoria entre hasta 5 audios
{
  const lista = [
    { slot: 1, url: "https://cdn/1.ogg", activo: true },
    { slot: 2, url: "https://cdn/2.ogg", activo: false },
    { slot: 3, url: "https://cdn/3.ogg", activo: true },
    { slot: 4, url: "https://cdn/4.ogg", activo: true },
    { slot: 5, url: "https://cdn/5.ogg", activo: true },
  ];
  probar("Ignora slots inactivos y elige índice 0", elegirAudioAleatorio(lista, () => 0)?.slot, 1);
  probar("Elige último audio activo con rng=0.99", elegirAudioAleatorio(lista, () => 0.99)?.slot, 5);
  probar("Sin audios activos devuelve null", elegirAudioAleatorio([{ slot: 1, url: "", activo: true }]), null);
}

// 5. Selección aleatoria por género (5 audios para Hombre, 5 audios para Mujer)
{
  const audiosGenero = [
    { genero: "hombre", slot: 1, url: "https://cdn/h1.ogg", activo: true },
    { genero: "hombre", slot: 2, url: "https://cdn/h2.ogg", activo: true },
    { genero: "hombre", slot: 3, url: "https://cdn/h3.ogg", activo: true },
    { genero: "hombre", slot: 4, url: "https://cdn/h4.ogg", activo: true },
    { genero: "hombre", slot: 5, url: "https://cdn/h5.ogg", activo: true },
    { genero: "mujer", slot: 1, url: "https://cdn/m1.ogg", activo: true },
    { genero: "mujer", slot: 2, url: "https://cdn/m2.ogg", activo: true },
    { genero: "mujer", slot: 3, url: "https://cdn/m3.ogg", activo: true },
    { genero: "mujer", slot: 4, url: "https://cdn/m4.ogg", activo: true },
    { genero: "mujer", slot: 5, url: "https://cdn/m5.ogg", activo: true },
  ];

  probar("normalizarGeneroCliente(' Hombre ') -> 'hombre'", normalizarGeneroCliente(" Hombre "), "hombre");
  probar("normalizarGeneroCliente('MUJER') -> 'mujer'", normalizarGeneroCliente("MUJER"), "mujer");
  probar("normalizarGeneroCliente(null) -> null", normalizarGeneroCliente(null), null);

  const pickH0 = elegirAudioAleatorioPorGenero(audiosGenero, "hombre", () => 0);
  const pickH5 = elegirAudioAleatorioPorGenero(audiosGenero, "hombre", () => 0.99);
  const pickM0 = elegirAudioAleatorioPorGenero(audiosGenero, "mujer", () => 0);
  const pickM5 = elegirAudioAleatorioPorGenero(audiosGenero, "mujer", () => 0.99);

  probar("Cliente hombre solo toma audio de hombre (slot 1)", { genero: pickH0?.genero, slot: pickH0?.slot }, { genero: "hombre", slot: 1 });
  probar("Cliente hombre solo toma audio de hombre (slot 5)", { genero: pickH5?.genero, slot: pickH5?.slot }, { genero: "hombre", slot: 5 });
  probar("Cliente mujer solo toma audio de mujer (slot 1)", { genero: pickM0?.genero, slot: pickM0?.slot }, { genero: "mujer", slot: 1 });
  probar("Cliente mujer solo toma audio de mujer (slot 5)", { genero: pickM5?.genero, slot: pickM5?.slot }, { genero: "mujer", slot: 5 });
  probar("Cliente sin género no recibe audio de otro género", elegirAudioAleatorioPorGenero(audiosGenero, null), null);
  probar(
    "Si solo hay audios de mujer, cliente hombre devuelve null",
    elegirAudioAleatorioPorGenero(audiosGenero.filter((a) => a.genero === "mujer"), "hombre"),
    null
  );
}

// 6. Sale de "En seguimiento" tras el saludo del día y vuelve a las 8:00 AM siguiente
{
  // 2026-12-04 08:15 AM Bogotá = 13:15Z
  const ahora815 = Date.parse("2026-12-04T13:15:00.000Z");
  const revisadoAyer = "2026-12-03T13:10:00.000Z";
  const revisadoHoy810 = "2026-12-04T13:10:00.000Z"; // 08:10 AM Bogotá
  const manana801 = Date.parse("2026-12-05T13:01:00.000Z"); // 08:01 AM Bogotá día siguiente

  probar(
    "Cliente en seguimiento revisado ayer -> SÍ está pendiente hoy",
    estaPendienteSeguimientoHoyBogota({ en_seguimiento: true, seguimiento_revisado_en: revisadoAyer }, ahora815),
    true
  );
  probar(
    "Cliente al que se le envió saludo hoy 08:10 AM -> SALE de En seguimiento por hoy",
    estaPendienteSeguimientoHoyBogota({ en_seguimiento: true, seguimiento_revisado_en: revisadoHoy810 }, ahora815),
    false
  );
  probar(
    "Al día siguiente 08:01 AM Bogotá -> VUELVE a aparecer en En seguimiento",
    estaPendienteSeguimientoHoyBogota({ en_seguimiento: true, seguimiento_revisado_en: revisadoHoy810 }, manana801),
    true
  );
}

console.log(`\nResumen: ${pruebas - fallos}/${pruebas} pruebas pasaron.`);
if (fallos > 0) process.exit(1);
