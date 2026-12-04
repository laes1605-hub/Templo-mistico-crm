"use client";

// ===================== CARPETAS DE CHATS (panel lateral) =====================
// Las subcategorías de la bandeja (Nuevo Lead, Por leer, En seguimiento, cada
// etapa del pipeline, Spam y Archivados) viven en una columna vertical al lado
// de la lista de chats — ya no en un carrusel flotante arriba.
//
//  · En pantallas grandes (lg+) la columna puede mostrarse completa (icono +
//    nombre + contador) o contraída a solo iconos; la preferencia se guarda.
//  · En pantallas chicas siempre hay un riel de iconos al lado de la lista;
//    el botón de expandir abre un cajón superpuesto con los nombres.
//
// Los colores de cada etapa siguen siendo los del pipeline (clases border-*
// que aquí se reutilizan como text-*), así el panel respeta el tema del CRM.

import React, { useEffect, useRef, useState } from "react";
import {
  MessageSquare, MailOpen, BellRing, Ban, Archive, Tag, UserPlus, FileText,
  MessagesSquare, CheckCircle2, Sparkles, CheckCheck, AlertTriangle,
  ChevronsLeft, ChevronsRight, X, ArchiveRestore,
} from "lucide-react";

// Claves de las subcategorías especiales (las etapas usan su propia clave).
export const CAT_TODOS = "__todos__";
export const CAT_POR_LEER = "__por_leer__";
export const CAT_EN_SEGUIMIENTO = "__en_seguimiento__";
export const CAT_ARCHIVADOS = "__archivados__";

const CLAVE_PANEL_KEY = "tm_cats_panel";

// Icono por etapa conocida del pipeline; las etapas creadas a mano caen en Tag.
const ICONO_ETAPA: Record<string, any> = {
  nuevo_lead: UserPlus,
  datos: FileText,
  en_consulta: MessagesSquare,
  consulta_hecha: CheckCircle2,
  trabajo_proceso: Sparkles,
  trabajo_completado: CheckCheck,
  vencidos: AlertTriangle,
};

type Etapa = {
  id?: string;
  clave: string;
  nombre: string;
  orden?: number;
  color?: string;
  cuenta_responsable?: string;
  es_spam?: boolean;
  es_archivado?: boolean;
};

type Item = {
  clave: string;
  nombre: string;
  icono: any;
  /** Clase de color del icono (text-*) o "" para el tono neutro. */
  tono: string;
  conteo: number;
  /** El contador se pinta como badge verde (mensajes sin leer). */
  badgeVerde?: boolean;
  titulo?: string;
};

