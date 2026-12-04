"use client";

import React, { useState } from "react";
import { FileText, Download, FileArchive, FileSpreadsheet, FileCode, Paperclip, Loader2, ExternalLink } from "lucide-react";
import { downloadMedia, guessFilename } from "../lib/download-media";

export default function ChatFile({
  src,
  filename,
  isMe,
}: {
  src: string;
  filename?: string;
  isMe: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const name = filename || guessFilename(src, "archivo-adjunto");
  const ext = (name.split(".").pop() || "").toLowerCase();

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (busy || !src) return;
    setBusy(true);
    try {
      await downloadMedia(src, name);
    } catch {
      window.open(src, "_blank", "noopener,noreferrer");
    } finally {
      setBusy(false);
    }
  };

  const getIcon = () => {
    if (["pdf", "doc", "docx", "txt", "rtf"].includes(ext)) return <FileText className="w-5 h-5 flex-shrink-0" />;
    if (["xls", "xlsx", "csv"].includes(ext)) return <FileSpreadsheet className="w-5 h-5 flex-shrink-0" />;
    if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return <FileArchive className="w-5 h-5 flex-shrink-0" />;
    if (["json", "js", "ts", "html", "css", "xml"].includes(ext)) return <FileCode className="w-5 h-5 flex-shrink-0" />;
    return <Paperclip className="w-5 h-5 flex-shrink-0" />;
  };

  return (
    <div
      onClick={handleDownload}
      role="button"
      tabIndex={0}
      className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-all ${
        isMe
          ? "bg-wa-ink/10 hover:bg-wa-ink/20 border-wa-ink/20 text-wa-ink"
          : "bg-wa-deep hover:bg-wa-hover border-wa-line text-wa-ink"
      }`}
      title="Toca para abrir o descargar el archivo"
    >
      <div className={`p-2 rounded-lg flex items-center justify-center ${isMe ? "bg-wa-ink/20 text-wa-ink" : "bg-wa-green/15 text-wa-green border border-wa-green/30"}`}>
        {getIcon()}
      </div>
      <div className="flex-1 min-w-0 pr-1">
        <p className="text-xs font-semibold truncate leading-tight">{name}</p>
        <p className={`text-[10px] mt-0.5 uppercase font-medium ${isMe ? "text-wa-ink/70" : "text-wa-mute"}`}>
          {ext ? `Archivo .${ext}` : "Documento adjunto"}
        </p>
      </div>
      <button
        type="button"
        onClick={handleDownload}
        disabled={busy}
        aria-label="Descargar archivo"
        className={`p-1.5 rounded-lg transition-colors flex-shrink-0 ${
          isMe
            ? "bg-wa-ink/20 hover:bg-wa-ink/30 text-wa-ink"
            : "bg-wa-green hover:bg-wa-green/90 text-white"
        }`}
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
      </button>
    </div>
  );
}
