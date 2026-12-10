import { Lock } from "lucide-react";
import { CHAT_CLOSED_TEXT, type ChatClosedReason } from "@/lib/chatStatus";

// Aviso que reemplaza la caja de escritura cuando el chat está cerrado. Lo usan
// el panel del agente y el del comprador, con el mismo texto que el servidor
// devuelve si alguien intenta enviar igualmente.
export function ChatClosedNotice({
  reason,
  className = "",
}: {
  reason: ChatClosedReason;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-control border border-border bg-surface-hover p-3 text-sm text-muted ${className}`}
    >
      <Lock size={16} className="mt-0.5 shrink-0 text-muted-2" aria-hidden="true" />
      <p>{CHAT_CLOSED_TEXT[reason]}</p>
    </div>
  );
}