export default function PanelCategorias({
  etapas,
  categoriaActiva,
  conteosPorEtapa,
  totalTodos,
  totalPorLeer,
  totalSeguimiento,
  totalSpam,
  totalArchivados,
  busquedaActiva,
  chatAbierto,
  onSelect,
  onArchivarInactivos,
}: {
  etapas: Etapa[];
  categoriaActiva: string;
  conteosPorEtapa: Record<string, number>;
  totalTodos: number;
  totalPorLeer: number;
  totalSeguimiento: number;
  totalSpam: number;
  totalArchivados: number;
  busquedaActiva: boolean;
  chatAbierto: boolean;
  onSelect: (clave: string) => void;
  onArchivarInactivos: () => void;
}) {
  // Expandir/contraer la columna en pantallas grandes (se recuerda).
  const [expandido, setExpandido] = useState(true);
  // Cajón superpuesto con nombres en pantallas chicas (transitorio).
  const [cajonMovil, setCajonMovil] = useState(false);
  const raizRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setExpandido(localStorage.getItem(CLAVE_PANEL_KEY) !== "rail");
    } catch {}
  }, []);

  // La carpeta activa siempre queda a la vista del panel (también cuando la
  // bandeja cambia de carpeta sin tocar el panel: p. ej. al abrir un resultado
  // del buscador global que vive en otra etapa).
  useEffect(() => {
    const raiz = raizRef.current;
    if (!raiz) return;
    const t = setTimeout(() => {
      raiz.querySelectorAll<HTMLElement>("[data-cat]").forEach((el) => {
        if (el.dataset.cat === categoriaActiva && el.offsetParent !== null) {
          el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      });
    }, 60);
    return () => clearTimeout(t);
  }, [categoriaActiva, chatAbierto, expandido, cajonMovil]);

  function alternarPanel() {
    // En pantallas chicas el botón abre el cajón con nombres; en grandes
    // expande o contrae la columna y guarda la preferencia.
    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      setCajonMovil(true);
      return;
    }
    setExpandido((v) => {
      try { localStorage.setItem(CLAVE_PANEL_KEY, v ? "rail" : "abierto"); } catch {}
      return !v;
    });
  }

  function elegir(clave: string) {
    setCajonMovil(false);
    onSelect(clave);
  }

  const etapasOrdenadas = (etapas || [])
    .filter((e) => !e.es_spam && !e.es_archivado)
    .sort((a, b) => (Number(a.orden) || 0) - (Number(b.orden) || 0));

  const itemsBandeja: Item[] = [
    {
      clave: CAT_TODOS,
      nombre: "Todos",
      icono: MessageSquare,
      tono: "",
      conteo: totalTodos,
      titulo: "Todos los chats activos, sin importar la etapa",
    },
    {
      clave: CAT_POR_LEER,
      nombre: "Por leer",
      icono: MailOpen,
      tono: "",
      conteo: totalPorLeer,
      badgeVerde: true,
      titulo: `Chats con mensajes pendientes por leer (${totalPorLeer})`,
    },
    {
      clave: CAT_EN_SEGUIMIENTO,
      nombre: "En seguimiento",
      icono: BellRing,
      tono: "",
      conteo: totalSeguimiento,
      titulo: `Clientes en seguimiento diario pendientes para hoy (${totalSeguimiento}). Se renueva cada día a las 8:00 AM.`,
    },
  ];

  const itemsEtapas: Item[] = etapasOrdenadas.map((e) => ({
    clave: e.clave,
    nombre: e.nombre,
    icono: ICONO_ETAPA[e.clave] || Tag,
    tono: (e.color || "").replace("border-", "text-"),
    conteo: conteosPorEtapa[e.clave] || 0,
    titulo: `Etapa "${e.nombre}" • Cuenta: ${e.cuenta_responsable === "meta_business" ? "WhatsApp API" : "WhatsApp Personal"}`,
  }));

  const itemsOtros: Item[] = [
    {
      clave: "spam",
      nombre: "Spam",
      icono: Ban,
      tono: "",
      conteo: totalSpam,
      titulo: `Chats marcados como spam (${totalSpam})`,
    },
    {
      clave: CAT_ARCHIVADOS,
      nombre: "Archivados",
      icono: Archive,
      tono: "",
      conteo: totalArchivados,
      titulo: `Conversaciones archivadas (${totalArchivados})`,
    },
  ];

  // ---------- Piezas de render ----------

  const etiquetaSeccion = (texto: string) => (
    <p className="px-3 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-wa-mute/80 select-none">
      {texto}
    </p>
  );

  const filaCompleta = (item: Item) => {
    const activa = categoriaActiva === item.clave;
    const Icono = item.icono;
    return (
      <button
        key={item.clave}
        type="button"
        data-cat={item.clave}
        onClick={() => elegir(item.clave)}
        title={item.titulo || item.nombre}
        className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-[13px] transition-colors ${
          activa ? "bg-wa-active text-wa-ink font-semibold" : "text-wa-mute hover:bg-wa-hover hover:text-wa-ink"
        }`}
      >
        <Icono className={`w-4 h-4 flex-shrink-0 ${activa ? "text-wa-green" : item.tono || "text-wa-mute"}`} />
        <span className="flex-1 min-w-0 truncate">{item.nombre}</span>
        {item.badgeVerde && item.conteo > 0 ? (
          <span className="flex-shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-wa-green text-wa-badge-ink text-[11px] font-bold flex items-center justify-center">
            {item.conteo > 99 ? "99+" : item.conteo}
          </span>
        ) : (
          <span className={`flex-shrink-0 text-[11px] tabular-nums ${activa ? "text-wa-ink" : "text-wa-mute/80"}`}>
            {item.conteo}
          </span>
        )}
      </button>
    );
  };

  const filaRiel = (item: Item) => {
    const activa = categoriaActiva === item.clave;
    const Icono = item.icono;
    return (
      <button
        key={item.clave}
        type="button"
        data-cat={item.clave}
        onClick={() => elegir(item.clave)}
        title={item.titulo || item.nombre}
        aria-label={item.nombre}
        className={`relative w-11 h-11 mx-auto flex items-center justify-center rounded-xl transition-colors ${
          activa ? "bg-wa-active text-wa-green" : "text-wa-mute hover:bg-wa-hover hover:text-wa-ink"
        }`}
      >
        <Icono className={`w-[18px] h-[18px] ${activa ? "" : item.tono || ""}`} />
        {item.conteo > 0 && (
          <span
            className={`absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center ${
              item.badgeVerde ? "bg-wa-green text-wa-badge-ink" : "bg-wa-deep text-wa-mute"
            }`}
          >
            {item.conteo > 99 ? "99+" : item.conteo}
          </span>
        )}
      </button>
    );
  };

  const listaCompleta = (
    <nav className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 space-y-0.5">
      {etiquetaSeccion("Bandeja")}
      {itemsBandeja.map(filaCompleta)}
      {itemsEtapas.length > 0 && etiquetaSeccion("Etapas")}
      {itemsEtapas.map(filaCompleta)}
      {etiquetaSeccion("Otros")}
      {itemsOtros.map(filaCompleta)}
    </nav>
  );

  const listaRiel = (
    <nav className="flex-1 min-h-0 overflow-y-auto py-2 space-y-1">
      {itemsBandeja.map(filaRiel)}
      <div className="mx-3 my-1.5 h-px bg-wa-line" />
      {itemsEtapas.map(filaRiel)}
      <div className="mx-3 my-1.5 h-px bg-wa-line" />
      {itemsOtros.map(filaRiel)}
    </nav>
  );

  const botonArchivar = (compacto: boolean) => (
    <button
      type="button"
      onClick={onArchivarInactivos}
      title="Archivar chats sin actividad de más de 7 días"
      className={`flex items-center gap-2 text-wa-mute hover:text-wa-ink hover:bg-wa-hover rounded-lg transition-colors text-[11px] ${
        compacto ? "w-11 h-10 mx-auto justify-center" : "w-full px-3 py-2"
      }`}
    >
      <ArchiveRestore className="w-4 h-4 flex-shrink-0" />
      {!compacto && <span className="truncate">Archivar inactivos (+7 d)</span>}
    </button>
  );

  return (
    <div
      ref={raizRef}
      className={`flex-shrink-0 flex-col border-r border-wa-line bg-wa-panel w-[60px] ${
        expandido ? "lg:w-52" : "lg:w-[64px]"
      } ${chatAbierto ? "hidden md:flex" : "flex"} ${busquedaActiva ? "opacity-70" : ""}`}
    >
      {/* Cabecera del panel: expandir/contraer */}
      <div className={`flex items-center flex-shrink-0 pt-3 pb-1 ${expandido ? "lg:justify-between lg:px-3 justify-center" : "justify-center"}`}>
        <span className={`text-[11px] font-bold uppercase tracking-wider text-wa-mute select-none ${expandido ? "hidden lg:inline" : "hidden"}`}>
          Carpetas
        </span>
        <button
          type="button"
          onClick={alternarPanel}
          title={expandido ? "Contraer carpetas (dejar solo iconos)" : "Ver carpetas con nombres"}
          aria-label={expandido ? "Contraer carpetas" : "Expandir carpetas"}
          className="p-1.5 rounded-lg text-wa-mute hover:text-wa-ink hover:bg-wa-hover transition-colors"
        >
          {/* En grande: contraer/expandir la columna. En chico: abrir el cajón. */}
          <span className={expandido ? "hidden lg:inline" : "hidden"}>
            <ChevronsLeft className="w-4 h-4" />
          </span>
          <span className={expandido ? "lg:hidden" : ""}>
            <ChevronsRight className="w-4 h-4" />
          </span>
        </button>
      </div>

      {/* Columna completa solo en lg+ cuando está expandida */}
      {expandido && <div className="hidden lg:flex flex-col flex-1 min-h-0">{listaCompleta}{botonArchivar(false)}</div>}
      {/* Riel de iconos: siempre en <lg; en lg+ solo cuando está contraído */}
      <div className={`flex flex-col flex-1 min-h-0 ${expandido ? "lg:hidden" : ""}`}>
        {listaRiel}
        {botonArchivar(true)}
      </div>

      {/* Cajón con nombres en pantallas chicas (superpuesto, con velo) */}
      {cajonMovil && (
        <>
          <div
            className="absolute inset-0 z-30 bg-black/50 lg:hidden"
            onClick={() => setCajonMovil(false)}
            aria-hidden="true"
          />
          <div className="absolute inset-y-0 left-0 z-40 w-64 max-w-[80vw] flex flex-col bg-wa-panel border-r border-wa-line shadow-2xl lg:hidden">
            <div className="flex items-center justify-between px-3 pt-3 pb-1 flex-shrink-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-wa-mute select-none">Carpetas</span>
              <button
                type="button"
                onClick={() => setCajonMovil(false)}
                aria-label="Cerrar carpetas"
                className="p-1.5 rounded-lg text-wa-mute hover:text-wa-ink hover:bg-wa-hover transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {listaCompleta}
            {botonArchivar(false)}
          </div>
        </>
      )}
    </div>
  );
}
