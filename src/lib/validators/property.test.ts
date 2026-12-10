// El título, el sector y la descripción de una propiedad no admiten datos de contacto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPropertySchema, updatePropertySchema } from "./property";

const BASE = {
  operationType: "COMPRAR",
  propertyType: "CASA",
  title: "Casa de 3 habitaciones en Cumbayá",
  description: "Casa amplia con jardín",
  price: 150000,
  provincia: "Pichincha",
  ciudad: "Quito",
  sector: "Cumbayá",
  squareMeters: 180,
};

const errorOf = (overrides: Record<string, unknown>, schema = createPropertySchema) => {
  const parsed = schema.safeParse({ ...BASE, ...overrides });
  return parsed.success ? null : parsed.error.issues[0]?.message ?? null;
};

test("una propiedad normal se acepta", () => {
  assert.equal(createPropertySchema.safeParse(BASE).success, true);
  assert.equal(
    createPropertySchema.safeParse({ ...BASE, title: "Departamento 2 hab 85 m2 desde $120.000", sector: "", description: "" })
      .success,
    true,
  );
});

test("un teléfono, un correo o un enlace en el título, el sector o la descripción se rechaza con un mensaje por campo", () => {
  assert.equal(errorOf({ title: "Casa — llámame al 099 123 4567" }), "El título no puede incluir teléfonos, correos ni enlaces.");
  assert.equal(errorOf({ title: "Casa bonita juan@gmail.com" }), "El título no puede incluir teléfonos, correos ni enlaces.");
  assert.equal(errorOf({ sector: "Cumbayá 0991234567" }), "El sector no puede incluir teléfonos, correos ni enlaces.");
  assert.equal(
    errorOf({ description: "Más fotos en https://miagencia.com/casa" }),
    "La descripción no puede incluir teléfonos, correos ni enlaces.",
  );
});

test("editar usa la misma regla", () => {
  assert.equal(
    errorOf({ title: "Casa — WhatsApp +593 99 123 4567" }, updatePropertySchema),
    "El título no puede incluir teléfonos, correos ni enlaces.",
  );
});

test("un presupuesto pegado con palabra de dinero no se confunde con un teléfono", () => {
  assert.equal(errorOf({ title: "Casa hasta 1850000 negociable" }), null);
});
