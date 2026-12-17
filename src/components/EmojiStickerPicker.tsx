"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, Smile, Sticker, Trash2, X } from "lucide-react";

type EmojiItem = {
  char: string;
  keywords: string;
  cat: "caritas" | "mistico" | "gestos" | "simbolos";
};

export type BuiltInSticker = {
  id: string;
  nombre: string;
  url: string;
  keywords: string;
};

export type CustomSticker = {
  id: string;
  nombre: string;
  dataUri: string;
  mime: string;
};

export type SelectedStickerPayload = {
  nombre: string;
  dataUri: string;
  mime: string;
  fileName: string;
};

const STORAGE_RECENT_EMOJIS = "tm_recent_emojis_v1";
const STORAGE_CUSTOM_STICKERS = "tm_custom_stickers_v1";

const DEFAULT_RECENT_EMOJIS = ["🙏", "✨", "💜", "🔮", "🌙", "😊", "❤️", "👍", "🕯️", "🧿", "🌟", "💫"];

const EMOJI_CATALOG: EmojiItem[] = [
  // Caritas
  { char: "😊", keywords: "sonrisa feliz amable gracias", cat: "caritas" },
  { char: "😄", keywords: "alegre risa feliz sonrisa", cat: "caritas" },
  { char: "😁", keywords: "sonriendo feliz", cat: "caritas" },
  { char: "😂", keywords: "risa carcajada llorando risa", cat: "caritas" },
  { char: "🤣", keywords: "risa mucha risa", cat: "caritas" },
  { char: "🥰", keywords: "amor cariño corazones tierno", cat: "caritas" },
  { char: "😍", keywords: "enamorado corazon encanta", cat: "caritas" },
  { char: "😘", keywords: "beso cariño amor", cat: "caritas" },
  { char: "😌", keywords: "paz tranquilo calma alivio", cat: "caritas" },
  { char: "😇", keywords: "angel bendicion inocente paz", cat: "caritas" },
  { char: "🤗", keywords: "abrazo cariño bienvenida", cat: "caritas" },
  { char: "🙂", keywords: "hola sonrisa suave", cat: "caritas" },
  { char: "😉", keywords: "guiño complicidad", cat: "caritas" },
  { char: "😎", keywords: "genial cool excelente", cat: "caritas" },
  { char: "🤩", keywords: "estrella asombro increible", cat: "caritas" },
  { char: "🥳", keywords: "fiesta celebracion exito", cat: "caritas" },
  { char: "🤔", keywords: "pensando consulta duda", cat: "caritas" },
  { char: "😮", keywords: "sorpresa asombro", cat: "caritas" },
  { char: "🥺", keywords: "tierno por favor", cat: "caritas" },
  { char: "😢", keywords: "triste lagrima apoyo", cat: "caritas" },
  { char: "😭", keywords: "llorando tristeza consuelo", cat: "caritas" },
  { char: "😔", keywords: "pensativo triste", cat: "caritas" },
  { char: "😳", keywords: "sorprendido sonrojado", cat: "caritas" },
  { char: "🤐", keywords: "secreto discrecion silencio", cat: "caritas" },

  // Místico / Espiritual
  { char: "✨", keywords: "magia brillo energia luz estrellas", cat: "mistico" },
  { char: "🔮", keywords: "bola cristal lectura tarot videncia consulta", cat: "mistico" },
  { char: "🕯️", keywords: "vela veladora luz ritual oracion", cat: "mistico" },
  { char: "🌙", keywords: "luna noche místico energia", cat: "mistico" },
  { char: "🌕", keywords: "luna llena ritual", cat: "mistico" },
  { char: "🌑", keywords: "luna nueva cierre", cat: "mistico" },
  { char: "⭐", keywords: "estrella brillo suerte", cat: "mistico" },
  { char: "🌟", keywords: "estrella brillante exito", cat: "mistico" },
  { char: "💫", keywords: "destello energia universo", cat: "mistico" },
  { char: "☀️", keywords: "sol luz dia energia", cat: "mistico" },
  { char: "🧿", keywords: "ojo turco proteccion amuleto", cat: "mistico" },
  { char: "🪬", keywords: "hamsa mano fatima proteccion", cat: "mistico" },
  { char: "🪷", keywords: "loto paz espiritual armonia", cat: "mistico" },
  { char: "🌹", keywords: "rosa amor ofrenda", cat: "mistico" },
  { char: "🌸", keywords: "flor primavera armonia", cat: "mistico" },
  { char: "🌿", keywords: "hierba limpia despojo naturaleza", cat: "mistico" },
  { char: "🔥", keywords: "fuego fuerza energia pasion", cat: "mistico" },
  { char: "💧", keywords: "agua limpieza fluir", cat: "mistico" },
  { char: "🦋", keywords: "mariposa transformacion cambio", cat: "mistico" },
  { char: "🕊️", keywords: "paloma paz espiritu", cat: "mistico" },
  { char: "🦉", keywords: "buho sabiduria intuicion", cat: "mistico" },
  { char: "💎", keywords: "cristal cuarzo piedra valor", cat: "mistico" },
  { char: "🗝️", keywords: "llave abrir caminos", cat: "mistico" },
  { char: "🧘", keywords: "meditacion calma paz", cat: "mistico" },

  // Gestos y corazones
  { char: "🙏", keywords: "gracias bendiciones oracion por favor namaste", cat: "gestos" },
  { char: "👍", keywords: "ok bien perfecto listo", cat: "gestos" },
  { char: "👌", keywords: "perfecto excelente bien", cat: "gestos" },
  { char: "👏", keywords: "aplauso felicidades excelente", cat: "gestos" },
  { char: "🙌", keywords: "celebrar alegria exito", cat: "gestos" },
  { char: "🤝", keywords: "acuerdo trato confianza", cat: "gestos" },
  { char: "👋", keywords: "hola saludo adios", cat: "gestos" },
  { char: "🫶", keywords: "corazon manos amor cariño", cat: "gestos" },
  { char: "💪", keywords: "fuerza animo poder", cat: "gestos" },
  { char: "👀", keywords: "ver revisar atento mirando", cat: "gestos" },
  { char: "☝️", keywords: "importante atencion", cat: "gestos" },
  { char: "👉", keywords: "aqui mira indica", cat: "gestos" },
  { char: "❤️", keywords: "corazon rojo amor", cat: "gestos" },
  { char: "💜", keywords: "corazon morado espiritual templo", cat: "gestos" },
  { char: "💖", keywords: "corazon brillante amor", cat: "gestos" },
  { char: "💗", keywords: "corazon latiendo amor", cat: "gestos" },
  { char: "💕", keywords: "dos corazones pareja amor", cat: "gestos" },
  { char: "💞", keywords: "corazones union amor", cat: "gestos" },
  { char: "❤️‍🔥", keywords: "corazon fuego pasion", cat: "gestos" },
  { char: "🤍", keywords: "corazon blanco paz pureza", cat: "gestos" },
  { char: "💛", keywords: "corazon amarillo luz alegria", cat: "gestos" },
  { char: "💚", keywords: "corazon verde salud esperanza", cat: "gestos" },
  { char: "💙", keywords: "corazon azul calma proteccion", cat: "gestos" },
  { char: "❣️", keywords: "corazon", cat: "gestos" },

  // Símbolos y dinero
  { char: "✅", keywords: "listo check confirmado aprobado", cat: "simbolos" },
  { char: "⚡", keywords: "rapido energia rayo", cat: "simbolos" },
  { char: "💯", keywords: "cien seguro perfecto", cat: "simbolos" },
  { char: "🎉", keywords: "fiesta celebracion felicidades", cat: "simbolos" },
  { char: "🎊", keywords: "confeti celebracion", cat: "simbolos" },
  { char: "🎁", keywords: "regalo obsequio sorpresa", cat: "simbolos" },
  { char: "💰", keywords: "dinero pago abundancia prosperidad", cat: "simbolos" },
  { char: "💵", keywords: "billete dinero pago", cat: "simbolos" },
  { char: "💳", keywords: "tarjeta pago transferencia", cat: "simbolos" },
  { char: "🪙", keywords: "moneda abundancia oro", cat: "simbolos" },
  { char: "📸", keywords: "foto camara imagen enviar", cat: "simbolos" },
  { char: "🎙️", keywords: "audio nota voz microfono", cat: "simbolos" },
  { char: "📞", keywords: "llamada telefono", cat: "simbolos" },
  { char: "📩", keywords: "mensaje correo enviado", cat: "simbolos" },
  { char: "📅", keywords: "fecha agenda cita dia", cat: "simbolos" },
  { char: "⏰", keywords: "hora tiempo reloj", cat: "simbolos" },
  { char: "⏳", keywords: "espera tiempo proceso", cat: "simbolos" },
  { char: "⚠️", keywords: "aviso atencion cuidado", cat: "simbolos" },
  { char: "❗", keywords: "importante exclamacion", cat: "simbolos" },
  { char: "❓", keywords: "pregunta duda", cat: "simbolos" },
  { char: "👑", keywords: "corona exito triunfo", cat: "simbolos" },
  { char: "🏆", keywords: "trofeo logro exito", cat: "simbolos" },
  { char: "🚀", keywords: "rapido avance exito", cat: "simbolos" },
  { char: "🔔", keywords: "campana aviso notificacion", cat: "simbolos" },
];

