"use client";

// ===================== AVISO FLOTANTE ESTILO WHATSAPP =====================
// Heads-up dentro de la app cuando entra un mensaje y no estás en ese chat:
// avatar del contacto, nombre, vista previa y hora. Tocar el aviso abre la
// conversación; la X lo descarta. Se desvanece solo a los pocos segundos,
// igual que la notificación de WhatsApp en la pantalla del teléfono.

import React, { useEffect, useRef } from "react";
import { Phone, X } from "lucide-react";
import { urlMediaConCache } from "../lib/download-media";

export type AvisoChat = {
  id: string;
  nombre: string;
  preview: string;
  fotoUrl?: string | null;
};

export default function NotificacionChat({
  aviso,
  onAbrir,
  onCerrar,
}: {
  aviso: AvisoChat | null;
  onAbrir: (aviso: AvisoChat) => void;
  onCerrar: () => void;
}) {
  // Cada aviso nuevo reinicia la cuenta atrás; al vencer se cierra solo.
  // onCerrar va en un ref para que el temporizador no se reinicie en cada
  // re-render del padre (solo cuando llega un aviso distinto).
  const cerrarRef = useRef(onCerrar);
  cerrarRef.current = onCerrar;
  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => cerrarRef.current(), 6000);
    return () => clearTimeout(t);
  }, [aviso]);

  if (!aviso) return null;

  return (
    <div
      className="wa-toast fixed inset-x-0 mx-auto z-[80] w-[min(94vw,400px)] top-[calc(0.5rem_+_var(--safe-area-inset-top))]"
      role="status"
    >
      <div
        className="flex items-center gap-3 rounded-2xl border border-wa-line bg-wa-deep/95 backdrop-blur-md px-3.5 py-3 shadow-2xl cursor-pointer"
        onClick={() => onAbrir(aviso)}
        title="Abrir la conversación"
      >
        <div className="w-11 h-11 rounded-full bg-wa-active flex items-center justify-center text-wa-mute font-bold overflow-hidden flex-shrink-0">
          {aviso.fotoUrl ? (
            <img src={urlMediaConCache(aviso.fotoUrl)} alt="" className="w-full h-full object-cover" />
          ) : aviso.nombre.startsWith("+") ? (
            <Phone className="w-5 h-5" />
          ) : (
            <span>{aviso.nombre.charAt(0).toUpperCase()}</span>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[14px] font-semibold text-wa-ink truncate">{aviso.nombre}</p>
            <span className="text-[10px] text-wa-green font-medium flex-shrink-0">ahora</span>
          </div>
          <p className="text-[12.5px] text-wa-mute leading-snug line-clamp-2">{aviso.preview}</p>
        </div>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onCerrar(); }}
          aria-label="Descartar aviso"
          className="p-1.5 rounded-full text-wa-mute hover:text-wa-ink hover:bg-wa-hover transition-colors flex-shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
