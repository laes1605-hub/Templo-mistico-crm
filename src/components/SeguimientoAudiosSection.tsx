"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Mic,
  Square,
  Upload,
  Trash2,
  Clock,
  Send,
  RefreshCw,
  Volume2,
  AlertTriangle,
} from "lucide-react";

type GeneroAudio = "hombre" | "mujer";

interface AudioSlotRow {
  id: string;
  genero: GeneroAudio;
  slot: number;
  titulo: string;
  url: string;
  mime: string;
  activo: boolean;
}

interface ConfigSeguimiento {
  activo: boolean;
  hora_objetivo_hoy: string | null;
  ultimo_envio_fecha: string | null;
  fecha_bogota: string;
  hora_actual_bogota: string;
  total_en_seguimiento: number;
}

function leerArchivoComoDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer el archivo de audio"));
    reader.readAsDataURL(file);
  });
}

function blobADataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo procesar la grabación"));
    reader.readAsDataURL(blob);
  });
}

export default function SeguimientoAudiosSection() {
  const [audios, setAudios] = useState<AudioSlotRow[]>([]);
  const [generoTab, setGeneroTab] = useState<GeneroAudio>("hombre");
  const [config, setConfig] = useState<ConfigSeguimiento | null>(null);
  const [cargando, setCargando] = useState(true);
  const [faltaMigracion, setFaltaMigracion] = useState(false);
  const [subiendoKey, setSubiendoKey] = useState<string | null>(null);
  const [grabandoKey, setGrabandoKey] = useState<string | null>(null);
  const [ejecutando, setEjecutando] = useState(false);
  const [mensaje, setMensaje] = useState<{ ok: boolean; text: string } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  async function cargar() {
    setCargando(true);
    try {
      const res = await fetch("/api/seguimiento/audios");
      const json = await res.json().catch(() => null);
      if (json?.faltaMigracion) {
        setFaltaMigracion(true);
      } else if (json?.ok) {
        setFaltaMigracion(false);
        setAudios(Array.isArray(json.audios) ? json.audios : []);
        setConfig(json.config || null);
      } else if (json?.error) {
        setMensaje({ ok: false, text: json.error });
      }
    } catch {
      setMensaje({ ok: false, text: "No se pudo consultar la configuración de audios." });
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    void cargar();
    return () => {
      try {
        recorderRef.current?.stop();
        streamRef.current?.getTracks().forEach((t) => t.stop());
      } catch {
        /* noop */
      }
    };
  }, []);

  async function subirDataUri(genero: GeneroAudio, slot: number, dataUri: string, titulo: string) {
    const key = `${genero}:${slot}`;
    setSubiendoKey(key);
    setMensaje(null);
    try {
      const res = await fetch("/api/seguimiento/audios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ genero, slot, dataUri, titulo }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setMensaje({ ok: false, text: json?.error || "No se pudo guardar el audio." });
        return;
      }
      setMensaje({
        ok: true,
        text: `Audio ${slot} (${genero === "hombre" ? "Hombre" : "Mujer"}) guardado correctamente.`,
      });
      await cargar();
    } catch (e: any) {
      setMensaje({ ok: false, text: e?.message || "Error subiendo audio." });
    } finally {
      setSubiendoKey(null);
    }
  }

  async function manejarArchivo(genero: GeneroAudio, slot: number, file: File | null) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      setMensaje({ ok: false, text: "El audio supera 12 MB. Usa un archivo más liviano." });
      return;
    }
    try {
      const dataUri = await leerArchivoComoDataUri(file);
      const titulo = file.name.replace(/\.[^.]+$/, "") || `Saludo ${genero} ${slot}`;
      await subirDataUri(genero, slot, dataUri, titulo);
    } catch (e: any) {
      setMensaje({ ok: false, text: e?.message || "No se pudo leer el archivo." });
    }
  }

  async function alternarGrabacion(genero: GeneroAudio, slot: number) {
    const key = `${genero}:${slot}`;
    if (grabandoKey === key) {
      try {
        recorderRef.current?.stop();
      } catch {
        /* noop */
      }
      return;
    }
    if (grabandoKey !== null) return;
    setMensaje(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
          ? "audio/ogg;codecs=opus"
          : "audio/webm";
      const rec = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        setGrabandoKey(null);
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 300) {
          setMensaje({ ok: false, text: "La grabación quedó muy corta." });
          return;
        }
        const dataUri = await blobADataUri(blob);
        await subirDataUri(genero, slot, dataUri, `Saludo ${genero} ${slot}`);
      };
      recorderRef.current = rec;
      setGrabandoKey(key);
      rec.start();
    } catch {
      setMensaje({ ok: false, text: "Permite el micrófono para grabar el saludo." });
      setGrabandoKey(null);
    }
  }

  async function eliminarSlot(genero: GeneroAudio, slot: number) {
    const key = `${genero}:${slot}`;
    setSubiendoKey(key);
    setMensaje(null);
    try {
      const res = await fetch(`/api/seguimiento/audios?genero=${genero}&slot=${slot}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setMensaje({ ok: false, text: json?.error || "No se pudo eliminar el audio." });
        return;
      }
      setMensaje({
        ok: true,
        text: `Audio ${slot} (${genero === "hombre" ? "Hombre" : "Mujer"}) eliminado.`,
      });
      await cargar();
    } finally {
      setSubiendoKey(null);
    }
  }

  async function toggleActivo() {
    if (!config) return;
    const nuevo = !config.activo;
    setConfig({ ...config, activo: nuevo });
    await fetch("/api/seguimiento/audios", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activo: nuevo }),
    });
  }

  async function rotarHoraHoy() {
    const res = await fetch("/api/seguimiento/audios", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rotarHora: true }),
    });
    const json = await res.json().catch(() => null);
    if (json?.ok && json.hora_objetivo_hoy) {
      setConfig((prev) => (prev ? { ...prev, hora_objetivo_hoy: json.hora_objetivo_hoy } : prev));
      setMensaje({ ok: true, text: `Nueva hora aleatoria de hoy: ${json.hora_objetivo_hoy} AM` });
    }
  }

  async function ejecutarAhora() {
    setEjecutando(true);
    setMensaje(null);
    try {
      const res = await fetch("/api/seguimiento/cron?forzar=1", { method: "POST" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setMensaje({ ok: false, text: json?.errores?.[0] || json?.error || "No se pudo ejecutar." });
        return;
      }
      if (json.sin_audios) {
        setMensaje({
          ok: false,
          text: `Se revisó seguimiento (${json.eliminados_sin_respuesta} eliminados por >6 días sin respuesta), pero no hay audios guardados para enviar.`,
        });
      } else {
        const extras: string[] = [];
        if (json.omitidos_ya_enviados_hoy) extras.push(`${json.omitidos_ya_enviados_hoy} ya enviados hoy`);
        if (json.omitidos_ya_revisados_hoy) extras.push(`${json.omitidos_ya_revisados_hoy} ya revisados hoy`);
        if (json.omitidos_sin_genero) extras.push(`${json.omitidos_sin_genero} sin género marcado`);
        if (json.omitidos_sin_audio_genero) extras.push(`${json.omitidos_sin_audio_genero} sin audios para su género`);
        if (json.fallidos) extras.push(`${json.fallidos} fallidos`);
        setMensaje({
          ok: true,
          text: `Listo: ${json.enviados} saludo(s) enviado(s), ${json.eliminados_sin_respuesta} eliminados (>6 días)${extras.length ? ` · ${extras.join(", ")}` : ""}.`,
        });
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tm-seguimiento-actualizado"));
      }
      await cargar();
    } catch (e: any) {
      setMensaje({ ok: false, text: e?.message || "Error ejecutando envío." });
    } finally {
      setEjecutando(false);
    }
  }

  const audiosHombre = audios.filter((a) => a.genero === "hombre");
  const audiosMujer = audios.filter((a) => a.genero === "mujer");
  const slotMap = new Map<number, AudioSlotRow>();
  for (const a of generoTab === "hombre" ? audiosHombre : audiosMujer) {
    slotMap.set(a.slot, a);
  }

  return (
    <div className="space-y-3">
      {faltaMigracion ? (
        <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-800/50 text-amber-200 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
          <span>
            Falta ejecutar en Supabase la migración{" "}
            <code className="font-mono text-amber-300">
              supabase/migrations/20261227000001_genero_y_seguimiento_audio.sql
            </code>{" "}
            para activar los 5 audios por género (Hombre/Mujer) y el check en clientes.
          </span>
        </div>
      ) : (
        <>
          {/* Toggle automático + resumen horario */}
          <button
            type="button"
            onClick={toggleActivo}
            disabled={cargando || !config}
            className={`w-full flex items-center justify-between px-4 py-3 rounded-xl border transition-colors ${
              config?.activo
                ? "bg-cyan-950/30 border-cyan-700/60 text-cyan-200"
                : "bg-background border-border text-gray-400 hover:text-gray-200"
            }`}
          >
            <span className="flex items-center gap-2 text-xs sm:text-sm font-medium">
              <Volume2 className="w-4 h-4 text-cyan-400" />
              Saludo diario automático (8:00 – 8:30 AM)
            </span>
            <span
              className={`w-10 rounded-full p-0.5 transition-colors ${config?.activo ? "bg-cyan-600" : "bg-gray-700"}`}
              style={{ height: 22 }}
            >
              <span
                className={`block w-[18px] h-[18px] rounded-full bg-white shadow transition-transform ${
                  config?.activo ? "translate-x-[18px]" : ""
                }`}
              />
            </span>
          </button>

          {config && (
            <div className="p-3 rounded-xl bg-background border border-border text-[11px] text-gray-300 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  Hora rotativa de hoy: <strong className="text-cyan-300">{config.hora_objetivo_hoy || "08:15"} AM</strong>
                </span>
                <button
                  type="button"
                  onClick={rotarHoraHoy}
                  className="text-[10px] px-2 py-0.5 rounded bg-surface border border-border hover:border-cyan-600 text-cyan-300 flex items-center gap-1"
                  title="Sortear otra hora aleatoria entre 8:00 y 8:30 AM"
                >
                  <RefreshCw className="w-2.5 h-2.5" /> Rotar
                </button>
              </div>
              <div className="flex items-center justify-between text-[10px] text-gray-400">
                <span>En seguimiento activos: <strong className="text-gray-200">{config.total_en_seguimiento}</strong></span>
                <span>
                  Último envío:{" "}
                  <strong className="text-gray-200">
                    {config.ultimo_envio_fecha === config.fecha_bogota
                      ? "Hoy ✓"
                      : config.ultimo_envio_fecha || "Aún sin envíos"}
                  </strong>
                </span>
              </div>
            </div>
          )}

          {/* Selector de género: 5 audios para Hombre / 5 audios para Mujer */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setGeneroTab("hombre")}
              className={`py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                generoTab === "hombre"
                  ? "bg-sky-950/60 border-sky-500 text-sky-200 shadow-sm"
                  : "bg-background border-border text-gray-400 hover:text-gray-200"
              }`}
            >
              <span>♂ Hombre</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/30">
                {audiosHombre.length}/5
              </span>
            </button>
            <button
              type="button"
              onClick={() => setGeneroTab("mujer")}
              className={`py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                generoTab === "mujer"
                  ? "bg-pink-950/60 border-pink-500 text-pink-200 shadow-sm"
                  : "bg-background border-border text-gray-400 hover:text-gray-200"
              }`}
            >
              <span>♀ Mujer</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/30">
                {audiosMujer.length}/5
              </span>
            </button>
          </div>

          {/* 5 Slots de audio del género seleccionado */}
          <div className="space-y-2">
            {[1, 2, 3, 4, 5].map((slot) => {
              const row = slotMap.get(slot);
              const key = `${generoTab}:${slot}`;
              const ocupado = subiendoKey === key;
              const grabando = grabandoKey === key;
              return (
                <div
                  key={key}
                  className="p-3 rounded-xl bg-background border border-border space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-gray-200">
                        {generoTab === "hombre" ? "♂" : "♀"} Audio {slot}{" "}
                        {row ? `· ${row.titulo}` : "· Vacío"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <label className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface border border-border hover:border-purple-500 text-[11px] text-gray-200 transition-colors">
                        <Upload className="w-3 h-3 text-purple-400" />
                        <span>{ocupado ? "Subiendo..." : row ? "Cambiar" : "Subir"}</span>
                        <input
                          type="file"
                          accept="audio/*"
                          className="hidden"
                          disabled={ocupado || grabandoKey !== null}
                          onChange={(e) => {
                            const f = e.target.files?.[0] || null;
                            e.target.value = "";
                            void manejarArchivo(generoTab, slot, f);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void alternarGrabacion(generoTab, slot)}
                        disabled={ocupado || (grabandoKey !== null && !grabando)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
                          grabando
                            ? "bg-red-600 border-red-500 text-white animate-pulse"
                            : "bg-surface border-border hover:border-cyan-500 text-gray-200"
                        }`}
                        title={grabando ? "Detener y guardar grabación" : "Grabar nota de voz"}
                      >
                        {grabando ? <Square className="w-3 h-3" /> : <Mic className="w-3 h-3 text-cyan-400" />}
                        <span>{grabando ? "Parar" : "Grabar"}</span>
                      </button>
                      {row && (
                        <button
                          type="button"
                          onClick={() => void eliminarSlot(generoTab, slot)}
                          disabled={ocupado}
                          className="p-1.5 rounded-lg bg-red-950/30 border border-red-900/50 text-red-400 hover:bg-red-900/40"
                          title={`Eliminar Audio ${slot}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  {row?.url && (
                    <audio controls preload="none" src={row.url} className="w-full h-8" />
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void ejecutarAhora()}
            disabled={ejecutando || cargando}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-bold transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            {ejecutando ? "Enviando saludos y depurando..." : "Ejecutar saludo y depuración (+6 días) ahora"}
          </button>

          <p className="text-[10px] text-gray-500 leading-relaxed">
            Sube hasta <strong>5 audios para Hombre</strong> y <strong>5 audios para Mujer</strong>.
            Cada día entre las <strong>8:00 AM y 8:30 AM</strong> (ej. 8:03, 8:15, 8:10…) el CRM
            envía 1 audio al azar según su género únicamente a los clientes en{" "}
            <strong>En seguimiento</strong> y los saca de esa lista por hoy,{" "}
            <strong>sin retirarlos de Chats por leer</strong> (si ya tienen mensajes pendientes o
            responden luego, aparecerán en Por leer). Si duran más de{" "}
            <strong>6 días sin responder</strong>, se quitan automáticamente de seguimiento.
          </p>

          {mensaje && (
            <p className={`text-[11px] ${mensaje.ok ? "text-emerald-400" : "text-red-400"}`}>
              {mensaje.text}
            </p>
          )}
        </>
      )}
    </div>
  );
}