export const BUILTIN_STICKERS: BuiltInSticker[] = [
  { id: "hola", nombre: "¡Hola! Bienvenido", url: "/stickers/hola.webp", keywords: "hola saludo bienvenido" },
  { id: "bendiciones", nombre: "Bendiciones para ti", url: "/stickers/bendiciones.webp", keywords: "bendiciones dios paz" },
  { id: "gracias", nombre: "¡Muchas gracias!", url: "/stickers/gracias.webp", keywords: "gracias agradecer" },
  { id: "amor-y-luz", nombre: "Amor y luz", url: "/stickers/amor-y-luz.webp", keywords: "amor luz corazon" },
  { id: "proteccion", nombre: "Protección y paz", url: "/stickers/proteccion.webp", keywords: "proteccion ojo paz amuleto" },
  { id: "buena-energia", nombre: "Buena energía", url: "/stickers/buena-energia.webp", keywords: "buena energia sol vibra" },
  { id: "en-consulta", nombre: "En consulta", url: "/stickers/en-consulta.webp", keywords: "consulta lectura bola cristal" },
  { id: "ya-te-reviso", nombre: "Ya te reviso", url: "/stickers/ya-te-reviso.webp", keywords: "reviso espera ya miro" },
  { id: "envia-foto", nombre: "Envía tu foto", url: "/stickers/envia-foto.webp", keywords: "foto imagen envia palma" },
  { id: "listo", nombre: "¡Listo! Hecho", url: "/stickers/listo.webp", keywords: "listo hecho ok terminado" },
  { id: "excelente", nombre: "¡Excelente! Genial", url: "/stickers/excelente.webp", keywords: "excelente genial perfecto" },
  { id: "mucha-fuerza", nombre: "Mucha fuerza", url: "/stickers/mucha-fuerza.webp", keywords: "fuerza animo poder" },
  { id: "luna-llena", nombre: "Luna llena", url: "/stickers/luna-llena.webp", keywords: "luna llena ritual noche" },
  { id: "luz-y-fe", nombre: "Luz y fe", url: "/stickers/luz-y-fe.webp", keywords: "luz fe vela esperanza" },
  { id: "exito", nombre: "¡Mucho éxito!", url: "/stickers/exito.webp", keywords: "exito prosperidad triunfo" },
  { id: "aqui-estoy", nombre: "Aquí estoy", url: "/stickers/aqui-estoy.webp", keywords: "aqui estoy apoyo ayuda" },
];

