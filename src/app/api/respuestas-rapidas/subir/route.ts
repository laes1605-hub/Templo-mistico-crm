import { NextResponse } from "next/server";
import { CARPETA_RESPUESTAS_RAPIDAS, parsearDataUri, subirMediaAStorage } from "../../../../lib/media-storage";
import { md5Hex } from "../../../../lib/md5";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.dataUri !== "string") {
      return NextResponse.json({ error: "dataUri requerido" }, { status: 400 });
    }
    const titulo: string = typeof body.titulo === "string" ? body.titulo : "respuesta-rapida";
    const hashHint: string | undefined = typeof body.hash === "string" ? body.hash : undefined;

    const parsed = parsearDataUri(body.dataUri);
    if (!parsed) {
      return NextResponse.json({ error: "dataUri inválido" }, { status: 400 });
    }
    const hash = hashHint || md5Hex(parsed.bytes);

    const url = await subirMediaAStorage(parsed.bytes, parsed.mime, titulo, {
      carpeta: CARPETA_RESPUESTAS_RAPIDAS,
      hash,
    });
    if (!url) {
      return NextResponse.json({ error: "No se pudo subir la respuesta rápida a Storage", url: null, hash }, { status: 500 });
    }

    return NextResponse.json({ url, hash });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Error subiendo", url: null, hash: null }, { status: 500 });
  }
}
