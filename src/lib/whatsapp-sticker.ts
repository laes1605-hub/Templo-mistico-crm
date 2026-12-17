import { chatwootAuthHeaders } from "./chatwoot";
import { type MetaVoiceCreds } from "./meta-voice-note";

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v24.0";
const GRAPH_BASE = (process.env.META_GRAPH_BASE || "https://graph.facebook.com").replace(/\/$/, "");

export type MetaStickerResult =
  | { ok: true; messageId: string | null }
  | { ok: false; reason: string };

export type EvolutionStickerResult =
  | { ok: true; via: "sendSticker" | "sendMedia"; whatsappMessageId: string | null }
  | { ok: false; status: number; detail: string };

const fetchWithTimeout = async (url: string, init: RequestInit = {}, ms = 12000) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(ms) });

const shortReason = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 280);

function extraerKeyId(text: string): string | null {
  try {
    const json = text ? JSON.parse(text) : null;
    const id = json?.key?.id || json?.data?.key?.id || json?.id || null;
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

export async function sendStickerViaMeta(opts: {
  chatwootUrl: string;
  chatwootToken: string;
  chatwootConversationId: string | number;
  fallbackToDigits: string;
  webp: Buffer;
  metaCreds?: MetaVoiceCreds | null;
}): Promise<MetaStickerResult> {
  try {
    const headers = chatwootAuthHeaders(opts.chatwootToken);
    let inboxId: number | null = null;
    let toDigits = String(opts.fallbackToDigits || "").replace(/\D/g, "");
    let convDetalle = "";

    try {
      const convRes = await fetchWithTimeout(
        `${opts.chatwootUrl}/api/v1/accounts/1/conversations/${opts.chatwootConversationId}`,
        { headers },
      );
      if (!convRes.ok) {
        convDetalle = `la conversación ${opts.chatwootConversationId} no está en Chatwoot (${convRes.status})`;
      } else {
        const conv = await convRes.json().catch(() => null);
        inboxId = conv?.inbox_id ?? null;
        const phone = conv?.meta?.sender?.phone_number;
        if (phone) {
          const digits = String(phone).replace(/\D/g, "");
          if (digits) toDigits = digits;
        }
      }
    } catch (error: any) {
      convDetalle = `no se pudo consultar la conversación en Chatwoot (${error?.message || error})`;
    }
    if (!toDigits) return { ok: false, reason: "no hay número de destino para Meta" };

    let metaToken = "";
    let phoneNumberId = "";
    if (opts.metaCreds?.token && opts.metaCreds?.phoneNumberId) {
      metaToken = opts.metaCreds.token;
      phoneNumberId = opts.metaCreds.phoneNumberId;
    } else {
      if (!inboxId) {
        return {
          ok: false,
          reason: convDetalle || "sin credenciales Meta directas",
        };
      }
      const inboxRes = await fetchWithTimeout(
        `${opts.chatwootUrl}/api/v1/accounts/1/inboxes/${inboxId}`,
        { headers },
      );
      if (!inboxRes.ok) {
        return { ok: false, reason: `Chatwoot no devolvió el inbox (${inboxRes.status})` };
      }
      const inbox = await inboxRes.json().catch(() => null);
      if (inbox?.channel_type !== "Channel::Whatsapp" || inbox?.provider !== "whatsapp_cloud") {
        return { ok: false, reason: `canal no elegible (${inbox?.channel_type}/${inbox?.provider})` };
      }
      metaToken = String(inbox?.provider_config?.api_key || "");
      phoneNumberId = String(inbox?.provider_config?.phone_number_id || "");
      if (!metaToken || !phoneNumberId) {
        return { ok: false, reason: "sin credenciales en provider_config" };
      }
    }

    const buildMediaForm = () => {
      const form = new FormData();
      form.set("messaging_product", "whatsapp");
      form.append("file", new Blob([new Uint8Array(opts.webp)], { type: "image/webp" }), "sticker.webp");
      return form;
    };

    const mediaRes = await fetchWithTimeout(`${GRAPH_BASE}/${GRAPH_VERSION}/${phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${metaToken}` },
      body: buildMediaForm(),
    });
    const mediaJson = await mediaRes.json().catch(() => ({}));
    const mediaId = mediaJson?.id || "";
    if (!mediaRes.ok || !mediaId) {
      return {
        ok: false,
        reason: `Meta rechazó la subida del sticker (${mediaRes.status}): ${shortReason(String(mediaJson?.error?.message || "sin detalle"))}`,
      };
    }

    const sendRes = await fetchWithTimeout(`${GRAPH_BASE}/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${metaToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toDigits,
        type: "sticker",
        sticker: { id: mediaId },
      }),
    });
    const sendJson = await sendRes.json().catch(() => ({}));
    if (!sendRes.ok || sendJson?.error) {
      return {
        ok: false,
        reason: `Meta rechazó el sticker (${sendRes.status}): ${shortReason(String(sendJson?.error?.message || "sin detalle"))}`,
      };
    }
    return { ok: true, messageId: sendJson?.messages?.[0]?.id || null };
  } catch (error: any) {
    return { ok: false, reason: error?.message || "error inesperado enviando sticker por Meta" };
  }
}

export async function sendEvolutionSticker(opts: {
  evoUrl: string;
  evoKey: string;
  instance?: string;
  number: string;
  bytes: Buffer;
  mime: string;
}): Promise<EvolutionStickerResult> {
  const instance = opts.instance || process.env.EVOLUTION_INSTANCE || "personal";
  const base = opts.evoUrl.replace(/\/$/, "");
  const rawBase64 = opts.bytes.toString("base64").replace(/\s+/g, "");
  if (!rawBase64 || !opts.bytes.length) {
    return { ok: false, status: 400, detail: "El sticker está vacío." };
  }

  const intentos: Array<{
    via: "sendSticker" | "sendMedia";
    url: string;
    body: Record<string, unknown>;
  }> = [
    {
      via: "sendSticker",
      url: `${base}/message/sendSticker/${encodeURIComponent(instance)}`,
      body: { number: opts.number, sticker: rawBase64 },
    },
    {
      via: "sendSticker",
      url: `${base}/message/sendSticker/${encodeURIComponent(instance)}`,
      body: { number: opts.number, sticker: `data:${opts.mime || "image/webp"};base64,${rawBase64}` },
    },
    {
      via: "sendMedia",
      url: `${base}/message/sendMedia/${encodeURIComponent(instance)}`,
      body: {
        number: opts.number,
        mediatype: "image",
        mimetype: opts.mime || "image/webp",
        fileName: "sticker.webp",
        caption: "",
        media: rawBase64,
      },
    },
  ];

  let lastStatus = 502;
  let lastDetail = "Sin respuesta de Evolution";

  for (const intento of intentos) {
    try {
      const res = await fetchWithTimeout(
        intento.url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: opts.evoKey },
          body: JSON.stringify(intento.body),
        },
        15000,
      );
      const text = await res.text().catch(() => "");
      if (res.ok) {
        return {
          ok: true,
          via: intento.via,
          whatsappMessageId: extraerKeyId(text),
        };
      }
      lastStatus = res.status;
      lastDetail = shortReason(text) || `HTTP ${res.status}`;
      // Si la sesión de WhatsApp Personal está desconectada, no reintentar en vano
      if (/connection closed|not connected|instance .* not|session/i.test(text)) {
        break;
      }
    } catch (e: any) {
      lastStatus = 502;
      lastDetail = shortReason(e?.message || "Error de red con Evolution");
    }
  }

  return { ok: false, status: lastStatus, detail: lastDetail };
}