function cargarRecientes(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_EMOJIS);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && parsed.length > 0) return parsed.slice(0, 16);
  } catch {}
  return DEFAULT_RECENT_EMOJIS;
}

function cargarCustomStickers(): CustomSticker[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_STICKERS);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      return parsed.filter((s) => s && typeof s.dataUri === "string" && typeof s.id === "string").slice(0, 24);
    }
  } catch {}
  return [];
}

async function convertirImagenAStickerWebp(file: File): Promise<{ dataUri: string; mime: string }> {
  // Si ya es WebP liviano (< 500 KB), conservarlo intacto (mantiene stickers animados)
  if (file.type === "image/webp" && file.size <= 500 * 1024) {
    const dataUri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("No se pudo leer el sticker WebP."));
      reader.readAsDataURL(file);
    });
    return { dataUri, mime: "image/webp" };
  }

  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("No se pudo procesar la imagen para sticker."));
      el.src = objUrl;
    });
    const size = 512;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas no disponible.");
    ctx.clearRect(0, 0, size, size);

    const padding = 16;
    const maxDim = size - padding * 2;
    const scale = Math.min(maxDim / (img.naturalWidth || size), maxDim / (img.naturalHeight || size));
    const w = Math.max(1, Math.round((img.naturalWidth || size) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || size) * scale));
    const x = Math.round((size - w) / 2);
    const y = Math.round((size - h) / 2);
    ctx.drawImage(img, x, y, w, h);

    const webp = canvas.toDataURL("image/webp", 0.86);
    if (webp.startsWith("data:image/webp")) {
      return { dataUri: webp, mime: "image/webp" };
    }
    return { dataUri: canvas.toDataURL("image/png"), mime: "image/png" };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function urlToDataUri(url: string): Promise<{ dataUri: string; mime: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("No se pudo cargar el sticker.");
  const blob = await res.blob();
  const dataUri = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer el sticker."));
    reader.readAsDataURL(blob);
  });
  return { dataUri, mime: blob.type || "image/webp" };
}

