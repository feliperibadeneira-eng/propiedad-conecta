// Texto que ven el agente y el comprador cuando un mensaje del chat es una
// propiedad compartida. Si la propiedad se borró después, queda el texto genérico.
export function propertyShareText(title: string | null | undefined): string {
  const clean = title?.trim();
  return clean ? `Compartió «${clean}».` : "Compartió una propiedad.";
}
