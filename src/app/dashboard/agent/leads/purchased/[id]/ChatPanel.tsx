"use client";

import {
  useActionState,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import {
  sendConversationTextMessageAction,
  listConversationMessagesAction,
  pollConversationAction,
  type SendConversationMessageState,
} from "../actions";
import { useConversationPolling } from "@/hooks/useConversationPolling";
import { useChatClosed } from "@/hooks/useChatClosed";
import { ChatClosedNotice } from "@/components/ChatClosedNotice";
import type { ChatClosedReason } from "@/lib/chatStatus";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { inputBase } from "@/components/ui/Field";
import { formatRelativeTime } from "@/lib/format";
import { submitKeepingValues } from "@/lib/submitKeepingValues";
import { CHAT_REVIEW_NOTICE } from "@/lib/chatNotice";
import { propertyShareText } from "@/lib/chatMessageText";

type MessagesPage = Awaited<ReturnType<typeof listConversationMessagesAction>>;
type ConversationMessage = MessagesPage["messages"][number];

const initialState: SendConversationMessageState = {};

// Si el agente ya borró o usó el saludo sugerido de este lead (se guarda en el
// navegador). Sin acceso al almacenamiento, se sugiere igual.
function suggestionWasDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function dismissSuggestion(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Nada que guardar.
  }
}

// Lo descartado no cambia durante la visita: no hace falta suscribirse a nada.
const noSubscription = () => () => {};

