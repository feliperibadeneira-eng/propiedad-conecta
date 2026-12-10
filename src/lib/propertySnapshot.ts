// Copia de una propiedad tal como estaba cuando el agente la compartió en el
// chat, y comparación con cómo está hoy.
//
// Para qué: el chat solo guarda una referencia a la propiedad, y el agente
// puede editarla después. Sin copia, el administrador vería los datos de hoy y
// no los de ese momento. La copia se guarda en el propio mensaje, una sola vez
// al crearlo, y la aplicación no la modifica.
//
// Qué guarda: lo que el comprador ve en la tarjeta (título, precio, estado,
// ubicación) y las características principales. No guarda la descripción (el
// comprador no la ve) ni los bytes de las fotos: guarda la lista ordenada de
// sus identificadores (versión 2) y cuál era la principal. Los archivos no se
// copian: una foto «eliminada» por el agente se retira (PropertyImage.retiredAt)
// pero se conserva, y con esa lista el administrador puede ver exactamente las
// fotos que se compartieron. Las copias de versión 1 solo guardan cuántas había.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { formatUSD } from "@/lib/format";
import { OPERATION_TYPE_LABELS, PROPERTY_STATUS_LABELS, PROPERTY_TYPE_LABELS } from "@/lib/enums";

export const PROPERTY_SNAPSHOT_VERSION = 2;

// Lo que hay que leer de la propiedad para copiarla o compararla. Las fotos
// solo con id y si es la principal (nunca los datos de la imagen), y solo las
// vigentes: las retiradas ya no forman parte de la propiedad.
export const PROPERTY_SNAPSHOT_SELECT = {
  id: true,
  title: true,
  price: true,
  status: true,
  operationType: true,
  propertyType: true,
  provincia: true,
  ciudad: true,
  sector: true,
  squareMeters: true,
  bedrooms: true,
  bathrooms: true,
  updatedAt: true,
  images: {
    where: { retiredAt: null },
    select: { id: true, isPrimary: true },
    orderBy: { sortOrder: "asc" },
  },
} satisfies Prisma.PropertySelect;

export type PropertyForSnapshot = Prisma.PropertyGetPayload<{ select: typeof PROPERTY_SNAPSHOT_SELECT }>;

const snapshotSchema = z
  .object({
    // 1 = copias anteriores (sin lista de fotos); 2 = con lista ordenada de fotos.
    version: z.union([z.literal(1), z.literal(2)]),
    capturedAt: z.string().datetime(),
    propertyId: z.string(),
    title: z.string(),
    // Texto, no número: el precio es un decimal exacto y no debe pasar por coma flotante.
    price: z.string().regex(/^-?\d+(\.\d+)?$/),
    status: z.enum(["DISPONIBLE", "PAUSADA", "CERRADA"]),
    operationType: z.enum(["COMPRAR", "ALQUILAR"]),
    propertyType: z.enum(["DEPARTAMENTO", "CASA", "TERRENO", "OFICINA", "LOCAL_COMERCIAL", "BODEGA", "OTRO"]),
    provincia: z.string(),
    ciudad: z.string(),
    sector: z.string().nullable(),
    squareMeters: z.number().int(),
    bedrooms: z.number().int().nullable(),
    bathrooms: z.number().int().nullable(),
    photoCount: z.number().int().min(0),
    primaryPhotoId: z.string().nullable(),
    // Identificadores de las fotos, en el orden en que se compartieron. Ausente
    // solo en las copias de versión 1.
    photoIds: z.array(z.string()).optional(),
  })
  .refine((s) => s.version === 1 || s.photoIds !== undefined, {
    message: "la versión 2 siempre trae la lista de fotos",
  });

export type PropertySnapshot = z.infer<typeof snapshotSchema>;

export function buildPropertySnapshot(property: PropertyForSnapshot, capturedAt: Date): PropertySnapshot {
  const primary = property.images.find((i) => i.isPrimary) ?? null;
  return {
    version: PROPERTY_SNAPSHOT_VERSION,
    capturedAt: capturedAt.toISOString(),
    propertyId: property.id,
    title: property.title,
    price: property.price.toFixed(2),
    status: property.status,
    operationType: property.operationType,
    propertyType: property.propertyType,
    provincia: property.provincia,
    ciudad: property.ciudad,
    sector: property.sector,
    squareMeters: property.squareMeters,
    bedrooms: property.bedrooms,
    bathrooms: property.bathrooms,
    photoCount: property.images.length,
    primaryPhotoId: primary?.id ?? null,
    photoIds: property.images.map((i) => i.id),
  };
}

