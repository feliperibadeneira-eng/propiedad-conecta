// El saludo sugerido para el primer mensaje del agente (puro).
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentFirstName, buildAgentGreeting } from "./chatSuggestion";
import { findBlockedContact } from "./contactPolicy";

test("usa el nombre del agente y lo que busca el comprador", () => {
  assert.equal(
    buildAgentGreeting({
      agentFullName: "Carlos Andrade",
      operationType: "COMPRAR",
      propertyType: "DEPARTAMENTO",
      sector: "Cumbayá",
      ciudad: "Quito",
    }),
    "¡Hola! Soy Carlos, agente inmobiliario. Vi que buscas comprar un departamento en Cumbayá y creo que tengo una propiedad que encaja con lo que necesitas. ¿Te la comparto por aquí?",
  );
});

test("cada tipo de propiedad lleva su artículo y la operación su verbo", () => {
  const base = { agentFullName: "Ana", ciudad: "Guayaquil" } as const;
  assert.match(buildAgentGreeting({ ...base, operationType: "ALQUILAR", propertyType: "CASA" }), /buscas alquilar una casa en Guayaquil/);
  assert.match(buildAgentGreeting({ ...base, operationType: "COMPRAR", propertyType: "TERRENO" }), /buscas comprar un terreno en/);
  assert.match(buildAgentGreeting({ ...base, operationType: "ALQUILAR", propertyType: "OFICINA" }), /una oficina/);
  assert.match(buildAgentGreeting({ ...base, operationType: "ALQUILAR", propertyType: "LOCAL_COMERCIAL" }), /un local comercial/);
  assert.match(buildAgentGreeting({ ...base, operationType: "COMPRAR", propertyType: "BODEGA" }), /una bodega/);
  assert.match(buildAgentGreeting({ ...base, operationType: "COMPRAR", propertyType: "OTRO" }), /una propiedad en/);
});

test("sin sector usa la ciudad, y sin ninguna de las dos omite la zona", () => {
  const params = { agentFullName: "Ana Ruiz", operationType: "COMPRAR", propertyType: "CASA" } as const;
  assert.match(buildAgentGreeting({ ...params, sector: "", ciudad: "Loja" }), /una casa en Loja y creo/);
  assert.match(buildAgentGreeting({ ...params, sector: null, ciudad: null }), /una casa y creo/);
});

test("el primer nombre sale del nombre completo", () => {
  assert.equal(agentFirstName("María José Pérez"), "María");
  assert.equal(agentFirstName("  Luis  "), "Luis");
});

test("el saludo nunca trae lo que el chat bloquea: si la zona lo trae, se cambia por la ciudad", () => {
  const message = buildAgentGreeting({
    agentFullName: "Carlos",
    operationType: "COMPRAR",
    propertyType: "CASA",
    sector: "Llámame al 099 123 4567",
    ciudad: "Quito",
  });
  assert.equal(findBlockedContact(message), null);
  assert.match(message, /una casa en Quito y creo/);

  const noZone = buildAgentGreeting({
    agentFullName: "Carlos",
    operationType: "COMPRAR",
    propertyType: "CASA",
    sector: "juan@gmail.com",
    ciudad: "https://sitio.com/x",
  });
  assert.equal(findBlockedContact(noZone), null);
  assert.match(noZone, /una casa y creo/);
});

test("un saludo normal pasa el filtro de contactos y cabe en el chat", () => {
  const message = buildAgentGreeting({
    agentFullName: "Carlos Andrade",
    operationType: "ALQUILAR",
    propertyType: "DEPARTAMENTO",
    sector: "La Carolina",
    ciudad: "Quito",
  });
  assert.equal(findBlockedContact(message), null);
  assert.ok(message.length < 300);
});
