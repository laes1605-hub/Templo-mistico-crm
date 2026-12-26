import { NextResponse } from "next/server";
import { enviarMensajeCRM } from "../../../lib/enviar-mensaje";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const resultado = await enviarMensajeCRM(body || {});
    if (resultado.ok === false) {
      return NextResponse.json({ error: resultado.error }, { status: resultado.status });
    }
    return NextResponse.json(resultado.data);
  } catch (error: any) {
    console.error("Error en send-message:", error);
    return NextResponse.json({ error: error.message || "No se pudo enviar el mensaje." }, { status: 500 });
  }
}
