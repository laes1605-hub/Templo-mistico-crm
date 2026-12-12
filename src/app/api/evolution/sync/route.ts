import { NextResponse } from "next/server";
import {
  consultarEstadoEvolution,
  diagnosticoEvolution,
  sincronizarEvolutionDirecto,
} from "../../../../lib/sync-evolution";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reconciliación directa Evolution API → Supabase (WhatsApp Personal).
 *
 *   GET/POST /api/evolution/sync                    → chats con novedades
 *   GET/POST /api/evolution/sync?rapido=1           → modo delta para sondeo
 *   GET/POST /api/evolution/sync?completa=1         → historial reciente completo
 *   GET/POST /api/evolution/sync?telefono=57300...  → un chat abierto puntual
 *   GET/POST /api/evolution/sync?jid=...@s.whatsapp.net
 *   GET/POST /api/evolution/sync?estado=1           → sólo estado de conexión
 *   GET/POST /api/evolution/sync?diagnostico=1      → webhook + top chats/mensajes
 */
async function manejar(req: Request) {
  const url = new URL(req.url);

  if (url.searchParams.get("estado") === "1") {
    const estado = await consultarEstadoEvolution();
    return NextResponse.json(estado, { status: 200 });
  }

  if (url.searchParams.get("diagnostico") === "1") {
    const diag = await diagnosticoEvolution();
    return NextResponse.json(diag, { status: diag.ok ? 200 : 500 });
  }

  const rapido = url.searchParams.get("rapido") === "1";
  const completa = url.searchParams.get("completa") === "1";
  const telefono = url.searchParams.get("telefono") || undefined;
  const jid = url.searchParams.get("jid") || undefined;
  const presBruto = Number(url.searchParams.get("presupuesto") || "");
  const presupuestoSeg = Number.isFinite(presBruto) && presBruto >= 3 && presBruto <= 25 ? presBruto : 7;

  const resultado = await sincronizarEvolutionDirecto({
    rapido,
    completa,
    telefono,
    jid,
    presupuestoSeg,
  });

  return NextResponse.json(resultado, {
    status: resultado.ok || resultado.mensajes_nuevos > 0 || resultado.estado_conexion ? 200 : 500,
  });
}

export async function GET(req: Request) {
  return manejar(req);
}

export async function POST(req: Request) {
  return manejar(req);
}
