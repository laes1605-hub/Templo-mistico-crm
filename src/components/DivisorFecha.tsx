"use client";

import { etiquetaDia, fechaCompletaDia } from "../lib/tiempo-chat";

/**
 * Divisor de día del historial (estilo WhatsApp): una pastilla centrada con
 * la fecha, sin líneas ni iconos. La app lo dibuja solo cuando el mensaje
 * cambia de día respecto al anterior.
 *
 * Textos: "Hoy" · "Ayer" · "Lunes" (últimos 7 días) · "15 de septiembre" ·
 * "15 de septiembre de 2025". El tooltip lleva la fecha larga completa.
 */
export default function DivisorFecha({ fecha }: { fecha: string | number | Date | null | undefined }) {
  const etiqueta = etiquetaDia(fecha);
  const titulo = fechaCompletaDia(fecha);
  if (!etiqueta) return null;
  return (
    <div
      role="separator"
      aria-label={titulo || etiqueta}
      title={titulo || etiqueta}
      className="flex justify-center py-2 select-none"
    >
      <span className="rounded-lg bg-wa-deep px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-wa-mute shadow-sm">
        {etiqueta}
      </span>
    </div>
  );
}
