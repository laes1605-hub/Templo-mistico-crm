import { supabaseAdmin } from "./supabase-admin";
import { remuxWebmToOgg } from "./webm-to-ogg";
import { sendVoiceNoteViaMeta, obtenerCredencialesMeta } from "./meta-voice-note";
import { sendEvolutionVoiceNote } from "./evolution-audio";
import { sendStickerViaMeta, sendEvolutionSticker } from "./whatsapp-sticker";
import { buscarOCrearConversacionChatwoot, chatwootAuthHeaders, chatwootConfig } from "./chatwoot";
import { esDataUri, dataUriAStorage, descargarAdjuntoDeStorage } from "./media-storage";

const cleanBase64 = (value: unknown) => {
  if (!value) return null;
  const encoded = String(value);
  return encoded.includes(",") ? encoded.slice(encoded.indexOf(",") + 1) : encoded;
};

// Preroll mínimo: sólo el necesario para que WhatsApp no recorte la primera
// sílaba. Más que esto se escucha como silencio muerto al inicio de la nota.
const WEBM_OGG_PREROLL_MS = 300;

const safeFileName = (name: unknown, mime: string) => {
  const fallbackExtension =
    mime.includes("ogg") ? "ogg"
    : mime.includes("mpeg") || mime.includes("mp3") ? "mp3"
    : mime.includes("mp4") ? "mp4"
    : mime.includes("jpeg") || mime.includes("jpg") ? "jpg"
    : mime.includes("png") ? "png"
    : mime.includes("webp") ? "webp"
    : mime.includes("pdf") ? "pdf"
    : mime.includes("webm") ? "webm"
    : "bin";
  const cleaned = String(name || `adjunto.${fallbackExtension}`).replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned || `archivo.${fallbackExtension}`;
};

const isWebmBuffer = (bytes: Buffer | null) =>
  Boolean(bytes && bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3);

export interface EnviarMensajeParams {
  conversacionId?: string | null;
  clienteId?: string | null;
  numeroWhatsApp: string;
  texto?: string | null;
  fileBase64?: string | null;
  fileMime?: string | null;
  fileName?: string | null;
  fileUrl?: string | null;
  cuentaResponsable?: string | null;
  esSticker?: boolean;
  /** Por defecto true (mensaje manual). El envío automático diario de saludo pasa false. */
  marcarSeguimientoRevisado?: boolean;
  /** Cuando true, garantiza que las conversaciones del cliente mantengan intacto su contador `no_leidos` (no sale de "Por leer"). */
  preservarNoLeidos?: boolean;
}

export type EnviarMensajeResultado =
  | {
      ok: true;
      status: 200;
      data: {
        success: true;
        voiceNote: boolean;
        stickerNative: boolean;
        via: string | null;
        cuenta: "meta_business" | "evolution";
        audioReason: string | null;
      };
    }
  | { ok: false; status: number; error: string };

