// Línea de tiempo de un caso de devolución para el administrador: qué pasó y en
// qué orden entre la compra, el chat y el contacto, con los datos que ayudan a
// decidir (cuánto tardó el comprador, si el agente vio el contacto antes o
// después de escribir, etc.).
//
// Función pura: recibe hechos ya leídos (fechas y conteos) y devuelve eventos y
// frases. No lee la base de datos, no escribe nada y no hace ningún juicio: solo
// describe. Las fechas se muestran en hora de Ecuador (formatDateTime).
import type { ContactMethod, RefundRequestCategory } from "@/generated/prisma/enums";
import { CONTACT_METHOD_LABELS, REFUND_CATEGORY_LABELS } from "@/lib/enums";
import { formatDateTime } from "@/lib/format";

export type TimelineReveal = {
  direction: "BUYER_TO_AGENT" | "AGENT_TO_BUYER";
  method: ContactMethod;
  revealedAt: Date;
};

export type CaseTimelineInput = {
  purchasedAt: Date;
  // Las compras anteriores a «Ver contacto» mostraban el contacto desde la compra
  // y no dejan registro de cuándo lo usó el agente.
  contactVisibleFromPurchase: boolean;
  // Cuando el lead pasó a «Contactada»: con su primer mensaje (en compras antiguas,
  // cuando el agente pulsó el botón «Contacté al lead», que ya no existe).
  contactedAt: Date | null;
  refundRequestedAt: Date;
  refundCategory: RefundRequestCategory;
  // Mensajes del agente: cuántos, el primero y la primera vez que el comprador
  // los marcó como leídos (readAt: abrió la conversación).
  agentMessages: { count: number; first: Date | null; firstReadByBuyer: Date | null };
  buyerMessages: { count: number; first: Date | null };
  reveals: TimelineReveal[];
};

export type TimelineEvent = { at: Date; key: string; label: string };

export type CaseTimeline = {
  events: TimelineEvent[];
  findings: string[];
};

// Orden fijo cuando dos hechos tienen la misma fecha.
const EVENT_ORDER = [
  "purchased",
  "contacted-mark",
  "agent-first-message",
  "buyer-first-read",
  "buyer-first-message",
  "agent-saw-contact",
  "agent-shared-own-contact",
  "refund-requested",
] as const;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// «5 min», «5 h 12 min», «59 h», «3 días 8 h». Siempre una duración positiva.
export function formatElapsed(ms: number): string {
  const abs = Math.abs(ms);
  if (abs < MINUTE) return "menos de 1 minuto";
  if (abs < HOUR) return `${Math.floor(abs / MINUTE)} min`;
  // Hasta 72 h se muestran horas: la regla de espera se mide en horas.
  if (abs < 72 * HOUR) {
    const hours = Math.floor(abs / HOUR);
    const minutes = Math.floor((abs % HOUR) / MINUTE);
    return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
  }
  const days = Math.floor(abs / DAY);
  const hours = Math.floor((abs % DAY) / HOUR);
  return hours === 0 ? `${days} días` : `${days} días ${hours} h`;
}

function methodsText(reveals: TimelineReveal[]): string {
  const labels = [...new Set(reveals.map((r) => CONTACT_METHOD_LABELS[r.method]))];
  return labels.join(", ");
}

function earliest(reveals: TimelineReveal[]): Date | null {
  if (reveals.length === 0) return null;
  return new Date(Math.min(...reveals.map((r) => r.revealedAt.getTime())));
}

