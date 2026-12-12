import { NextResponse } from "next/server";
import {
  evolutionConfig,
  procesarWebhookEvolution,
  registrarBreadcrumbWebhookEvolution,
} from "../../../../lib/sync-evolution";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Webhook directo Evolution API (WhatsApp Personal) → Vercel → Supabase.
 *
 * Configúralo en Evolution (evo-crmesteban.duckdns.org/manager) en la
 * instancia `personal` → Webhooks:
 *   URL:     https://templo-mistico-crm.vercel.app/api/evolution/webhook?key=TU_SECRETO
 *   Eventos: MESSAGES_UPSERT, CONNECTION_UPDATE
 *   Base64:  false (el servidor descarga los adjuntos bajo demanda a Storage)
 *
 * Protección:
 *   Si defines EVOLUTION_WEBHOOK_SECRET en Vercel, exige ?key=... o header
 *   x-webhook-key / apikey igual a EVOLUTION_WEBHOOK_SECRET. Si no está
 *   definido, acepta opcionalmente la misma EVOLUTION_API_KEY si viene en el
 *   header `apikey` o queda abierto como el webhook de Chatwoot sin clave.
 */
function autorizado(req: Request): boolean {
  const secreto = (process.env.EVOLUTION_WEBHOOK_SECRET || "").trim();
  const url = new URL(req.url);
  const keyParam = url.searchParams.get("key") || req.headers.get("x-webhook-key") || "";
  const apiKeyHeader = req.headers.get("apikey") || "";

  if (secreto) {
    return keyParam === secreto || apiKeyHeader === secreto;
  }

  // Sin EVOLUTION_WEBHOOK_SECRET: si mandaron apikey explícito, validarlo contra
  // EVOLUTION_API_KEY; si no, permitir igual para facilitar pruebas iniciales.
  const evoKey = evolutionConfig().key;
  if (apiKeyHeader && evoKey && apiKeyHeader !== evoKey) {
    return false;
  }
  return true;
}

export async function GET() {
  const cfg = evolutionConfig();
  return NextResponse.json({
    ok: true,
    endpoint: "evolution-webhook",
    instancia: cfg.instance,
    protegido: Boolean((process.env.EVOLUTION_WEBHOOK_SECRET || "").trim()),
  });
}

export async function POST(req: Request) {
  if (!autorizado(req)) {
    const url = new URL(req.url);
    void registrarBreadcrumbWebhookEvolution({
      autorizado: false,
      tiene_query_key: url.searchParams.has("key"),
      tiene_header_webhook: Boolean(req.headers.get("x-webhook-key")),
      tiene_header_apikey: Boolean(req.headers.get("apikey")),
    });
    return NextResponse.json({ ok: false, error: "no autorizado" }, { status: 401 });
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: true, ignorado: "body inválido" });
  }

  try {
    const resultado = await procesarWebhookEvolution(body);
    if (!resultado.ok && resultado.errores.length > 0) {
      console.error("[evolution-webhook]", resultado.evento, resultado.errores.join(" | "));
    }
    return NextResponse.json({ ok: true, resultado });
  } catch (e: any) {
    // Siempre responder 200 para evitar tormenta de reintentos en Contabo;
    // la reconciliación (/api/evolution/sync) repara cualquier fallo puntual.
    console.error("[evolution-webhook] error:", e?.message || e);
    return NextResponse.json({ ok: true, error: e?.message || "error" });
  }
}
