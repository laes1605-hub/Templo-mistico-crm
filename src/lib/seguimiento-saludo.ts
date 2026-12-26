import { supabaseAdmin } from "./supabase-admin";
import { enviarMensajeCRM } from "./enviar-mensaje";
import { VENTANA_WHATSAPP_MS } from "./tiempo-chat";
import {
  SEGUIMIENTO_MAX_DIAS_SIN_RESPUESTA,
  SEGUIMIENTO_MS_SIN_RESPUESTA,
  SEGUIMIENTO_HORA_INICIO,
  SEGUIMIENTO_MINUTO_MAX,
  CARPETA_SEGUIMIENTO_AUDIOS,
  obtenerRelojBogota,
  elegirMinutoAleatorio8a830,
  formatearHoraObjetivo,
  parsearConfigHoraHoy,
  debeEliminarDeSeguimiento,
  elegirAudioAleatorio,
  elegirAudioAleatorioPorGenero,
  normalizarGeneroCliente,
  obtenerCorteSeguimientoBogotaMs,
  estaPendienteSeguimientoHoyBogota,
  parseMs,
  type AudioSeguimiento,
  type GeneroCliente,
  type RelojBogota,
} from "./seguimiento-saludo-core";

export {
  SEGUIMIENTO_MAX_DIAS_SIN_RESPUESTA,
  SEGUIMIENTO_MS_SIN_RESPUESTA,
  SEGUIMIENTO_HORA_INICIO,
  SEGUIMIENTO_MINUTO_MAX,
  CARPETA_SEGUIMIENTO_AUDIOS,
  obtenerRelojBogota,
  elegirMinutoAleatorio8a830,
  formatearHoraObjetivo,
  parsearConfigHoraHoy,
  debeEliminarDeSeguimiento,
  elegirAudioAleatorio,
  elegirAudioAleatorioPorGenero,
  normalizarGeneroCliente,
  obtenerCorteSeguimientoBogotaMs,
  estaPendienteSeguimientoHoyBogota,
  type AudioSeguimiento,
  type GeneroCliente,
  type RelojBogota,
};

function formatoTelefonoLimpio(raw: any): string {
  if (!raw) return "";
  const s = String(raw).trim();
  if (!s || s.toLowerCase().startsWith("revisar_")) return "";
  if (s.includes("@lid")) return s;
  const digits = s.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "";
  return `+${digits}`;
}

async function upsertConfig(clave: string, valor: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("config_general")
    .upsert([{ clave, valor, actualizado_en: new Date().toISOString() }], { onConflict: "clave" });
  if (error) {
    await supabaseAdmin
      .from("config_general")
      .upsert([{ clave, valor }], { onConflict: "clave" });
  }
}

export interface ResultadoCicloSeguimiento {
  ok: boolean;
  estado:
    | "ejecutado"
    | "esperando_hora"
    | "ya_enviado_hoy"
    | "desactivado"
    | "sin_audios"
    | "error";
  fecha_bogota: string;
  hora_actual_bogota: string;
  hora_objetivo_hoy: string;
  total_en_seguimiento: number;
  eliminados_sin_respuesta: number;
  enviados: number;
  omitidos_ya_enviados_hoy: number;
  omitidos_ya_revisados_hoy: number;
  omitidos_sin_genero: number;
  omitidos_sin_audio_genero: number;
  fallidos: number;
  errores: string[];
  sin_audios?: boolean;
}

/**
 * Orquestador diario de Seguimiento:
 *  1. Gestiona la hora rotativa diaria entre 08:00 y 08:30 AM (America/Bogota).
 *  2. Elimina automáticamente de seguimiento a clientes con >6 días sin respuesta.
 *  3. Envía diariamente 1 audio seleccionado al azar (de hasta 5 guardados) a cada
 *     cliente que siga en seguimiento.
 */
