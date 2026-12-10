// La regla de cuándo se puede pedir una devolución NO cambió: estas pruebas la
// comparan, caso por caso, con la implementación anterior (copiada aquí como
// referencia), y comprueban que cada bloqueo explica su causa.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LeadPurchaseStatus, RefundRequestCategory } from "@/generated/prisma/enums";
import { MODIFIABLE_BY_LEGACY_ACTIONS } from "@/lib/services/constants";
import { LEAD_PURCHASE_STATUS_LABELS } from "@/lib/enums";
import { formatDateTime } from "@/lib/format";
import { refundBlock, refundBlockMessage, refundWaitEndsAt } from "./refundEligibility";

type State = { status: LeadPurchaseStatus; contactedAt: Date | null; externalContactRevealedAt: Date | null };

// Implementación anterior de isEligibleForRefundCategory, tal cual, con `now` explícito.
function previousRule(category: RefundRequestCategory, purchase: State, hours: number, now: Date): boolean {
  if (category !== "PLATFORM_ERROR" && purchase.externalContactRevealedAt !== null) return false;
  if (category === "NO_RESPONSE") {
    if (purchase.status !== "CONTACTED") return false;
    if (!purchase.contactedAt) return false;
    const elapsedHours = (now.getTime() - purchase.contactedAt.getTime()) / (1000 * 60 * 60);
    return elapsedHours >= hours;
  }
  return MODIFIABLE_BY_LEGACY_ACTIONS.includes(purchase.status);
}

const NOW = new Date("2026-12-10T15:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000);

test("la regla no cambió: coincide con la anterior en todas las combinaciones", () => {
  const categories: RefundRequestCategory[] = ["NO_RESPONSE", "LEAD_QUALITY", "PLATFORM_ERROR"];
  const statuses = Object.keys(LEAD_PURCHASE_STATUS_LABELS) as LeadPurchaseStatus[];
  const contactedOptions = [null, hoursAgo(100), hoursAgo(49), hoursAgo(48), hoursAgo(47.99), hoursAgo(1)];
  const revealedOptions = [null, hoursAgo(5)];
  let compared = 0;
  for (const category of categories) {
    for (const status of statuses) {
      for (const contactedAt of contactedOptions) {
        for (const externalContactRevealedAt of revealedOptions) {
          for (const hours of [48, 24, 72]) {
            const purchase = { status, contactedAt, externalContactRevealedAt };
            assert.equal(
              refundBlock(category, purchase, hours, NOW) === null,
              previousRule(category, purchase, hours, NOW),
              `${category} ${status} contactedAt=${contactedAt?.toISOString()} revealed=${!!externalContactRevealedAt} ${hours}h`,
            );
            compared++;
          }
        }
      }
    }
  }
  assert.equal(compared, 3 * statuses.length * 6 * 2 * 3);
});

test("cada bloqueo dice la causa que corresponde", () => {
  const base: State = { status: "CONTACTED", contactedAt: hoursAgo(10), externalContactRevealedAt: null };

  assert.deepEqual(refundBlock("NO_RESPONSE", { ...base, externalContactRevealedAt: hoursAgo(1) }, 48, NOW), {
    code: "OWN_CONTACT_SHARED",
  });
  assert.equal(refundBlock("PLATFORM_ERROR", { ...base, externalContactRevealedAt: hoursAgo(1) }, 48, NOW), null);

  assert.deepEqual(refundBlock("NO_RESPONSE", { ...base, status: "PURCHASED", contactedAt: null }, 48, NOW), {
    code: "NOT_CONTACTED_YET",
  });
  assert.deepEqual(refundBlock("NO_RESPONSE", { ...base, status: "RESPONDED" }, 48, NOW), { code: "BUYER_CONFIRMED" });
  assert.deepEqual(refundBlock("NO_RESPONSE", { ...base, status: "APPOINTMENT_SCHEDULED" }, 48, NOW), {
    code: "STATUS_NOT_CONTACTED",
    status: "APPOINTMENT_SCHEDULED",
  });
  assert.deepEqual(refundBlock("NO_RESPONSE", { ...base, contactedAt: null }, 48, NOW), { code: "NO_CONTACT_DATE" });

  const wait = refundBlock("NO_RESPONSE", base, 48, NOW);
  assert.equal(wait?.code, "WAIT");
  if (wait?.code === "WAIT") {
    assert.equal(wait.hours, 48);
    assert.equal(wait.eligibleAt.toISOString(), hoursAgo(10 - 48).toISOString(), "contactedAt + 48 h");
  }

  assert.deepEqual(refundBlock("LEAD_QUALITY", { ...base, status: "RELEASED" }, 48, NOW), {
    code: "NOT_ACTIVE",
    status: "RELEASED",
  });
  assert.equal(refundBlock("LEAD_QUALITY", { ...base, status: "PURCHASED", contactedAt: null }, 48, NOW), null);
});

test("el mensaje explica la causa y, si solo falta tiempo, desde cuándo se podrá pedir", () => {
  const contactedAt = hoursAgo(10);
  const wait = refundBlock("NO_RESPONSE", { status: "CONTACTED", contactedAt, externalContactRevealedAt: null }, 48, NOW);
  assert.ok(wait);
  const text = refundBlockMessage(wait, "NO_RESPONSE");
  assert.match(text, /Todavía no pasaron las 48 horas/);
  assert.ok(text.includes(formatDateTime(refundWaitEndsAt(contactedAt, 48))), "incluye la fecha y hora desde la que se podrá");

  assert.match(refundBlockMessage({ code: "NOT_CONTACTED_YET" }, "NO_RESPONSE"), /Primero escríbele al comprador por el chat/);
  assert.match(refundBlockMessage({ code: "BUYER_CONFIRMED" }, "NO_RESPONSE"), /Respondió/);
  assert.match(
    refundBlockMessage({ code: "STATUS_NOT_CONTACTED", status: "APPOINTMENT_SCHEDULED" }, "NO_RESPONSE"),
    /«Contactada».*«Cita agendada»/,
  );
  const own = refundBlockMessage({ code: "OWN_CONTACT_SHARED" }, "LEAD_QUALITY");
  assert.match(own, /compartiste tu contacto/);
  assert.match(own, /Error de la plataforma/, "indica la categoría que sigue disponible");
  assert.match(refundBlockMessage({ code: "NOT_ACTIVE", status: "RELEASED" }, "LEAD_QUALITY"), /«Liberado»/);
  assert.match(refundBlockMessage({ code: "NO_CONTACT_DATE" }, "NO_RESPONSE"), /No consta la fecha/);
});

test("los mensajes no dejan resto del voseo ni mezclan causas", () => {
  const all = [
    refundBlockMessage({ code: "OWN_CONTACT_SHARED" }, "NO_RESPONSE"),
    refundBlockMessage({ code: "NOT_CONTACTED_YET" }, "NO_RESPONSE"),
    refundBlockMessage({ code: "BUYER_CONFIRMED" }, "NO_RESPONSE"),
    refundBlockMessage({ code: "NO_CONTACT_DATE" }, "NO_RESPONSE"),
    refundBlockMessage({ code: "WAIT", eligibleAt: NOW, hours: 48 }, "NO_RESPONSE"),
    refundBlockMessage({ code: "NOT_ACTIVE", status: "CLOSED" }, "LEAD_QUALITY"),
  ];
  for (const text of all) {
    assert.doesNotMatch(text, /\b(elegí|seleccioná|marcá|contanos)\b/i);
    // Ya no es un texto con tres causas posibles.
    assert.doesNotMatch(text, / o este lead no está en un estado/);
  }
});
