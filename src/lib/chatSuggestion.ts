// Mensaje sugerido para el primer mensaje del agente en el chat de un lead. Aparece
// escrito en la barra, nunca se envía solo: el agente lo manda, lo cambia o lo borra.
import { findBlockedContact } from "@/lib/contactPolicy";
import type { OperationType, PropertyType } from "@/generated/prisma/enums";

const PROPERTY_PHRASE: Record<PropertyType, string> = {
  DEPARTAMENTO: "un departamento",
  CASA: "una casa",
  TERRENO: "un terreno",
  OFICINA: "una oficina",
  LOCAL_COMERCIAL: "un local comercial",
  BODEGA: "una bodega",
  OTRO: "una propiedad",
};

const OPERATION_VERB: Record<OperationType, string> = {
  COMPRAR: "comprar",
  ALQUILAR: "alquilar",
};

export function agentFirstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? "";
}

function compose(params: {
  agentName: string;
  operationType: OperationType;
  propertyType: PropertyType;
  zone?: string;
}): string {
  const intro = params.agentName ? `¡Hola! Soy ${params.agentName}, agente inmobiliario.` : "¡Hola!";
  const zone = params.zone ? ` en ${params.zone}` : "";
  return (
    `${intro} Vi que buscas ${OPERATION_VERB[params.operationType]} ` +
    `${PROPERTY_PHRASE[params.propertyType]}${zone} y creo que tengo una propiedad que ` +
    `encaja con lo que necesitas. ¿Te la comparto por aquí?`
  );
}

// La zona viene de lo que escribió el comprador: si trajera un teléfono, un correo o
// un enlace el chat rechazaría el mensaje, así que se prueba con el sector, luego con
// la ciudad y por último sin zona. Lo mismo con el nombre del agente.
export function buildAgentGreeting(params: {
  agentFullName: string;
  operationType: OperationType;
  propertyType: PropertyType;
  sector?: string | null;
  ciudad?: string | null;
}): string {
  const names = [agentFirstName(params.agentFullName), ""];
  const zones: (string | undefined)[] = [
    ...[params.sector, params.ciudad].map((z) => z?.trim()).filter((z): z is string => !!z),
    undefined,
  ];
  for (const agentName of names) {
    for (const zone of zones) {
      const message = compose({
        agentName,
        operationType: params.operationType,
        propertyType: params.propertyType,
        zone,
      });
      if (!findBlockedContact(message)) return message;
    }
  }
  return "¡Hola! Creo que tengo una propiedad que encaja con lo que buscas. ¿Te la comparto por aquí?";
}