export async function ejecutarCicloSeguimiento(opts: {
  forzar?: boolean;
  ahora?: Date;
} = {}): Promise<ResultadoCicloSeguimiento> {
  const ahora = opts.ahora ?? new Date();
  const reloj = obtenerRelojBogota(ahora);
  const forzar = opts.forzar === true;

  // 1) Leer configuración general
  const { data: cfgRows } = await supabaseAdmin
    .from("config_general")
    .select("clave, valor")
    .in("clave", [
      "seguimiento_audio_activo",
      "seguimiento_hora_hoy",
      "seguimiento_ultimo_envio_fecha",
    ]);

  const cfgMap = new Map<string, string>();
  for (const r of cfgRows || []) {
    cfgMap.set(String((r as any).clave), String((r as any).valor ?? ""));
  }

  const activo = cfgMap.get("seguimiento_audio_activo") !== "false";
  const ultimoEnvioFecha = (cfgMap.get("seguimiento_ultimo_envio_fecha") || "").trim();
  const parsedHoy = parsearConfigHoraHoy(cfgMap.get("seguimiento_hora_hoy"));

  let minutoObjetivo = parsedHoy.minuto;
  if (parsedHoy.fecha !== reloj.fecha || minutoObjetivo === null) {
    minutoObjetivo = elegirMinutoAleatorio8a830(parsedHoy.minuto);
    await upsertConfig("seguimiento_hora_hoy", `${reloj.fecha}|${formatearHoraObjetivo(minutoObjetivo)}`);
  }

  const horaObjetivoHoy = formatearHoraObjetivo(minutoObjetivo);
  const minutosObjetivoDia = SEGUIMIENTO_HORA_INICIO * 60 + minutoObjetivo;

  const baseResp: ResultadoCicloSeguimiento = {
    ok: true,
    estado: "ejecutado",
    fecha_bogota: reloj.fecha,
    hora_actual_bogota: reloj.hm,
    hora_objetivo_hoy: horaObjetivoHoy,
    total_en_seguimiento: 0,
    eliminados_sin_respuesta: 0,
    enviados: 0,
    omitidos_ya_enviados_hoy: 0,
    omitidos_ya_revisados_hoy: 0,
    omitidos_sin_genero: 0,
    omitidos_sin_audio_genero: 0,
    fallidos: 0,
    errores: [],
  };

  if (!forzar) {
    if (!activo) {
      return { ...baseResp, estado: "desactivado" };
    }
    if (ultimoEnvioFecha === reloj.fecha) {
      return { ...baseResp, estado: "ya_enviado_hoy" };
    }
    if (reloj.totalMinutos < minutosObjetivoDia) {
      return { ...baseResp, estado: "esperando_hora" };
    }
  }

  // 2) Leer todos los clientes en seguimiento (no spam)
  const { data: clientesSeg, error: errClientes } = await supabaseAdmin
    .from("clientes")
    .select("id, estado, genero, telefono, telefono_display, en_seguimiento, es_spam, seguimiento_desde, seguimiento_revisado_en, seguimiento_saludo_enviado_en, creado_en")
    .eq("en_seguimiento", true);

  if (errClientes) {
    return {
      ...baseResp,
      ok: false,
      estado: "error",
      errores: [`Error consultando clientes en seguimiento: ${errClientes.message}`],
    };
  }

  const listaClientes = (clientesSeg || []).filter((c: any) => c.es_spam !== true);
  baseResp.total_en_seguimiento = listaClientes.length;

  if (listaClientes.length === 0) {
    if (!forzar) await upsertConfig("seguimiento_ultimo_envio_fecha", reloj.fecha);
    return baseResp;
  }

  const clienteIds = listaClientes.map((c: any) => c.id);

  // 3) Cargar conversaciones y último mensaje entrante de cada cliente
  const { data: convRows } = await supabaseAdmin
    .from("conversaciones")
    .select("id, cliente_id, fuente, numero_whatsapp, ultimo_entrante_en, ultimo_entrante_api_en, ultimo_mensaje_en, archivada, chatwoot_conversation_id")
    .in("cliente_id", clienteIds)
    .order("ultimo_mensaje_en", { ascending: false });

  const convsPorCliente = new Map<string, any[]>();
  const allConvIds: string[] = [];
  for (const cv of convRows || []) {
    allConvIds.push((cv as any).id);
    const cid = String((cv as any).cliente_id);
    if (!convsPorCliente.has(cid)) convsPorCliente.set(cid, []);
    convsPorCliente.get(cid)!.push(cv);
  }

  // Buscar último mensaje recibido en `mensajes` (fuente de verdad de respuesta real)
  const ultimoRecibidoPorConv = new Map<string, number>();
  if (allConvIds.length > 0) {
    const { data: msgsRec } = await supabaseAdmin
      .from("mensajes")
      .select("conversacion_id, creado_en")
      .in("conversacion_id", allConvIds)
      .eq("tipo", "recibido")
      .order("creado_en", { ascending: false })
      .limit(Math.max(500, allConvIds.length * 4));

    for (const m of msgsRec || []) {
      const cvId = String((m as any).conversacion_id);
      const t = parseMs((m as any).creado_en);
      if (t > (ultimoRecibidoPorConv.get(cvId) || 0)) {
        ultimoRecibidoPorConv.set(cvId, t);
      }
    }
  }

  // Cargar etapas para saber cuenta_responsable
  const { data: etapasRows } = await supabaseAdmin
    .from("pipeline_etapas")
    .select("clave, cuenta_responsable");
  const cuentaPorEtapa = new Map<string, string>();
  for (const e of etapasRows || []) {
    cuentaPorEtapa.set(String((e as any).clave), String((e as any).cuenta_responsable || "meta_business"));
  }

  // 4) PASO A: Eliminar de seguimiento a quienes lleven >6 días sin respuesta
  const clientesActivosParaSaludo: Array<{
    cliente: any;
    conv: any | null;
    telefono: string;
    ultimoEntranteMs: number;
  }> = [];

  for (const cli of listaClientes) {
    const convs = convsPorCliente.get(String(cli.id)) || [];
    const convPrincipal = convs.find((cv) => !cv.archivada) || convs[0] || null;
    let ultimoEntranteMs = 0;
    for (const cv of convs) {
      ultimoEntranteMs = Math.max(
        ultimoEntranteMs,
        ultimoRecibidoPorConv.get(String(cv.id)) || 0,
        parseMs(cv.ultimo_entrante_en),
        parseMs(cv.ultimo_entrante_api_en)
      );
    }

    const expirado = debeEliminarDeSeguimiento({
      seguimientoDesde: cli.seguimiento_desde,
      ultimoEntranteCliente: ultimoEntranteMs || null,
      creadoEn: cli.creado_en,
      ahora,
    });

    if (expirado) {
      const { error: delErr } = await supabaseAdmin
        .from("clientes")
        .update({ en_seguimiento: false })
        .eq("id", cli.id);
      if (!delErr) {
        baseResp.eliminados_sin_respuesta++;
      } else {
        baseResp.errores.push(`No se pudo quitar de seguimiento a ${cli.id}: ${delErr.message}`);
      }
      continue;
    }

    const telefono =
      formatoTelefonoLimpio(cli.telefono_display) ||
      formatoTelefonoLimpio(cli.telefono) ||
      formatoTelefonoLimpio(convPrincipal?.numero_whatsapp);

    clientesActivosParaSaludo.push({
      cliente: cli,
      conv: convPrincipal,
      telefono,
      ultimoEntranteMs,
    });
  }

  // 5) Cargar audios configurados (5 para hombre, 5 para mujer)
  const { data: audiosRows, error: errAudios } = await supabaseAdmin
    .from("seguimiento_audios")
    .select("*")
    .eq("activo", true)
    .order("genero", { ascending: true })
    .order("slot", { ascending: true });

  if (errAudios) {
    return {
      ...baseResp,
      ok: false,
      estado: "error",
      errores: [...baseResp.errores, `Error leyendo seguimiento_audios: ${errAudios.message}`],
    };
  }

  const audiosActivos = (audiosRows || []).filter((a: any) => Boolean(a.url));
  if (audiosActivos.length === 0) {
    return {
      ...baseResp,
      estado: "sin_audios",
      sin_audios: true,
    };
  }

  // 6) PASO B: Enviar 1 audio aleatorio a cada cliente pendiente hoy (con tope de tiempo para Vercel)
  const inicioEjecucion = Date.now();
  const PRESUPUESTO_MS = 48_000;
  const tieneEvo = Boolean((process.env.EVOLUTION_API_KEY || "").trim());
  let quedanPendientesPorTiempo = false;

  for (const item of clientesActivosParaSaludo) {
    if (Date.now() - inicioEjecucion > PRESUPUESTO_MS) {
      quedanPendientesPorTiempo = true;
      break;
    }

    const { cliente, conv, telefono, ultimoEntranteMs } = item;

    // Idempotencia por día en Bogotá (incluso si se fuerza o reintenta, no duplicar mismo día salvo si no se envió hoy)
    if (cliente.seguimiento_saludo_enviado_en) {
      const relojEnviado = obtenerRelojBogota(new Date(cliente.seguimiento_saludo_enviado_en));
      if (relojEnviado.fecha === reloj.fecha) {
        baseResp.omitidos_ya_enviados_hoy++;
        continue;
      }
    }

    // Enviar únicamente a los clientes que siguen pendientes en "En seguimiento" hoy
    if (!estaPendienteSeguimientoHoyBogota(cliente, ahora)) {
      baseResp.omitidos_ya_revisados_hoy++;
      continue;
    }

    if (!telefono) {
      baseResp.fallidos++;
      baseResp.errores.push(`Cliente ${cliente.id} sin número de WhatsApp válido.`);
      continue;
    }

    const generoCli = normalizarGeneroCliente(cliente.genero);
    if (!generoCli) {
      baseResp.omitidos_sin_genero++;
      continue;
    }

    const audioElegido = elegirAudioAleatorioPorGenero(audiosActivos, generoCli);
    if (!audioElegido) {
      baseResp.omitidos_sin_audio_genero++;
      continue;
    }

    const cuentaEtapa = cuentaPorEtapa.get(String(cliente.estado || "")) || (conv?.fuente === "evolution" ? "evolution" : "meta_business");
    let cuentaObjetivo: "meta_business" | "evolution" = cuentaEtapa === "evolution" ? "evolution" : "meta_business";

    // Verificar ventana de 24h de Meta: si está cerrada y tenemos WhatsApp Personal (Evolution), usar Evolution
    if (cuentaObjetivo === "meta_business" && tieneEvo) {
      const ultimaApiMs = Math.max(
        parseMs(conv?.ultimo_entrante_api_en),
        conv?.fuente === "meta_business" ? ultimoEntranteMs : 0
      );
      const ventanaAbierta = ultimaApiMs > 0 && ahora.getTime() - ultimaApiMs < VENTANA_WHATSAPP_MS;
      if (!ventanaAbierta) {
        cuentaObjetivo = "evolution";
      }
    }

    const ext = String(audioElegido.mime || "").includes("mpeg") || String(audioElegido.mime || "").includes("mp3")
      ? "mp3"
      : String(audioElegido.mime || "").includes("mp4") || String(audioElegido.mime || "").includes("m4a")
        ? "m4a"
        : "ogg";

    let resEnvio = await enviarMensajeCRM({
      conversacionId: conv?.id || null,
      clienteId: cliente.id,
      numeroWhatsApp: telefono,
      fileUrl: audioElegido.url,
      fileMime: audioElegido.mime || "audio/ogg",
      fileName: `saludo_${generoCli}_${audioElegido.slot}.${ext}`,
      cuentaResponsable: cuentaObjetivo,
      marcarSeguimientoRevisado: true,
      preservarNoLeidos: true,
    });

    // Fallback a Evolution si Meta falló (ej. ventana 24h cerrada) y tenemos Evolution
    if (resEnvio.ok === false && cuentaObjetivo === "meta_business" && tieneEvo) {
      resEnvio = await enviarMensajeCRM({
        conversacionId: conv?.id || null,
        clienteId: cliente.id,
        numeroWhatsApp: telefono,
        fileUrl: audioElegido.url,
        fileMime: audioElegido.mime || "audio/ogg",
        fileName: `saludo_${generoCli}_${audioElegido.slot}.${ext}`,
        cuentaResponsable: "evolution",
        marcarSeguimientoRevisado: true,
        preservarNoLeidos: true,
      });
    }

    if (resEnvio.ok) {
      baseResp.enviados++;
      const marcaAhora = ahora.toISOString();
      await supabaseAdmin
        .from("clientes")
        .update({
          seguimiento_saludo_enviado_en: marcaAhora,
          seguimiento_revisado_en: marcaAhora,
        })
        .eq("id", cliente.id);
    } else {
      baseResp.fallidos++;
      const errMsg = "error" in resEnvio ? resEnvio.error : "Error enviando audio";
      baseResp.errores.push(`${telefono}: ${errMsg}`);
    }

    await new Promise((r) => setTimeout(r, 350));
  }

  if (!quedanPendientesPorTiempo) {
    await upsertConfig("seguimiento_ultimo_envio_fecha", reloj.fecha);
  }

  return baseResp;
}
