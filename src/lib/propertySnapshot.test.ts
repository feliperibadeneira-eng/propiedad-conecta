// Copia de la propiedad al compartirla y comparación con cómo está hoy. Pruebas
// puras: no usan la base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@/generated/prisma/client";
import {
  buildPropertySnapshot,
  describePropertyChanges,
  parsePropertySnapshot,
  type PropertyForSnapshot,
} from "./propertySnapshot";

function property(overrides: Partial<PropertyForSnapshot> = {}): PropertyForSnapshot {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Departamento en La Carolina",
    price: new Prisma.Decimal("120000.00"),
    status: "DISPONIBLE",
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    sector: "La Carolina",
    squareMeters: 90,
    bedrooms: 3,
    bathrooms: 2,
    updatedAt: new Date("2026-12-01T12:00:00Z"),
    images: [
      { id: "img-1", isPrimary: true },
      { id: "img-2", isPrimary: false },
    ],
    ...overrides,
  };
}

const CAPTURED = new Date("2026-12-02T15:30:00Z");

test("la copia guarda lo que el comprador ve y las características, y es un JSON simple", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);
  assert.deepEqual(snap, {
    version: 2,
    capturedAt: "2026-12-02T15:30:00.000Z",
    propertyId: "11111111-1111-4111-8111-111111111111",
    title: "Departamento en La Carolina",
    price: "120000.00",
    status: "DISPONIBLE",
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    sector: "La Carolina",
    squareMeters: 90,
    bedrooms: 3,
    bathrooms: 2,
    photoCount: 2,
    primaryPhotoId: "img-1",
    photoIds: ["img-1", "img-2"],
  });
  // Lo que se guarda en la base debe sobrevivir a ir y volver como JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

test("la copia no incluye la descripción ni los bytes de las fotos", () => {
  const snap = buildPropertySnapshot(
    property({ images: [{ id: "a", isPrimary: true }] }),
    CAPTURED,
  ) as Record<string, unknown>;
  assert.equal("description" in snap, false);
  assert.equal("images" in snap, false);
  assert.equal("data" in snap, false);
});

test("el precio se guarda como texto exacto, sin pasar por números de coma flotante", () => {
  const snap = buildPropertySnapshot(property({ price: new Prisma.Decimal("1234567.10") }), CAPTURED);
  assert.equal(snap.price, "1234567.10");
  const small = buildPropertySnapshot(property({ price: new Prisma.Decimal("0.10") }), CAPTURED);
  assert.equal(small.price, "0.10");
});

test("sin fotos: cero fotos y sin portada", () => {
  const snap = buildPropertySnapshot(property({ images: [] }), CAPTURED);
  assert.equal(snap.photoCount, 0);
  assert.equal(snap.primaryPhotoId, null);
  assert.deepEqual(snap.photoIds, []);
});

test("lo guardado se lee de vuelta; lo que no tiene la forma esperada se descarta sin romper", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);
  assert.deepEqual(parsePropertySnapshot(JSON.parse(JSON.stringify(snap))), snap);

  assert.equal(parsePropertySnapshot(null), null);
  assert.equal(parsePropertySnapshot("texto"), null);
  assert.equal(parsePropertySnapshot({}), null);
  assert.equal(parsePropertySnapshot({ ...snap, version: 3 }), null, "versión que este código no conoce");
  const { photoIds: _sinLista, ...sinLista } = snap;
  assert.equal(parsePropertySnapshot({ ...sinLista, version: 2 }), null, "la versión 2 exige la lista de fotos");
  assert.equal(parsePropertySnapshot({ ...snap, price: "caro" }), null);
  assert.equal(parsePropertySnapshot({ ...snap, status: "BORRADA" }), null);
  assert.equal(parsePropertySnapshot({ ...snap, capturedAt: "ayer" }), null);
});

test("sin cambios, no hay diferencias", () => {
  const p = property();
  assert.deepEqual(describePropertyChanges(buildPropertySnapshot(p, CAPTURED), p), []);
});

test("el cambio de título, precio y estado se describe con el valor de antes y el de ahora", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);
  const changes = describePropertyChanges(
    snap,
    property({ title: "Otro título", price: new Prisma.Decimal("90000.00"), status: "PAUSADA" }),
  );
  assert.deepEqual(
    changes.map((c) => c.label),
    ["Título", "Precio", "Estado"],
  );
  assert.deepEqual(changes[0], { label: "Título", before: "«Departamento en La Carolina»", after: "«Otro título»" });
  assert.match(changes[1].before, /120\.000,00/);
  assert.match(changes[1].after, /90\.000,00/);
  assert.deepEqual(changes[2], { label: "Estado", before: "Disponible", after: "Pausada" });
});