// Lo que se guarda en la columna Json de Prisma.
export function snapshotForStorage(snapshot: PropertySnapshot): Prisma.InputJsonValue {
  return snapshot;
}

// Lee lo guardado con cuidado: si el valor no tiene la forma esperada (o es de
// una versión que este código no conoce) devuelve null, y el mensaje se trata
// como uno sin copia en vez de romper la pantalla.
export function parsePropertySnapshot(value: unknown): PropertySnapshot | null {
  const parsed = snapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type PropertyChange = { label: string; before: string; after: string };

function exactPrice(value: string): string {
  const n = Number(value);
  return new Intl.NumberFormat("es-EC", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

const dash = (v: string | number | null) => (v === null || v === "" ? "—" : String(v));

// Diferencias entre lo que se compartió y cómo está la propiedad ahora. Lista
// vacía = sigue igual. Compara el precio como texto exacto: un cambio de
// centavos también se detecta.
export function describePropertyChanges(snapshot: PropertySnapshot, current: PropertyForSnapshot): PropertyChange[] {
  const changes: PropertyChange[] = [];
  const add = (label: string, before: string, after: string) => changes.push({ label, before, after });

  if (snapshot.title !== current.title) add("Título", `«${snapshot.title}»`, `«${current.title}»`);
  if (snapshot.price !== current.price.toFixed(2)) {
    add("Precio", exactPrice(snapshot.price), exactPrice(current.price.toFixed(2)));
  }
  if (snapshot.status !== current.status) {
    add("Estado", PROPERTY_STATUS_LABELS[snapshot.status], PROPERTY_STATUS_LABELS[current.status]);
  }
  if (snapshot.operationType !== current.operationType) {
    add("Operación", OPERATION_TYPE_LABELS[snapshot.operationType], OPERATION_TYPE_LABELS[current.operationType]);
  }
  if (snapshot.propertyType !== current.propertyType) {
    add("Tipo", PROPERTY_TYPE_LABELS[snapshot.propertyType], PROPERTY_TYPE_LABELS[current.propertyType]);
  }
  if (snapshot.provincia !== current.provincia) add("Provincia", snapshot.provincia, current.provincia);
  if (snapshot.ciudad !== current.ciudad) add("Ciudad", snapshot.ciudad, current.ciudad);
  if (snapshot.sector !== current.sector) add("Sector", dash(snapshot.sector), dash(current.sector));
  if (snapshot.squareMeters !== current.squareMeters) {
    add("Superficie", `${snapshot.squareMeters} m²`, `${current.squareMeters} m²`);
  }
  if (snapshot.bedrooms !== current.bedrooms) add("Habitaciones", dash(snapshot.bedrooms), dash(current.bedrooms));
  if (snapshot.bathrooms !== current.bathrooms) add("Baños", dash(snapshot.bathrooms), dash(current.bathrooms));

  const currentPrimary = current.images.find((i) => i.isPrimary)?.id ?? null;
  if (snapshot.photoIds) {
    // Con la lista de fotos se detecta también el reemplazo (se retira una y se
    // sube otra: el total no cambia) y el cambio de orden.
    const now = new Set(current.images.map((i) => i.id));
    const then = new Set(snapshot.photoIds);
    const removed = snapshot.photoIds.filter((id) => !now.has(id)).length;
    const added = current.images.filter((i) => !then.has(i.id)).length;
    if (removed > 0 || added > 0) {
      const parts = [
        removed > 0 ? `${removed} ${removed === 1 ? "retirada" : "retiradas"}` : null,
        added > 0 ? `${added} ${added === 1 ? "nueva" : "nuevas"}` : null,
      ].filter(Boolean);
      add("Fotos", `${snapshot.photoIds.length}`, `${current.images.length} (${parts.join(", ")})`);
    } else if (snapshot.photoIds.join() !== current.images.map((i) => i.id).join()) {
      add("Orden de las fotos", "el que se compartió", "otro distinto");
    }
  } else if (snapshot.photoCount !== current.images.length) {
    add("Fotos", `${snapshot.photoCount}`, `${current.images.length}`);
  }
  if (snapshot.primaryPhotoId !== currentPrimary && snapshot.photoCount > 0 && current.images.length > 0) {
    add("Foto principal", "la que se compartió", "otra distinta");
  }
  return changes;
}

// Atajo para mostrar el precio de una copia sin decimales, como en el resto de la app.
export function snapshotPriceLabel(snapshot: PropertySnapshot): string {
  return formatUSD(snapshot.price);
}
