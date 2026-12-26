import { NextResponse } from "next/server";
import { ejecutarCicloSeguimiento } from "../../../../lib/seguimiento-saludo";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

async function manejar(req: Request) {
  try {
    const url = new URL(req.url);
    const forzar = url.searchParams.get("forzar") === "1";
    const resultado = await ejecutarCicloSeguimiento({ forzar });
    return NextResponse.json(resultado, { status: resultado.ok ? 200 : 500 });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, estado: "error", error: e?.message || "Error ejecutando ciclo de seguimiento" },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  return manejar(req);
}

export async function POST(req: Request) {
  return manejar(req);
}