test("un cambio de centavos en el precio también se detecta y se muestra con decimales", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);
  const changes = describePropertyChanges(snap, property({ price: new Prisma.Decimal("120000.50") }));
  assert.equal(changes.length, 1);
  assert.notEqual(changes[0].before, changes[0].after);
  assert.match(changes[0].after, /120\.000,50/);
});

test("ubicación, superficie y ambientes: cada campo cambiado aparece, y un valor ausente se muestra como raya", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);
  const changes = describePropertyChanges(
    snap,
    property({ ciudad: "Cuenca", sector: null, squareMeters: 120, bedrooms: null, bathrooms: 4 }),
  );
  const byLabel = Object.fromEntries(changes.map((c) => [c.label, `${c.before} → ${c.after}`]));
  assert.equal(byLabel["Ciudad"], "Quito → Cuenca");
  assert.equal(byLabel["Sector"], "La Carolina → —");
  assert.equal(byLabel["Superficie"], "90 m² → 120 m²");
  assert.equal(byLabel["Habitaciones"], "3 → —");
  assert.equal(byLabel["Baños"], "2 → 4");
  assert.equal(changes.length, 5);
});

test("las fotos: se detecta que se retiró una y que cambió la principal", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);

  const retirada = describePropertyChanges(snap, property({ images: [{ id: "img-1", isPrimary: true }] }));
  assert.deepEqual(retirada, [{ label: "Fotos", before: "2", after: "1 (1 retirada)" }]);

  const otraPortada = describePropertyChanges(
    snap,
    property({
      images: [
        { id: "img-1", isPrimary: false },
        { id: "img-2", isPrimary: true },
      ],
    }),
  );
  assert.deepEqual(otraPortada, [{ label: "Foto principal", before: "la que se compartió", after: "otra distinta" }]);

  // Mismas fotos en otro orden, con la misma portada: solo cambia el orden.
  const otroOrden = describePropertyChanges(
    snap,
    property({
      images: [
        { id: "img-2", isPrimary: false },
        { id: "img-1", isPrimary: true },
      ],
    }),
  );
  assert.deepEqual(otroOrden, [{ label: "Orden de las fotos", before: "el que se compartió", after: "otro distinto" }]);
});

test("reemplazar una foto (el total no cambia) y agregar fotos nuevas se detectan", () => {
  const snap = buildPropertySnapshot(property(), CAPTURED);

  const reemplazo = describePropertyChanges(
    snap,
    property({
      images: [
        { id: "img-1", isPrimary: true },
        { id: "img-9", isPrimary: false },
      ],
    }),
  );
  assert.deepEqual(reemplazo, [{ label: "Fotos", before: "2", after: "2 (1 retirada, 1 nueva)" }]);

  const agregada = describePropertyChanges(
    snap,
    property({
      images: [
        { id: "img-1", isPrimary: true },
        { id: "img-2", isPrimary: false },
        { id: "img-3", isPrimary: false },
      ],
    }),
  );
  assert.deepEqual(agregada, [{ label: "Fotos", before: "2", after: "3 (1 nueva)" }]);
});

test("las copias de la versión 1 (sin lista de fotos) siguen comparando por cantidad", () => {
  const { photoIds: _sinLista, ...v1 } = buildPropertySnapshot(property(), CAPTURED);
  const antigua = { ...v1, version: 1 as const };
  assert.deepEqual(
    describePropertyChanges(antigua, property({ images: [{ id: "img-1", isPrimary: true }] })),
    [{ label: "Fotos", before: "2", after: "1" }],
  );
  assert.deepEqual(describePropertyChanges(antigua, property()), []);
  assert.ok(parsePropertySnapshot(JSON.parse(JSON.stringify(antigua))), "una copia v1 guardada se sigue leyendo");
});

test("una propiedad que no tenía fotos y sigue sin ellas no genera aviso", () => {
  const sinFotos = property({ images: [] });
  assert.deepEqual(describePropertyChanges(buildPropertySnapshot(sinFotos, CAPTURED), sinFotos), []);
});