export async function enviarMensajeCRM(params: EnviarMensajeParams): Promise<EnviarMensajeResultado> {
  const {
    conversacionId,
    clienteId,
    numeroWhatsApp,
    texto,
    fileBase64,
    fileMime,
    fileName,
    fileUrl,
    cuentaResponsable,
    esSticker: esStickerParam,
    marcarSeguimientoRevisado = true,
    preservarNoLeidos = false,
  } = params;

  if (!numeroWhatsApp || (!texto?.trim() && !fileBase64 && !fileUrl)) {
    return { ok: false, status: 400, error: "Faltan parámetros requeridos" };
  }

  // DuckDNS no admite puntos en el subdominio: el host viejo
  // evo.crmesteban ya no existe (es evo-crmesteban).
  const evoUrl = (process.env.EVOLUTION_API_URL || "https://evo-crmesteban.duckdns.org").replace(/\/$/, "");
  const evoKey = process.env.EVOLUTION_API_KEY || "";
  const cw = chatwootConfig();
  const chatwootToken = cw.token;
  const chatwootUrl = cw.url;
  const cleanNumber = String(numeroWhatsApp).replace(/[^\d]/g, "");
  const numeroEvolution = String(numeroWhatsApp).includes("@")
    ? String(numeroWhatsApp).trim()
    : cleanNumber;

  let base64Recibido: string | null = typeof fileBase64 === "string" ? fileBase64 : null;
  let mimeRecibido = String(fileMime || "").trim();
  let urlAdjunto: string | null = null;
  if (!base64Recibido && typeof fileUrl === "string" && /^https?:\/\//i.test(fileUrl)) {
    const descargado = await descargarAdjuntoDeStorage(fileUrl);
    if (!descargado) {
      return {
        ok: false,
        status: 502,
        error: "No se pudo descargar el archivo desde Storage. Intenta sincronizar la respuesta rápida.",
      };
    }
    if (!mimeRecibido) mimeRecibido = descargado.mime;
    base64Recibido = `data:${mimeRecibido || "application/octet-stream"};base64,${Buffer.from(descargado.bytes).toString("base64")}`;
    urlAdjunto = fileUrl;
  }

  const pureBase64 = cleanBase64(base64Recibido);
  const mime = String(mimeRecibido || "application/octet-stream").split(";")[0].toLowerCase();
  const isAudio = Boolean(
    pureBase64 && (
      mime.startsWith("audio/") ||
      String(fileName || "").toLowerCase().includes("nota_de_voz") ||
      String(fileName || "").toLowerCase().includes("audio")
    )
  );
  const isSticker = Boolean(
    pureBase64 && !isAudio && (
      esStickerParam === true ||
      (mime === "image/webp" && String(fileName || "").toLowerCase().includes("sticker"))
    )
  );

  let tipoGuardado = "texto";
  if (isAudio) {
    tipoGuardado = "audio";
  } else if (pureBase64 && (isSticker || mime.startsWith("image/") || /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(String(fileName || "")))) {
    tipoGuardado = "imagen";
  } else if (pureBase64 && (mime.startsWith("video/") || /\.(mp4|webm|mov|avi|mkv)$/i.test(String(fileName || "")))) {
    tipoGuardado = "video";
  } else if (pureBase64) {
    tipoGuardado = "archivo";
  }

  let storedFileBase64: string | null = urlAdjunto ?? base64Recibido;

  let fuente = "meta_business";
  let chatwootConvId: string | number | null = null;
  let chatwootIds: string[] = [];
  let targetClienteId = clienteId || null;

  if (conversacionId) {
    let convData: any = null;
    let conversationError: any = null;
    {
      const r = await supabaseAdmin
        .from("conversaciones")
        .select("cliente_id, fuente, chatwoot_conversation_id, chatwoot_conversation_ids")
        .eq("id", conversacionId)
        .single();
      convData = r.data;
      conversationError = r.error;
    }
    if (conversationError) {
      const r2 = await supabaseAdmin
        .from("conversaciones")
        .select("cliente_id, fuente, chatwoot_conversation_id")
        .eq("id", conversacionId)
        .single();
      convData = r2.data;
      conversationError = r2.error;
    }

    if (conversationError || !convData) {
      return { ok: false, status: 404, error: "No se pudo identificar la conversación." };
    }
    fuente = convData?.fuente || "meta_business";
    chatwootConvId = convData?.chatwoot_conversation_id || null;
    const extraIds = Array.isArray(convData?.chatwoot_conversation_ids)
      ? convData.chatwoot_conversation_ids.map((x: any) => String(x)).filter(Boolean)
      : [];
    chatwootIds = Array.from(
      new Set([...(chatwootConvId ? [String(chatwootConvId)] : []), ...extraIds])
    );
    if (!targetClienteId && convData?.cliente_id) {
      targetClienteId = convData.cliente_id;
    }
  }

  let cuentaDestino: "meta_business" | "evolution" = "meta_business";
  if (cuentaResponsable === "evolution" || cuentaResponsable === "personal") {
    cuentaDestino = "evolution";
  } else if (cuentaResponsable === "meta_business" || cuentaResponsable === "templo" || cuentaResponsable === "api") {
    cuentaDestino = "meta_business";
  } else if (targetClienteId) {
    try {
      const { data: cliData } = await supabaseAdmin
        .from("clientes")
        .select("estado")
        .eq("id", targetClienteId)
        .single();

      if (cliData?.estado) {
        const { data: etapaData } = await supabaseAdmin
          .from("pipeline_etapas")
          .select("cuenta_responsable")
          .eq("clave", cliData.estado)
          .maybeSingle();

        if (etapaData?.cuenta_responsable === "evolution") {
          cuentaDestino = "evolution";
        } else if (etapaData?.cuenta_responsable === "meta_business") {
          cuentaDestino = "meta_business";
        } else {
          const estNorm = String(cliData.estado || "").toLowerCase();
          const esNuevoLead = (estNorm.includes("nuevo") && estNorm.includes("lead")) || ["nuevo_lead", "lead_nuevo", "nuevo"].includes(estNorm);
          const esDatos = estNorm.includes("datos");
          cuentaDestino = (esNuevoLead || esDatos || ["nuevo_lead", "datos", "en_consulta"].includes(cliData.estado)) ? "meta_business" : "evolution";
        }
      }
    } catch (e) {
      console.warn("No se pudo consultar cuenta de la etapa, usando fuente original:", e);
      cuentaDestino = fuente === "evolution" ? "evolution" : "meta_business";
    }
  } else {
    cuentaDestino = fuente === "evolution" ? "evolution" : "meta_business";
  }

  let envioAudioVia: "meta_direct" | "chatwoot" | "evolution" | null = null;
  let envioStickerVia: "meta_direct" | "chatwoot" | "evolution_sticker" | "evolution_media" | null = null;
  let evolutionIsPtt = false;
  let audioReason: string | null = null;
  let whatsappMessageId: string | null = null;

  if (cuentaDestino === "meta_business") {
    if (!chatwootToken) {
      return { ok: false, status: 500, error: "Falta CHATWOOT_API_TOKEN para enviar por WhatsApp API." };
    }

    const inboxApi = 5;
    let idApi: string | number | null = null;
    if (chatwootIds.length > 1 && chatwootToken) {
      for (const id of chatwootIds) {
        try {
          const det = await fetch(`${chatwootUrl}/api/v1/accounts/1/conversations/${id}`, {
            headers: chatwootAuthHeaders(chatwootToken),
          });
          if (!det.ok) continue;
          const json = await det.json();
          const inbox = json?.inbox_id ?? json?.inbox?.id;
          const nombre = String(json?.inbox?.name || "").toLowerCase();
          if (Number(inbox) === inboxApi || nombre.includes("api") || nombre.includes("cloud")) {
            idApi = id;
            break;
          }
        } catch {
          /* siguiente */
        }
      }
    }
    if (idApi) {
      chatwootConvId = idApi;
    } else if (!chatwootConvId) {
      chatwootConvId = await buscarOCrearConversacionChatwoot(cleanNumber, inboxApi);
      if (chatwootConvId && conversacionId) {
        await supabaseAdmin
          .from("conversaciones")
          .update({ chatwoot_conversation_id: String(chatwootConvId) })
          .eq("id", conversacionId);
      }
    }

    if (!chatwootConvId) {
      return { ok: false, status: 502, error: "No se pudo vincular la conversación en WhatsApp API (Chatwoot)." };
    }

    const endpoint = `${chatwootUrl}/api/v1/accounts/1/conversations/${chatwootConvId}/messages`;
    let response: Response | null = null;
    if (pureBase64) {
      let bytes: Buffer;
      try {
        bytes = Buffer.from(pureBase64, "base64");
      } catch {
        return { ok: false, status: 400, error: "El archivo no tiene un formato válido." };
      }
      if (!bytes.length) return { ok: false, status: 400, error: "El archivo está vacío." };

      let outgoingMime = mime;
      let outgoingName = safeFileName(fileName, mime);

      if (isAudio && (mime.includes("webm") || isWebmBuffer(bytes))) {
        try {
          bytes = Buffer.from(remuxWebmToOgg(bytes, { prerollMs: WEBM_OGG_PREROLL_MS }));
          outgoingMime = "audio/ogg";
          outgoingName = /\.webm$/i.test(outgoingName) ? outgoingName.replace(/\.webm$/i, ".ogg") : `${outgoingName}.ogg`;
          storedFileBase64 = `data:${outgoingMime};base64,${bytes.toString("base64")}`;
        } catch (conversionError: any) {
          console.error("WebM a OGG falló:", conversionError?.message || conversionError);
          return {
            ok: false,
            status: 500,
            error: `No se pudo convertir la nota de voz a OGG/Opus para WhatsApp (${conversionError?.message || "formato inválido"}).`,
          };
        }
      }

      if (isAudio && outgoingMime === "audio/ogg") {
        const direct = await sendVoiceNoteViaMeta({
          chatwootUrl,
          chatwootToken,
          chatwootConversationId: chatwootConvId,
          fallbackToDigits: cleanNumber,
          ogg: bytes,
          metaCreds: await obtenerCredencialesMeta(),
        });
        if (direct.ok) {
          envioAudioVia = "meta_direct";
        } else {
          const reason = (direct as { reason?: string }).reason || "sin detalle";
          audioReason = reason;
          console.error("[enviar-mensaje] Envío directo a Meta falló, se reintenta por Chatwoot:", reason);
        }
      } else if (isAudio) {
        audioReason = `el archivo está en ${outgoingMime}, que WhatsApp API no acepta como nota de voz (sólo OGG/Opus)`;
      } else if (isSticker && outgoingMime === "image/webp") {
        const directSticker = await sendStickerViaMeta({
          chatwootUrl,
          chatwootToken,
          chatwootConversationId: chatwootConvId,
          fallbackToDigits: cleanNumber,
          webp: bytes,
          metaCreds: await obtenerCredencialesMeta(),
        });
        if (directSticker.ok) {
          envioStickerVia = "meta_direct";
          whatsappMessageId = directSticker.messageId || null;
        } else {
          console.warn("[enviar-mensaje] Envío directo de sticker a Meta falló, se reintenta por Chatwoot:", (directSticker as { reason?: string }).reason);
        }
      }

      if (!envioAudioVia && !envioStickerVia) {
        const form = new FormData();
        const placeholderContenido =
          isAudio ? "🎤 Nota de voz"
          : isSticker ? "✨ Sticker"
          : tipoGuardado === "imagen" ? "📷 Imagen"
          : tipoGuardado === "video" ? "🎥 Video"
          : "Archivo adjunto";
        form.set("content", texto?.trim() || placeholderContenido);
        form.set("message_type", "outgoing");
        form.set("private", "false");

        if (isAudio) {
          form.set("is_voice_message", "true");
        }

        const attachmentMime = outgoingMime === "audio/ogg" ? "audio/ogg; codecs=opus" : outgoingMime;
        form.append("attachments[]", new Blob([new Uint8Array(bytes)], { type: attachmentMime }), outgoingName);

        response = await fetch(endpoint, {
          method: "POST",
          headers: chatwootAuthHeaders(chatwootToken),
          body: form,
        });
        if (isSticker && response.ok) envioStickerVia = "chatwoot";
      }
    } else {
      response = await fetch(endpoint, {
        method: "POST",
        headers: chatwootAuthHeaders(chatwootToken, { "Content-Type": "application/json" }),
        body: JSON.stringify({ content: (texto || "").trim(), message_type: "outgoing" }),
      });
    }

    if (response && !response.ok) {
      const detail = (await response.text()).slice(0, 500);
      console.error("Chatwoot rejected outgoing message:", response.status, detail);
      const sesion = response.status === 401 || /iniciar sesi[oó]n|registrarte|sign in|sign up/i.test(detail);
      const error = sesion
        ? `WhatsApp API no dejó enviar el ${isAudio ? "audio" : "mensaje"}: Chatwoot no reconoció la sesión. Si acabas de cambiar de servidor, el proxy se está quedando el token (cabecera api_access_token).`
        : `WhatsApp API no aceptó el ${isAudio ? "audio" : "mensaje"} (${response.status}). ${detail}`;
      return { ok: false, status: 502, error };
    }
    if (!envioAudioVia && isAudio && pureBase64) envioAudioVia = "chatwoot";
  } else {
    if (!evoKey) {
      return { ok: false, status: 500, error: "Falta EVOLUTION_API_KEY para enviar por WhatsApp Personal." };
    }

    if (pureBase64 && isAudio) {
      let audioMime = mime;
      let outgoingName = safeFileName(fileName, mime);
      let bytes: Buffer;
      try {
        bytes = Buffer.from(pureBase64, "base64");
      } catch {
        return { ok: false, status: 400, error: "El archivo de audio no tiene un formato válido." };
      }
      if (!bytes.length) {
        return { ok: false, status: 400, error: "El archivo de audio está vacío." };
      }

      if (mime.includes("webm") || isWebmBuffer(bytes)) {
        try {
          bytes = Buffer.from(remuxWebmToOgg(bytes, { prerollMs: WEBM_OGG_PREROLL_MS }));
          audioMime = "audio/ogg";
          outgoingName = /\.webm$/i.test(outgoingName) ? outgoingName.replace(/\.webm$/i, ".ogg") : `${outgoingName.replace(/\.[^.]+$/, "")}.ogg`;
          storedFileBase64 = `data:${audioMime};base64,${bytes.toString("base64")}`;
        } catch (conversionError: any) {
          console.error("WebM a OGG para Evolution falló:", conversionError?.message || conversionError);
          return {
            ok: false,
            status: 500,
            error: `No se pudo preparar la nota de voz para WhatsApp (${conversionError?.message || "formato inválido"}).`,
          };
        }
      }

      const evoInstance = (process.env.EVOLUTION_INSTANCE || "personal").trim();
      const sent = await sendEvolutionVoiceNote({
        evoUrl,
        evoKey,
        instance: evoInstance,
        number: numeroEvolution,
        bytes,
        mime: audioMime,
        fileName: outgoingName,
      });
      if (sent.ok === false) {
        return {
          ok: false,
          status: 502,
          error: `WhatsApp Personal no aceptó el audio (${sent.status}). ${sent.detail}`,
        };
      }
      whatsappMessageId = sent.whatsappMessageId || null;
      envioAudioVia = "evolution";
      evolutionIsPtt = sent.ptt;
      if (!sent.ptt) {
        audioReason = "WhatsApp Personal aceptó el audio como archivo (sendMedia) y no como nota de voz nativa (PTT)";
        console.warn("[enviar-mensaje] Evolution aceptó el audio por sendMedia (no PTT):", sent.detail);
      }
    } else if (pureBase64 && isSticker) {
      let bytes: Buffer;
      try {
        bytes = Buffer.from(pureBase64, "base64");
      } catch {
        return { ok: false, status: 400, error: "El sticker no tiene un formato válido." };
      }
      const evoInstance = (process.env.EVOLUTION_INSTANCE || "personal").trim();
      const sentSticker = await sendEvolutionSticker({
        evoUrl,
        evoKey,
        instance: evoInstance,
        number: numeroEvolution,
        bytes,
        mime,
      });
      if (sentSticker.ok === false) {
        return {
          ok: false,
          status: 502,
          error: `WhatsApp Personal no aceptó el sticker (${sentSticker.status}). ${sentSticker.detail}`,
        };
      }
      whatsappMessageId = sentSticker.whatsappMessageId || null;
      envioStickerVia = sentSticker.via === "sendSticker" ? "evolution_sticker" : "evolution_media";
    } else if (pureBase64) {
      const evoInstance = (process.env.EVOLUTION_INSTANCE || "personal").trim();
      let mediatype = "document";
      if (tipoGuardado === "imagen") { mediatype = "image"; }
      else if (tipoGuardado === "video") { mediatype = "video"; }
      const response = await fetch(`${evoUrl}/message/sendMedia/${evoInstance}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: evoKey },
        body: JSON.stringify({
          number: numeroEvolution,
          mediatype,
          mimetype: mime,
          fileName: safeFileName(fileName, mime),
          caption: texto || "",
          media: pureBase64,
        }),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        console.error("Evolution rejected outgoing media:", response.status, detail);
        return { ok: false, status: 502, error: `WhatsApp Personal no aceptó el mensaje (${response.status}). ${detail}` };
      }
      const evoJson = await response.json().catch(() => null);
      whatsappMessageId = evoJson?.key?.id || evoJson?.data?.key?.id || null;
    } else {
      const evoInstance = (process.env.EVOLUTION_INSTANCE || "personal").trim();
      const response = await fetch(`${evoUrl}/message/sendText/${evoInstance}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: evoKey },
        body: JSON.stringify({ number: numeroEvolution, text: texto || "" }),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        console.error("Evolution rejected outgoing message:", response.status, detail);
        return { ok: false, status: 502, error: `WhatsApp Personal no aceptó el mensaje (${response.status}). ${detail}` };
      }
      const evoJson = await response.json().catch(() => null);
      whatsappMessageId = evoJson?.key?.id || evoJson?.data?.key?.id || null;
    }
  }

  if (conversacionId) {
    // Si debemos preservar "Por leer", capturamos los no_leidos previos de todas
    // las conversaciones del cliente antes de insertar/actualizar.
    let noLeidosPrevios: Array<{ id: string; no_leidos: number }> = [];
    if (preservarNoLeidos) {
      try {
        const q = targetClienteId
          ? supabaseAdmin.from("conversaciones").select("id, no_leidos").eq("cliente_id", targetClienteId)
          : supabaseAdmin.from("conversaciones").select("id, no_leidos").eq("id", conversacionId);
        const { data: prevRows } = await q;
        noLeidosPrevios = (prevRows || [])
          .filter((r: any) => (Number(r.no_leidos) || 0) > 0)
          .map((r: any) => ({ id: String(r.id), no_leidos: Number(r.no_leidos) }));
      } catch {}
    }

    const contenidoFinal = isSticker ? "[sticker]" : (texto?.trim() || (pureBase64 ? `[${tipoGuardado}]` : ""));
    let urlArchivoFinal: string | null = storedFileBase64;
    if (esDataUri(storedFileBase64)) {
      const nombreBaseAdjunto =
        tipoGuardado === "audio" ? "nota_de_voz"
        : isSticker ? "sticker"
        : tipoGuardado === "imagen" ? "imagen"
        : tipoGuardado === "video" ? "video"
        : safeFileName(fileName, mime);
      urlArchivoFinal = await dataUriAStorage(storedFileBase64, nombreBaseAdjunto);
    }
    const mensajeFila: Record<string, any> = {
      conversacion_id: conversacionId,
      tipo: "enviado",
      contenido: contenidoFinal,
      tipo_contenido: tipoGuardado,
      url_archivo: urlArchivoFinal,
      creado_en: new Date().toISOString(),
      ...(whatsappMessageId ? { whatsapp_message_id: String(whatsappMessageId) } : {}),
    };
    let { error: messageError } = await supabaseAdmin.from("mensajes").insert([mensajeFila]);
    if (messageError && whatsappMessageId && /whatsapp_message_id|column/i.test(messageError.message || "")) {
      delete mensajeFila.whatsapp_message_id;
      ({ error: messageError } = await supabaseAdmin.from("mensajes").insert([mensajeFila]));
    }
    if (messageError && !/duplicate key|23505/i.test(messageError.message || "")) {
      console.error("Could not save outgoing message:", messageError.message);
    }

    const resumenUltimo =
      tipoGuardado === "audio" ? "🎤 Nota de voz"
      : isSticker ? "✨ Sticker"
      : tipoGuardado === "imagen" ? (texto?.trim() ? `📷 ${texto.trim()}` : "📷 Imagen")
      : tipoGuardado === "video" ? (texto?.trim() ? `🎥 ${texto.trim()}` : "🎥 Video")
      : tipoGuardado === "archivo" ? (texto?.trim() || "📎 Archivo adjunto")
      : contenidoFinal;

    await supabaseAdmin.from("conversaciones").update({
      ultimo_mensaje: resumenUltimo,
      ultimo_mensaje_en: new Date().toISOString()
    }).eq("id", conversacionId);

    // Garantizar que enviar un saludo automático nunca saque al chat de "Por leer"
    if (preservarNoLeidos && noLeidosPrevios.length > 0) {
      try {
        const { data: postRows } = await supabaseAdmin
          .from("conversaciones")
          .select("id, no_leidos")
          .in("id", noLeidosPrevios.map((r) => r.id));
        const actualMap = new Map<string, number>();
        for (const r of postRows || []) {
          actualMap.set(String((r as any).id), Number((r as any).no_leidos) || 0);
        }
        for (const prev of noLeidosPrevios) {
          const actual = actualMap.get(prev.id) ?? 0;
          if (actual < prev.no_leidos) {
            await supabaseAdmin
              .from("conversaciones")
              .update({ no_leidos: prev.no_leidos })
              .eq("id", prev.id);
          }
        }
      } catch {}
    }
  }

  if (marcarSeguimientoRevisado && targetClienteId) {
    try {
      await supabaseAdmin
        .from("clientes")
        .update({ seguimiento_revisado_en: new Date().toISOString() })
        .eq("id", targetClienteId);
    } catch (e) {
      console.warn("No se pudo actualizar seguimiento_revisado_en:", e);
    }
  }

  const voiceNote = envioAudioVia === "meta_direct" || (envioAudioVia === "evolution" && evolutionIsPtt);
  const stickerNative = envioStickerVia === "meta_direct" || envioStickerVia === "evolution_sticker";

  return {
    ok: true,
    status: 200,
    data: {
      success: true,
      voiceNote,
      stickerNative,
      via: envioAudioVia || envioStickerVia,
      cuenta: cuentaDestino,
      audioReason: voiceNote ? null : audioReason,
    },
  };
}
