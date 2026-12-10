"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import {
  acceptAttribute,
  formatBytes,
  EVIDENCE_MAX_FILE_BYTES,
  EVIDENCE_MAX_FILES,
  EVIDENCE_MAX_TOTAL_BYTES,
  EVIDENCE_TYPES,
} from "@/lib/fileRules";

// Los archivos elegidos se muestran y se pueden quitar antes de enviarlos.
// Estas comprobaciones solo orientan: el servidor valida todo de nuevo.
export function EvidenceUploader({
  refundRequestId,
  usedFiles,
  usedBytes,
}: {
  refundRequestId: string;
  usedFiles: number;
  usedBytes: number;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const remaining = EVIDENCE_MAX_FILES - usedFiles;
  if (remaining <= 0) {
    return (
      <p className="mt-3 text-sm text-muted-2">
        Alcanzaste el máximo de {EVIDENCE_MAX_FILES} archivos.
      </p>
    );
  }

  function add(files: FileList | null) {
    const next = [...selected, ...Array.from(files ?? [])];
    if (inputRef.current) inputRef.current.value = "";
    const total = usedBytes + next.reduce((sum, f) => sum + f.size, 0);
    if (next.length > remaining) {
      return setError(`Puedes adjuntar ${remaining} archivo(s) más.`);
    }
    if (next.some((f) => f.size > EVIDENCE_MAX_FILE_BYTES)) {
      return setError("Cada archivo puede pesar como máximo 10MB.");
    }
    if (total > EVIDENCE_MAX_TOTAL_BYTES) {
      return setError("Los archivos de este caso no pueden superar 25MB en total.");
    }
    setError(null);
    setSelected(next);
  }

  async function send() {
    setSending(true);
    setError(null);
    const pending = [...selected];
    try {
      while (pending.length > 0) {
        const body = new FormData();
        body.set("refundRequestId", refundRequestId);
        body.set("file", pending[0]);
        const response = await fetch("/api/evidencias", { method: "POST", body });
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          setError(`${pending[0].name}: ${data?.error ?? "no se pudo subir."}`);
          break;
        }
        pending.shift();
      }
    } catch {
      setError("No se pudo conectar. Intenta de nuevo.");
    } finally {
      setSelected(pending);
      setSending(false);
      router.refresh();
    }
  }

  return (
    <div className="mt-3">
      <label className="block text-sm">
        <span className="mb-1.5 block font-medium">Adjuntar archivos</span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={acceptAttribute(EVIDENCE_TYPES)}
          disabled={sending}
          onChange={(e) => add(e.target.files)}
          className="block w-full text-sm text-muted file:mr-3 file:rounded-control file:border-0 file:bg-surface-hover file:px-3.5 file:py-2 file:text-sm file:font-medium file:text-foreground"
        />
      </label>
      <p className="mt-1 text-xs text-muted-2">
        JPEG, PNG, WebP o PDF. Máximo 10MB por archivo y {EVIDENCE_MAX_FILES} archivos por
        solicitud; 25MB en total para este lead.
      </p>
      {selected.length > 0 && (
        <>
          <ul className="mt-2 space-y-1">
            {selected.map((file, i) => (
              <li key={`${file.name}-${i}`} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 break-all">
                  {file.name} · {formatBytes(file.size)}
                </span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => setSelected(selected.filter((_, j) => j !== i))}
                  className="text-danger underline underline-offset-2"
                >
                  Quitar
                </button>
              </li>
            ))}
          </ul>
          <Button type="button" size="sm" className="mt-2" disabled={sending} onClick={send}>
            {sending ? "Subiendo..." : "Subir archivos"}
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
