import { NextResponse } from "next/server";
import { supabaseAdmin } from "../../../../lib/supabase-admin";
import {
  borrarMediaDeStorage,
  parsearDataUri,
  subirMediaAStorage,
} from "../../../../lib/media-storage";
import { md5Hex } from "../../../../lib/md5";
import { remuxWebmToOgg } from "../../../../lib/webm-to-ogg";
import {
  CARPETA_SEGUIMIENTO_AUDIOS,
  elegirMinutoAleatorio8a830,
  formatearHoraObjetivo,
  normalizarGeneroCliente,
  obtenerRelojBogota,
  parsearConfigHoraHoy,
} from "../../../../lib/seguimiento-saludo";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const isWebmBuffer = (bytes: Buffer | null) =>
  Boolean(bytes && bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3);

export async function GET() {
  try {
    const reloj = obtenerRelojBogota(new Date());

    const [{ data: audios, error: errAudios }, { data: cfgRows }, { count: totalSeguimiento }] =
      await Promise.all([
        supabaseAdmin
          .from("seguimiento_audios")
          .select("*")
          .order("genero", { ascending: true })
          .order("slot", { ascending: true }),
        supabaseAdmin
          .from("config_general")
          .select("clave, valor")
          .in("clave", [
            "seguimiento_audio_activo",
            "seguimiento_hora_hoy",
            "seguimiento_ultimo_envio_fecha",
          ]),
        supabaseAdmin
          .from("clientes")
          .select("id", { count: "exact", head: true })
          .eq("en_seguimiento", true)
          .neq("es_spam", true),
      ]);

    if (errAudios) {
      return NextResponse.json(
        {
          ok: false,
          faltaMigracion: /relation .* does not exist|seguimiento_audios|column .*genero/i.test(
            errAudios.message || ""
          ),
          error: errAudios.message,
          audios: [],
        },
        { status: 200 }
      );
    }

    const cfgMap = new Map<string, string>();
    for (const r of cfgRows || []) {
      cfgMap.set(String((r as any).clave), String((r as any).valor ?? ""));
    }

    const parsedHoy = parsearConfigHoraHoy(cfgMap.get("seguimiento_hora_hoy"));
    let horaObjetivoHoy = parsedHoy.minuto !== null ? formatearHoraObjetivo(parsedHoy.minuto) : null;
    if (parsedHoy.fecha !== reloj.fecha || !horaObjetivoHoy) {
      const nuevoMin = elegirMinutoAleatorio8a830(parsedHoy.minuto);
      horaObjetivoHoy = formatearHoraObjetivo(nuevoMin);
      await supabaseAdmin
        .from("config_general")
        .upsert([{ clave: "seguimiento_hora_hoy", valor: `${reloj.fecha}|${horaObjetivoHoy}` }], {
          onConflict: "clave",
        });
    }

    return NextResponse.json({
      ok: true,
      audios: (audios || []).map((a: any) => ({
        ...a,
        genero: normalizarGeneroCliente(a.genero) || "hombre",
      })),
      config: {
        activo: cfgMap.get("seguimiento_audio_activo") !== "false",
        hora_objetivo_hoy: horaObjetivoHoy,
        ultimo_envio_fecha: cfgMap.get("seguimiento_ultimo_envio_fecha") || null,
        fecha_bogota: reloj.fecha,
        hora_actual_bogota: reloj.hm,
        total_en_seguimiento: totalSeguimiento ?? 0,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error consultando audios" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.dataUri !== "string") {
      return NextResponse.json({ ok: false, error: "dataUri requerido" }, { status: 400 });
    }

    const genero = normalizarGeneroCliente(body.genero);
    if (!genero) {
      return NextResponse.json({ ok: false, error: "genero debe ser 'hombre' o 'mujer'" }, { status: 400 });
    }

    const slot = Number(body.slot);
    if (!Number.isInteger(slot) || slot < 1 || slot > 5) {
      return NextResponse.json({ ok: false, error: "slot debe ser un número entre 1 y 5" }, { status: 400 });
    }

    const parsed = parsearDataUri(body.dataUri);
    if (!parsed) {
      return NextResponse.json({ ok: false, error: "Formato de archivo inválido" }, { status: 400 });
    }

    let bytes = Buffer.from(parsed.bytes);
    let mime = String(parsed.mime || "audio/ogg").split(";")[0].toLowerCase();

    if (!mime.startsWith("audio/") && !isWebmBuffer(bytes)) {
      return NextResponse.json({ ok: false, error: "El archivo debe ser de audio (mp3, ogg, m4a, wav, webm)" }, { status: 400 });
    }

    if (mime.includes("webm") || isWebmBuffer(bytes)) {
      try {
        bytes = Buffer.from(remuxWebmToOgg(bytes, { prerollMs: 300 }));
        mime = "audio/ogg";
      } catch (e: any) {
        return NextResponse.json(
          { ok: false, error: `No se pudo convertir el audio WebM a OGG para WhatsApp (${e?.message || "inválido"})` },
          { status: 400 }
        );
      }
    }

    const hash = md5Hex(bytes);
    const tituloRaw =
      typeof body.titulo === "string" && body.titulo.trim()
        ? body.titulo.trim()
        : `Saludo ${genero} ${slot}`;
    const titulo = tituloRaw.slice(0, 80);

    const url = await subirMediaAStorage(bytes, mime, `saludo-${genero}-slot-${slot}`, {
      carpeta: CARPETA_SEGUIMIENTO_AUDIOS,
      hash,
    });

    if (!url) {
      return NextResponse.json({ ok: false, error: "No se pudo subir el audio a Storage" }, { status: 500 });
    }

    const { data: prev } = await supabaseAdmin
      .from("seguimiento_audios")
      .select("url")
      .eq("genero", genero)
      .eq("slot", slot)
      .maybeSingle();

    const { data: saved, error: errUpsert } = await supabaseAdmin
      .from("seguimiento_audios")
      .upsert(
        [
          {
            genero,
            slot,
            titulo,
            url,
            mime,
            hash_bytes: hash,
            activo: true,
            actualizado_en: new Date().toISOString(),
          },
        ],
        { onConflict: "genero,slot" }
      )
      .select("*")
      .single();

    if (errUpsert) {
      return NextResponse.json({ ok: false, error: errUpsert.message }, { status: 500 });
    }

    if (prev?.url && prev.url !== url) {
      const { count } = await supabaseAdmin
        .from("mensajes")
        .select("id", { count: "exact", head: true })
        .eq("url_archivo", prev.url);
      if ((count ?? 0) === 0) {
        void borrarMediaDeStorage(prev.url);
      }
    }

    return NextResponse.json({ ok: true, audio: saved });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error guardando audio" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ ok: false, error: "Body requerido" }, { status: 400 });
    }

    if (typeof body.activo === "boolean") {
      await supabaseAdmin
        .from("config_general")
        .upsert([{ clave: "seguimiento_audio_activo", valor: body.activo ? "true" : "false" }], {
          onConflict: "clave",
        });
    }

    if (body.rotarHora === true) {
      const reloj = obtenerRelojBogota(new Date());
      const { data: row } = await supabaseAdmin
        .from("config_general")
        .select("valor")
        .eq("clave", "seguimiento_hora_hoy")
        .maybeSingle();
      const parsed = parsearConfigHoraHoy(row?.valor);
      const nuevoMin = elegirMinutoAleatorio8a830(parsed.minuto);
      const nuevaHora = formatearHoraObjetivo(nuevoMin);
      await supabaseAdmin
        .from("config_general")
        .upsert([{ clave: "seguimiento_hora_hoy", valor: `${reloj.fecha}|${nuevaHora}` }], {
          onConflict: "clave",
        });
      return NextResponse.json({ ok: true, hora_objetivo_hoy: nuevaHora });
    }

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error actualizando configuración" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const urlReq = new URL(req.url);
    const genero = normalizarGeneroCliente(urlReq.searchParams.get("genero"));
    const slotParam = Number(urlReq.searchParams.get("slot") || "");
    if (!genero) {
      return NextResponse.json({ ok: false, error: "genero inválido ('hombre' | 'mujer')" }, { status: 400 });
    }
    if (!Number.isInteger(slotParam) || slotParam < 1 || slotParam > 5) {
      return NextResponse.json({ ok: false, error: "slot inválido (1..5)" }, { status: 400 });
    }

    const { data: prev } = await supabaseAdmin
      .from("seguimiento_audios")
      .select("url")
      .eq("genero", genero)
      .eq("slot", slotParam)
      .maybeSingle();

    const { error } = await supabaseAdmin
      .from("seguimiento_audios")
      .delete()
      .eq("genero", genero)
      .eq("slot", slotParam);

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    if (prev?.url) {
      const [{ count: usadosMsg }, { count: usadosSeg }] = await Promise.all([
        supabaseAdmin.from("mensajes").select("id", { count: "exact", head: true }).eq("url_archivo", prev.url),
        supabaseAdmin.from("seguimiento_audios").select("id", { count: "exact", head: true }).eq("url", prev.url),
      ]);
      if ((usadosMsg ?? 0) === 0 && (usadosSeg ?? 0) === 0) {
        void borrarMediaDeStorage(prev.url);
      }
    }

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error eliminando audio" }, { status: 500 });
  }
}
