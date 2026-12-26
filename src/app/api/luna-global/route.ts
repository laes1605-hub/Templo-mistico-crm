import { NextResponse } from "next/server";
import { supabaseAdmin } from "../../../lib/supabase-admin";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET() {
  try {
    const { data, error } = await supabaseAdmin
      .from("config_general")
      .select("valor")
      .eq("clave", "luna_global_activa")
      .maybeSingle();
    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    const activa = data ? String(data.valor || "").trim().toLowerCase() !== "false" : true;
    return NextResponse.json({ ok: true, activa });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error leyendo estado de Luna" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.activa !== "boolean") {
      return NextResponse.json({ ok: false, error: "Parámetro booleano `activa` requerido" }, { status: 400 });
    }
    const activa = body.activa;

    // 1) Guardar kill switch global en config_general
    const { error: cfgErr } = await supabaseAdmin
      .from("config_general")
      .upsert(
        [{ clave: "luna_global_activa", valor: activa ? "true" : "false", actualizado_en: new Date().toISOString() }],
        { onConflict: "clave" }
      );
    if (cfgErr) {
      // Fallback por si no existe columna actualizado_en
      const { error: cfgErr2 } = await supabaseAdmin
        .from("config_general")
        .upsert([{ clave: "luna_global_activa", valor: activa ? "true" : "false" }], { onConflict: "clave" });
      if (cfgErr2) {
        return NextResponse.json({ ok: false, error: cfgErr2.message }, { status: 500 });
      }
    }

    // 2) Apagar o encender agente_activo en todas las conversaciones
    const { error: convErr } = await supabaseAdmin
      .from("conversaciones")
      .update({ agente_activo: activa })
      .not("id", "is", null);

    if (convErr) {
      const { data: allConvs } = await supabaseAdmin.from("conversaciones").select("id");
      if (allConvs && allConvs.length > 0) {
        const ids = allConvs.map((c: any) => c.id);
        await supabaseAdmin.from("conversaciones").update({ agente_activo: activa }).in("id", ids);
      }
    }

    return NextResponse.json({ ok: true, activa });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error cambiando estado de Luna" }, { status: 500 });
  }
}