export default function EmojiStickerPicker({
  onSelectEmoji,
  onSelectSticker,
  onClose,
  disabled = false,
}: {
  onSelectEmoji: (emoji: string) => void;
  onSelectSticker: (payload: SelectedStickerPayload) => Promise<void> | void;
  onClose: () => void;
  disabled?: boolean;
}) {
  const [tab, setTab] = useState<"emojis" | "stickers">("emojis");
  const [emojiCat, setEmojiCat] = useState<"todos" | "caritas" | "mistico" | "gestos" | "simbolos">("todos");
  const [busqueda, setBusqueda] = useState("");
  const [recientes, setRecientes] = useState<string[]>(DEFAULT_RECENT_EMOJIS);
  const [customStickers, setCustomStickers] = useState<CustomSticker[]>([]);
  const [enviandoStickerId, setEnviandoStickerId] = useState<string | null>(null);
  const [errorSticker, setErrorSticker] = useState("");
  const stickerInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRecientes(cargarRecientes());
    setCustomStickers(cargarCustomStickers());
  }, []);

  const q = busqueda.trim().toLowerCase();

  const emojisFiltrados = useMemo(() => {
    return EMOJI_CATALOG.filter((e) => {
      if (emojiCat !== "todos" && e.cat !== emojiCat) return false;
      if (!q) return true;
      return e.keywords.includes(q) || e.char === q;
    });
  }, [emojiCat, q]);

  const stickersFiltrados = useMemo(() => {
    if (!q) return BUILTIN_STICKERS;
    return BUILTIN_STICKERS.filter(
      (s) => s.nombre.toLowerCase().includes(q) || s.keywords.includes(q)
    );
  }, [q]);

  const customFiltrados = useMemo(() => {
    if (!q) return customStickers;
    return customStickers.filter((s) => s.nombre.toLowerCase().includes(q));
  }, [customStickers, q]);

  function elegirEmoji(char: string) {
    if (disabled) return;
    onSelectEmoji(char);
    setRecientes((prev) => {
      const next = [char, ...prev.filter((x) => x !== char)].slice(0, 16);
      try {
        localStorage.setItem(STORAGE_RECENT_EMOJIS, JSON.stringify(next));
      } catch {}
      return next;
    });
  }

  async function elegirSticker(id: string, nombre: string, source: { url?: string; dataUri?: string; mime?: string }) {
    if (disabled || enviandoStickerId) return;
    setErrorSticker("");
    setEnviandoStickerId(id);
    try {
      const cargado = source.dataUri
        ? { dataUri: source.dataUri, mime: source.mime || "image/webp" }
        : await urlToDataUri(String(source.url));
      await onSelectSticker({
        nombre,
        dataUri: cargado.dataUri,
        mime: cargado.mime,
        fileName: `sticker-${id}.${cargado.mime === "image/png" ? "png" : "webp"}`,
      });
    } catch (e: any) {
      setErrorSticker(e?.message || "No se pudo enviar el sticker.");
    } finally {
      setEnviandoStickerId(null);
    }
  }

  async function subirStickerPropio(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (stickerInputRef.current) stickerInputRef.current.value = "";
    if (!file) return;
    setErrorSticker("");
    try {
      const { dataUri, mime } = await convertirImagenAStickerWebp(file);
      const nuevo: CustomSticker = {
        id: `custom-${Date.now()}`,
        nombre: file.name.replace(/\.[^.]+$/, "").slice(0, 24) || "Mi sticker",
        dataUri,
        mime,
      };
      setCustomStickers((prev) => {
        const next = [nuevo, ...prev].slice(0, 24);
        try {
          localStorage.setItem(STORAGE_CUSTOM_STICKERS, JSON.stringify(next));
        } catch {
          setErrorSticker("El sticker es muy pesado para guardarlo en favoritos, pero puedes usar imágenes más livianas.");
        }
        return next;
      });
    } catch (err: any) {
      setErrorSticker(err?.message || "No se pudo convertir la imagen a sticker.");
    }
  }

  function borrarCustomSticker(id: string, ev: React.MouseEvent) {
    ev.stopPropagation();
    setCustomStickers((prev) => {
      const next = prev.filter((s) => s.id !== id);
      try {
        localStorage.setItem(STORAGE_CUSTOM_STICKERS, JSON.stringify(next));
      } catch {}
      return next;
    });
  }

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        className="absolute bottom-full left-0 mb-2 z-50 w-[340px] max-w-[92vw] bg-surface border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera: pestañas Emojis / Stickers */}
        <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5 border-b border-border bg-wa-panel/70">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => { setTab("emojis"); setBusqueda(""); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === "emojis"
                  ? "bg-wa-green text-white shadow-sm"
                  : "text-wa-mute hover:text-wa-ink hover:bg-wa-hover"
              }`}
            >
              <Smile className="w-3.5 h-3.5" />
              <span>Emojis</span>
            </button>
            <button
              type="button"
              onClick={() => { setTab("stickers"); setBusqueda(""); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === "stickers"
                  ? "bg-wa-green text-white shadow-sm"
                  : "text-wa-mute hover:text-wa-ink hover:bg-wa-hover"
              }`}
            >
              <Sticker className="w-3.5 h-3.5" />
              <span>Stickers</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-wa-mute hover:text-wa-ink rounded-full"
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Buscador */}
        <div className="px-2.5 pt-2 pb-1.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-wa-mute absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder={tab === "emojis" ? "Buscar emoji (ej. corazón, luna, gracias)..." : "Buscar sticker..."}
              className="w-full bg-wa-input border border-border/60 rounded-lg pl-8 pr-7 py-1.5 text-xs text-wa-ink placeholder-wa-mute focus:outline-none focus:border-wa-green/60"
            />
            {busqueda && (
              <button
                type="button"
                onClick={() => setBusqueda("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-wa-mute hover:text-wa-ink"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {tab === "emojis" ? (
          <>
            {/* Categorías */}
            <div className="flex items-center gap-1 px-2.5 pb-1.5 overflow-x-auto no-scrollbar">
              {[
                { id: "todos", label: "Todos" },
                { id: "mistico", label: "✨ Místico" },
                { id: "caritas", label: "😊 Caritas" },
                { id: "gestos", label: "🙏 Gestos" },
                { id: "simbolos", label: "💎 Símbolos" },
              ].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setEmojiCat(c.id as any)}
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors ${
                    emojiCat === c.id
                      ? "bg-purple-600/80 text-white"
                      : "bg-wa-input text-wa-mute hover:text-wa-ink"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="h-64 overflow-y-auto px-2.5 pb-2.5 space-y-2.5">
              {!q && emojiCat === "todos" && recientes.length > 0 && (
                <div>
                  <p className="text-[10px] font-bold uppercase text-wa-mute mb-1 px-0.5">Recientes</p>
                  <div className="grid grid-cols-8 gap-0.5">
                    {recientes.map((em) => (
                      <button
                        key={`rec-${em}`}
                        type="button"
                        disabled={disabled}
                        onClick={() => elegirEmoji(em)}
                        className="h-9 flex items-center justify-center text-xl rounded-lg hover:bg-wa-hover active:scale-90 transition-transform"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <p className="text-[10px] font-bold uppercase text-wa-mute mb-1 px-0.5">
                  {q ? "Resultados" : emojiCat === "todos" ? "Todos los emojis" : "Emojis"}
                </p>
                {emojisFiltrados.length === 0 ? (
                  <p className="text-xs text-wa-mute text-center py-6">No hay emojis para &ldquo;{busqueda}&rdquo;</p>
                ) : (
                  <div className="grid grid-cols-8 gap-0.5">
                    {emojisFiltrados.map((e, i) => (
                      <button
                        key={`${e.char}-${i}`}
                        type="button"
                        disabled={disabled}
                        onClick={() => elegirEmoji(e.char)}
                        title={e.keywords.split(" ").slice(0, 3).join(", ")}
                        className="h-9 flex items-center justify-center text-xl rounded-lg hover:bg-wa-hover active:scale-90 transition-transform"
                      >
                        {e.char}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="h-72 overflow-y-auto px-2.5 pb-2.5 space-y-3">
            <input
              ref={stickerInputRef}
              type="file"
              accept="image/webp,image/png,image/jpeg,image/gif"
              className="hidden"
              onChange={subirStickerPropio}
            />
            {errorSticker && (
              <p className="text-[11px] text-red-400 bg-red-950/40 rounded-lg px-2 py-1">{errorSticker}</p>
            )}

            {/* Stickers propios del usuario */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <p className="text-[10px] font-bold uppercase text-wa-mute">Tus stickers</p>
                <button
                  type="button"
                  onClick={() => stickerInputRef.current?.click()}
                  className="flex items-center gap-1 text-[11px] font-semibold text-purple-300 hover:text-purple-200 bg-purple-950/50 border border-purple-700/50 rounded-md px-2 py-0.5"
                >
                  <Plus className="w-3 h-3" />
                  <span>Subir sticker</span>
                </button>
              </div>
              {customFiltrados.length === 0 ? (
                <p className="text-[11px] text-wa-mute/80 bg-wa-input/60 rounded-lg px-2.5 py-2">
                  Sube cualquier imagen o archivo .webp y se guardará aquí lista para enviar como sticker.
                </p>
              ) : (
                <div className="grid grid-cols-4 gap-1.5">
                  {customFiltrados.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => elegirSticker(s.id, s.nombre, { dataUri: s.dataUri, mime: s.mime })}
                      title={`Enviar sticker: ${s.nombre}`}
                      className={`group relative aspect-square rounded-xl p-1 bg-wa-input/50 hover:bg-wa-hover cursor-pointer flex items-center justify-center transition-transform active:scale-95 ${
                        enviandoStickerId === s.id ? "opacity-50 animate-pulse" : ""
                      }`}
                    >
                      <img src={s.dataUri} alt={s.nombre} className="w-full h-full object-contain" />
                      <button
                        type="button"
                        onClick={(ev) => borrarCustomSticker(s.id, ev)}
                        title="Quitar sticker"
                        className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-surface border border-border text-wa-mute hover:text-red-400 hidden group-hover:flex items-center justify-center shadow"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pack Templo Místico */}
            <div>
              <p className="text-[10px] font-bold uppercase text-wa-mute mb-1.5">Pack Templo Místico</p>
              {stickersFiltrados.length === 0 ? (
                <p className="text-xs text-wa-mute text-center py-4">No hay stickers para &ldquo;{busqueda}&rdquo;</p>
              ) : (
                <div className="grid grid-cols-4 gap-1.5">
                  {stickersFiltrados.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      disabled={disabled || Boolean(enviandoStickerId)}
                      onClick={() => elegirSticker(s.id, s.nombre, { url: s.url, mime: "image/webp" })}
                      title={`Enviar sticker: ${s.nombre}`}
                      className={`aspect-square rounded-xl p-1 bg-wa-input/40 hover:bg-wa-hover flex items-center justify-center transition-transform active:scale-95 disabled:opacity-50 ${
                        enviandoStickerId === s.id ? "opacity-50 animate-pulse" : ""
                      }`}
                    >
                      <img src={s.url} alt={s.nombre} className="w-full h-full object-contain" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