export function buildCaseTimeline(input: CaseTimelineInput): CaseTimeline {
  const seen = input.reveals.filter((r) => r.direction === "BUYER_TO_AGENT");
  const shared = input.reveals.filter((r) => r.direction === "AGENT_TO_BUYER");
  const seenAt = earliest(seen);
  const sharedAt = earliest(shared);
  const { agentMessages: agent, buyerMessages: buyer } = input;

  const events: TimelineEvent[] = [
    { at: input.purchasedAt, key: "purchased", label: "Compra del lead" },
  ];
  if (input.contactedAt) {
    events.push({ at: input.contactedAt, key: "contacted-mark", label: "El lead pasó a «Contactada»" });
  }
  if (agent.first) {
    events.push({ at: agent.first, key: "agent-first-message", label: "Primer mensaje del agente en el chat" });
  }
  if (agent.firstReadByBuyer) {
    events.push({
      at: agent.firstReadByBuyer,
      key: "buyer-first-read",
      label: "El comprador abrió la conversación por primera vez",
    });
  }
  if (buyer.first) {
    events.push({ at: buyer.first, key: "buyer-first-message", label: "Primer mensaje del comprador en el chat" });
  }
  if (seenAt) {
    events.push({
      at: seenAt,
      key: "agent-saw-contact",
      label: `El agente vio el contacto del comprador (${methodsText(seen)})`,
    });
  }
  if (sharedAt) {
    events.push({
      at: sharedAt,
      key: "agent-shared-own-contact",
      label: `El agente compartió su contacto con el comprador (${methodsText(shared)})`,
    });
  }
  events.push({
    at: input.refundRequestedAt,
    key: "refund-requested",
    label: `Se solicitó la devolución («${REFUND_CATEGORY_LABELS[input.refundCategory]}»)`,
  });
  events.sort(
    (a, b) =>
      a.at.getTime() - b.at.getTime() ||
      EVENT_ORDER.indexOf(a.key as (typeof EVENT_ORDER)[number]) -
        EVENT_ORDER.indexOf(b.key as (typeof EVENT_ORDER)[number]),
  );

  const findings: string[] = [];

  // Agente y chat.
  if (agent.first) {
    findings.push(
      `Pasaron ${formatElapsed(input.refundRequestedAt.getTime() - agent.first.getTime())} entre el primer mensaje del agente y la solicitud de devolución.`,
    );
  } else {
    findings.push("El agente no escribió nunca en el chat.");
  }

  // Comprador.
  const messagesWord = (n: number) => (n === 1 ? "1 mensaje" : `${n} mensajes`);
  if (buyer.count === 0 || !buyer.first) {
    findings.push("El comprador no escribió ningún mensaje.");
  } else if (!agent.first) {
    findings.push(`El comprador escribió ${messagesWord(buyer.count)} y el agente ninguno.`);
  } else if (buyer.first.getTime() >= agent.first.getTime()) {
    findings.push(
      `El comprador escribió su primer mensaje ${formatElapsed(buyer.first.getTime() - agent.first.getTime())} después del primer mensaje del agente (${messagesWord(buyer.count)} en total).`,
    );
  } else {
    findings.push(`El comprador escribió antes que el agente (${messagesWord(buyer.count)} en total).`);
  }

  // Lectura.
  if (agent.count > 0 && agent.first) {
    if (agent.firstReadByBuyer) {
      findings.push(
        `El comprador abrió la conversación ${formatElapsed(agent.firstReadByBuyer.getTime() - agent.first.getTime())} después del primer mensaje del agente.`,
      );
    } else {
      findings.push("El comprador no abrió la conversación: ningún mensaje del agente figura como leído.");
    }
  }

  // Contacto del comprador visto por el agente.
  if (seenAt) {
    const when = formatDateTime(seenAt);
    let relation: string;
    if (!agent.first) relation = ", sin haber escrito nunca en el chat";
    else if (seenAt.getTime() < agent.first.getTime()) relation = ", antes de escribir en el chat";
    else relation = `, ${formatElapsed(seenAt.getTime() - agent.first.getTime())} después de su primer mensaje`;
    const buyerAnswered = buyer.first !== null && buyer.first.getTime() <= seenAt.getTime();
    findings.push(
      `El agente vio el contacto del comprador el ${when}${relation} (${
        buyerAnswered ? "el comprador ya había escrito" : "el comprador todavía no había escrito"
      }).`,
    );
  } else if (input.contactVisibleFromPurchase) {
    findings.push(
      "Esta compra es anterior a «Ver contacto»: el agente veía el contacto del comprador desde la compra y no queda registro de cuándo lo usó.",
    );
  } else {
    findings.push("El agente no vio el contacto del comprador.");
  }

  if (sharedAt) {
    findings.push(`El agente compartió su propio contacto con el comprador el ${formatDateTime(sharedAt)}.`);
  }

  return { events, findings };
}