export function ChatPanel({
  leadPurchaseId,
  currentUserId,
  initialMessages,
  chatClosed,
  suggestedMessage = null,
}: {
  leadPurchaseId: string;
  currentUserId: string;
  initialMessages: ConversationMessage[] | null;
  // Por qué el chat no acepta mensajes (devolución pendiente, lead terminado) o
  // null si está abierto. El sondeo lo mantiene al día.
  chatClosed: ChatClosedReason | null;
  // Saludo para el primer mensaje: solo llega con la conversación vacía. Se escribe
  // en la barra; el agente lo envía, lo cambia o lo borra.
  suggestedMessage?: string | null;
}) {
  const [closed, setClosed] = useChatClosed(chatClosed);
  // initialMessages llega en orden descendente (igual que listMessagesPage);
  // se guarda ascendente desde el principio para que el polling solo anexe.
  const [polled, setMessages] = useState<ConversationMessage[]>(
    initialMessages ? [...initialMessages].reverse() : [],
  );
  // Si la página se vuelve a generar en el servidor (por ejemplo al enviar una
  // propiedad con «Enviar», que deja un mensaje en el chat), llegan mensajes en
  // `initialMessages` que el sondeo no entrega mientras el chat está vacío. Se
  // suman a los que ya se muestran, sin repetir ninguno.
  //
  // Si el servidor entrega otra vez un mensaje que el panel ya tenía, manda la
  // versión del servidor: por ejemplo, tras «Ver contacto» el nombre del comprador
  // pasa de «Luis M...» a completo sin recargar la página.
  const messages = useMemo(() => {
    if (!initialMessages) return polled;
    const fromServer = new Map(initialMessages.map((m) => [m.id, m]));
    const known = new Set(polled.map((m) => m.id));
    const extra = initialMessages.filter((m) => !known.has(m.id));
    const refreshed = polled.map((m) => fromServer.get(m.id) ?? m);
    return [...refreshed, ...extra].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
    );
  }, [polled, initialMessages]);
  const [state, formAction, pending] = useActionState(
    sendConversationTextMessageAction.bind(null, leadPurchaseId),
    initialState,
  );
  const wasPending = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [, startRefresh] = useTransition();
  // El saludo sugerido se escribe una sola vez: si el agente lo borra (o ya envió
  // algo), no vuelve a aparecer en este lead. `draft` es null mientras el agente no
  // toca la caja: entonces se muestra la sugerencia (si no la descartó antes).
  const suggestionKey = `pc-chat-sugerencia-${leadPurchaseId}`;
  const suggestionDismissed = useSyncExternalStore(
    noSubscription,
    () => suggestionWasDismissed(suggestionKey),
    () => false,
  );
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? (suggestionDismissed ? "" : (suggestedMessage ?? ""));

  // La caja crece con lo que se escribe, hasta un máximo.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, [value]);

  useEffect(() => {
    if (wasPending.current && !pending && !state.error) {
      setDraft("");
      dismissSuggestion(suggestionKey);
      textareaRef.current?.focus();
      startRefresh(async () => {
        const page = await listConversationMessagesAction(leadPurchaseId);
        setMessages([...page.messages].reverse());
      });
    }
    wasPending.current = pending;
  }, [pending, state, leadPurchaseId, suggestionKey]);

  // Polling (fase 1 de tiempo real): este panel siempre está expandido
  // (ver auditoría), así que el polling corre mientras la página esté
  // montada y la pestaña visible. Marca como leído en el mismo viaje.
  useConversationPolling({
    enabled: initialMessages !== null,
    poll: async () => {
      const last = messages[messages.length - 1];
      const after = last ? { createdAt: last.createdAt, id: last.id } : null;
      const result = await pollConversationAction(leadPurchaseId, after);
      setClosed(result.chatClosed);
      if (result.messages.length === 0) return;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const fresh = result.messages.filter((m) => !existingIds.has(m.id));
        if (fresh.length === 0) return prev;
        return [...prev, ...fresh];
      });
    },
  });

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  if (initialMessages === null) {
    return (
      <Card className="mt-6 p-6">
        <h2 className="font-semibold">Chat</h2>
        <p className="mt-2 text-sm text-muted-2">
          Todavía no hay una conversación disponible para este lead.
        </p>
      </Card>
    );
  }

  return (
    <Card className="mt-6 p-6">
      <h2 className="font-semibold">Chat</h2>
      <p className="mt-1 text-xs text-muted-2">{CHAT_REVIEW_NOTICE}</p>

      <div ref={listRef} className="mt-4 flex max-h-96 flex-col gap-3 overflow-y-auto">
        {messages.length === 0 ? (
          <p className="text-sm text-muted-2">
            {closed
              ? "No hay mensajes en esta conversación."
              : "Todavía no hay mensajes. Envía el primero para iniciar la conversación."}
          </p>
        ) : (
          messages.map((m) => {
            const isOwn = m.senderUserId === currentUserId;
            return (
              <div key={m.id} className={`flex ${isOwn ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[75%] rounded-card px-3.5 py-2.5 text-sm ${
                    isOwn
                      ? "bg-accent text-accent-foreground"
                      : "bg-surface-hover text-foreground"
                  }`}
                >
                  {!isOwn && (
                    <p className="text-xs font-medium opacity-70">{m.sender.name}</p>
                  )}
                  <p className="whitespace-pre-wrap break-words">
                    {m.type === "TEXT" ? m.body : propertyShareText(m.propertyShare?.property?.title)}
                  </p>
                  <p
                    className={`mt-1 text-[11px] ${
                      isOwn ? "text-accent-foreground/70" : "text-muted-2"
                    }`}
                  >
                    {formatRelativeTime(m.createdAt)}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {closed ? (
        <ChatClosedNotice reason={closed} className="mt-4" />
      ) : (
        <>
          <form
            ref={formRef}
            action={formAction}
            onSubmit={submitKeepingValues(formAction)}
            className="mt-4 flex items-start gap-2"
          >
            <textarea
              ref={textareaRef}
              name="body"
              value={value}
              onChange={(e) => {
                setDraft(e.target.value);
                if (e.target.value.trim() === "") dismissSuggestion(suggestionKey);
              }}
              onKeyDown={(e) => {
                // Enter envía; Shift+Enter hace un salto de línea.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  formRef.current?.requestSubmit();
                }
              }}
              placeholder="Escribe un mensaje..."
              required
              rows={1}
              maxLength={2000}
              disabled={pending}
              className={`${inputBase} max-h-40 resize-none overflow-y-auto`}
            />
            <Button type="submit" disabled={pending}>
              {pending ? "Enviando..." : "Enviar"}
            </Button>
          </form>
          {state.error && <p className="mt-2 text-sm text-danger">{state.error}</p>}
        </>
      )}
    </Card>
  );
}
