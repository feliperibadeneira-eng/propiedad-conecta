"use client";

import { useState } from "react";
import type { ChatClosedReason } from "@/lib/chatStatus";

// Estado «chat cerrado» de un panel de conversación.
//
// El servidor manda el valor inicial al generar la página. El sondeo lo va
// actualizando mientras el panel está abierto (así la otra parte ve el cierre, o
// la reapertura, sin recargar). Y si la página se vuelve a generar en el servidor
// con otro valor (por ejemplo, el agente acaba de pedir la devolución), el panel
// lo adopta en vez de quedarse con el que tenía.
export function useChatClosed(fromServer: ChatClosedReason | null) {
  const [closed, setClosed] = useState<ChatClosedReason | null>(fromServer);
  const [lastFromServer, setLastFromServer] = useState<ChatClosedReason | null>(fromServer);
  if (lastFromServer !== fromServer) {
    setLastFromServer(fromServer);
    setClosed(fromServer);
  }
  return [closed, setClosed] as const;
}
