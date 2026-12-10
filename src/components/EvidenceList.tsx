import type { ReactNode } from "react";
import { formatBytes } from "@/lib/fileRules";
import { formatDate } from "@/lib/format";

export type EvidenceView = {
  id: string;
  status: "UPLOADING" | "AVAILABLE" | "DELETING" | "DELETED";
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  deletedAt: Date | null;
  uploadedBy: { name: string };
  // Solo los recibe la vista de administración.
  deletionReason?: string | null;
  deletedBy?: { name: string } | null;
};

const STATUS_NOTE = {
  UPLOADING: "Carga sin terminar",
  AVAILABLE: null,
  DELETING: "Eliminación pendiente: acceso bloqueado",
  DELETED: "Archivo eliminado",
} as const;

export function EvidenceList({
  files,
  renderActions,
}: {
  files: EvidenceView[];
  renderActions?: (file: EvidenceView) => ReactNode;
}) {
  if (files.length === 0) {
    return <p className="mt-2 text-sm text-muted-2">Sin archivos adjuntos.</p>;
  }
  return (
    <ul className="mt-2 space-y-2">
      {files.map((file) => (
        <li key={file.id} className="rounded-card border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-all font-medium">{file.originalName}</span>
            {file.status === "AVAILABLE" && (
              <a
                href={`/api/evidencias/${file.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent underline underline-offset-2"
              >
                {file.mimeType === "application/pdf" ? "Descargar" : "Ver"}
              </a>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-2">
            {formatBytes(file.sizeBytes)} · subido por {file.uploadedBy.name} el{" "}
            {formatDate(file.createdAt)}
          </p>
          {file.mimeType === "application/pdf" && file.status === "AVAILABLE" && (
            <p className="mt-1 text-xs text-muted">
              PDF no analizado por antivirus: ábrelo con precaución.
            </p>
          )}
          {STATUS_NOTE[file.status] && (
            <p className="mt-1 text-xs text-muted">
              {STATUS_NOTE[file.status]}
              {file.status === "DELETED" && file.deletedAt
                ? ` el ${formatDate(file.deletedAt)}`
                : ""}
              {file.status === "DELETED" && file.deletedBy ? ` por ${file.deletedBy.name}` : ""}
              {file.deletionReason ? ` · Motivo: ${file.deletionReason}` : ""}
            </p>
          )}
          {renderActions?.(file)}
        </li>
      ))}
    </ul>
  );
}
