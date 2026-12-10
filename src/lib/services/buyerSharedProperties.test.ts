// Qué ve el comprador de una propiedad compartida: la de hoy, o la versión que
// se compartió cuando el lead ya tiene una devolución solicitada. Pruebas de la
// función pura (sin base de datos).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma } from "@/generated/prisma/client";
import { buildPropertySnapshot, snapshotForStorage } from "@/lib/propertySnapshot";
import { BUYER_PROPERTY_SELECT, viewShareForBuyer, type BuyerShareRow } from "./buyerSharedProperties";

const SHARED_AT = new Date("2026-12-02T15:30:00Z");

function live(overrides: Partial<NonNullable<BuyerShareRow["property"]>> = {}): NonNullable<BuyerShareRow["property"]> {
  return {
    id: "prop-1",
    title: "Casa en Cumbayá",
    price: new Prisma.Decimal("150000"),
    status: "DISPONIBLE",
    operationType: "COMPRAR",
    propertyType: "CASA",
    provincia: "Pichincha",
    ciudad: "Quito",
    sector: "Cumbayá",
    squareMeters: 180,
    bedrooms: 3,
    bathrooms: 2,
    images: [{ id: "img-1" }, { id: "img-2" }, { id: "img-3" }],
    ...overrides,
  };
}

// Lo que quedó guardado al compartir: la casa de arriba con sus 3 fotos.
function snapshotOfShared(): Prisma.JsonValue {
  const p = live();
  const stored = snapshotForStorage(
    buildPropertySnapshot(
      {
        ...p,
        updatedAt: SHARED_AT,
        images: p.images.map((i, n) => ({ id: i.id, isPrimary: n === 0 })),
      },
      SHARED_AT,
    ),
  );
  // Como queda guardado en la base: JSON.
  return JSON.parse(JSON.stringify(stored));
}

function share(overrides: Partial<BuyerShareRow> = {}): BuyerShareRow {
  return {
    id: "share-1",
    sentAt: SHARED_AT,
    property: live(),
    messages: [{ propertySnapshot: snapshotOfShared() }],
    ...overrides,
  };
}

const ACTIVE = { status: "CONTACTED", refundRequestCount: 0 };
const WITH_REFUND = { status: "REFUND_REQUESTED", refundRequestCount: 1 };

test("sin devolución, el comprador ve la propiedad como está hoy, con sus fotos vigentes en orden", () => {
  const view = viewShareForBuyer(share({ property: live({ title: "Casa renovada", price: new Prisma.Decimal("140000.5") }) }), ACTIVE);
  assert.equal(view.frozen, false);
  assert.equal(view.versionDate, null);
  assert.equal(view.property?.title, "Casa renovada");
  assert.equal(view.property?.price, "140000.50");
  assert.deepEqual(view.property?.photoIds, ["img-1", "img-2", "img-3"]);
});

test("con una devolución solicitada, ve lo que se compartió y no lo que cambió después", () => {
  const edited = live({
    title: "Casa — llámame al 099 123 4567",
    price: new Prisma.Decimal("99000"),
    status: "PAUSADA",
    images: [{ id: "img-1" }, { id: "img-9" }], // se retiró una y se agregó otra
  });
  const view = viewShareForBuyer(share({ property: edited }), WITH_REFUND);

  assert.equal(view.frozen, true);
  assert.equal(view.versionDate?.toISOString(), SHARED_AT.toISOString());
  assert.equal(view.property?.title, "Casa en Cumbayá");
  assert.equal(view.property?.price, "150000.00");
  assert.equal(view.property?.status, "DISPONIBLE");
  assert.deepEqual(view.property?.photoIds, ["img-1", "img-2", "img-3"], "las fotos de lo compartido, sin la nueva");
  assert.ok(!view.property?.photoIds.includes("img-9"));
});

test("el congelado sigue aunque la solicitud se haya rechazado: basta con que exista", () => {
  const view = viewShareForBuyer(share({ property: live({ title: "Otro título" }) }), { status: "CONTACTED", refundRequestCount: 1 });
  assert.equal(view.frozen, true);
  assert.equal(view.property?.title, "Casa en Cumbayá");
});

test("con devolución y un envío sin copia, no se muestra ninguna foto", () => {
  const sinCopia = viewShareForBuyer(share({ messages: [] }), WITH_REFUND);
  assert.equal(sinCopia.frozen, true);
  assert.deepEqual(sinCopia.property?.photoIds, []);

  const v1 = snapshotOfShared() as Record<string, unknown>;
  delete v1.photoIds;
  const copiaAntigua = viewShareForBuyer(share({ messages: [{ propertySnapshot: { ...v1, version: 1 } as Prisma.JsonValue }] }), WITH_REFUND);
  assert.deepEqual(copiaAntigua.property?.photoIds, [], "una copia v1 no sabe qué fotos eran");
  assert.equal(copiaAntigua.property?.title, "Casa en Cumbayá", "los datos sí están");
});

test("cuando el lead deja de estar activo no se muestran fotos, pero sí los datos", () => {
  for (const status of ["RELEASED", "REFUNDED", "CLOSED"]) {
    const view = viewShareForBuyer(share(), { status, refundRequestCount: 0 });
    assert.deepEqual(view.property?.photoIds, [], status);
    assert.equal(view.property?.title, "Casa en Cumbayá");
  }
  const frozenAndOver = viewShareForBuyer(share(), { status: "REFUNDED", refundRequestCount: 1 });
  assert.deepEqual(frozenAndOver.property?.photoIds, []);
});

test("una propiedad que ya no existe se indica, con o sin devolución", () => {
  assert.equal(viewShareForBuyer(share({ property: null }), ACTIVE).property, null);
  assert.equal(viewShareForBuyer(share({ property: null, messages: [] }), WITH_REFUND).property, null);
});

test("lo que llega al navegador no lleva la copia completa ni números Decimal", () => {
  const view = viewShareForBuyer(share(), WITH_REFUND);
  const json = JSON.stringify(view);
  assert.ok(!json.includes("propertySnapshot"));
  assert.ok(!json.includes("capturedAt"), "ni los campos internos de la copia");
  assert.ok(!json.includes("primaryPhotoId"));
  assert.equal(typeof view.property?.price, "string");
  assert.deepEqual(Object.keys(view).sort(), ["frozen", "property", "sentAt", "shareId", "versionDate"]);
});

// Candado de código: el comprador nunca recibe la descripción (puede traer
// teléfonos o nombres de agencias) ni lo que el administrador usa para auditar.
test("lo que se pide para el comprador no incluye la descripción ni otros datos internos", () => {
  const asked = Object.keys(BUYER_PROPERTY_SELECT);
  for (const forbidden of ["description", "agentId", "agent", "propertySnapshot"]) {
    assert.ok(!asked.includes(forbidden), `la consulta del comprador pide «${forbidden}»`);
  }
  const viewer = readFileSync(
    path.join(process.cwd(), "src/app/dashboard/buyer/solicitudes/[id]/SharedPropertyViewer.tsx"),
    "utf8",
  );
  assert.ok(!/\.description\b/.test(viewer), "el visor del comprador muestra la descripción");
});

test("la ruta de fotos decide solo con el servicio de acceso, sin consultas propias", () => {
  const route = readFileSync(path.join(process.cwd(), "src/app/api/propiedades/fotos/[id]/route.ts"), "utf8");
  assert.ok(route.includes("getPropertyImageForViewer"));
  assert.ok(!/prisma\./.test(route), "la ruta no debe leer fotos por su cuenta");
});
