"use client";

import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { dialogClasses } from "@/components/ui/Modal";
import { formatDate, formatUSD } from "@/lib/format";
import { propertyPhotoUrl } from "@/lib/propertyPhotos";
import { OPERATION_TYPE_LABELS, PROPERTY_STATUS_LABELS, PROPERTY_TYPE_LABELS } from "@/lib/enums";
import type { BuyerSharedProperty } from "@/lib/services/buyerSharedProperties";

// Ventana (overlay) con la propiedad que un agente compartió: fotos y datos.
// Lo que muestra viene ya decidido del servidor (buyerSharedProperties.ts):
// la propiedad de hoy o, si hay una devolución solicitada, la versión que se
// compartió. Las fotos se piden al abrir (no antes) a la ruta protegida.
export function SharedPropertyViewer({
  share,
  className,
  children,
}: {
  share: BuyerSharedProperty;
  className?: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const property = share.property;
  const photos = property?.photoIds ?? [];

  function openViewer() {
    setIndex(0);
    setOpen(true);
    dialogRef.current?.showModal();
  }

  function go(delta: number) {
    if (photos.length < 2) return;
    setIndex((i) => (i + delta + photos.length) % photos.length);
  }

  return (
    <>
      <button type="button" onClick={openViewer} className={className}>
        {children}
      </button>
      <dialog
        ref={dialogRef}
        className={dialogClasses("lg")}
        aria-label={property ? `Propiedad: ${property.title}` : "Propiedad compartida"}
        onClose={() => setOpen(false)}
        // Un clic en el fondo oscuro cierra la ventana.
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current?.close();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") go(-1);
          if (e.key === "ArrowRight") go(1);
        }}
      >
        {open && (
          <div className="max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-border p-4">
              <h3 className="min-w-0 break-words font-semibold">
                {property ? property.title : "Esta propiedad ya no está disponible"}
              </h3>
              <button
                type="button"
                onClick={() => dialogRef.current?.close()}
                aria-label="Cerrar"
                className="shrink-0 text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            {property ? (
              <div className="space-y-4 p-4">
                {photos.length > 0 ? (
                  <div className="space-y-2">
                    <div className="relative flex h-64 items-center justify-center overflow-hidden rounded-card bg-surface-hover sm:h-80">
                      {/* Foto privada servida por nuestra ruta protegida: next/image no aplica. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        key={photos[index]}
                        src={propertyPhotoUrl(photos[index])}
                        alt={`Foto ${index + 1} de ${photos.length}`}
                        className="h-full w-full object-contain"
                      />
                      {photos.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => go(-1)}
                            aria-label="Foto anterior"
                            className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/55 p-1.5 text-white hover:bg-black/70"
                          >
                            <ChevronLeft size={18} />
                          </button>
                          <button
                            type="button"
                            onClick={() => go(1)}
                            aria-label="Foto siguiente"
                            className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/55 p-1.5 text-white hover:bg-black/70"
                          >
                            <ChevronRight size={18} />
                          </button>
                          <span className="absolute bottom-2 right-2 rounded-control bg-black/55 px-2 py-0.5 text-xs text-white">
                            {index + 1}/{photos.length}
                          </span>
                        </>
                      )}
                    </div>
                    {photos.length > 1 && (
                      <div className="flex flex-wrap gap-2">
                        {photos.map((id, i) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setIndex(i)}
                            aria-label={`Ver la foto ${i + 1}`}
                            aria-current={i === index}
                            className={`h-14 w-14 overflow-hidden border ${
                              i === index ? "border-accent ring-1 ring-accent" : "border-border opacity-80"
                            }`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={propertyPhotoUrl(id)} alt="" className="h-full w-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex h-32 flex-col items-center justify-center gap-1 rounded-card bg-surface-hover text-muted-2">
                    <ImageOff size={22} aria-hidden="true" />
                    <p className="text-sm">No hay fotos para mostrar.</p>
                  </div>
                )}

                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xl font-bold">{formatUSD(property.price)}</p>
                    {property.status !== "DISPONIBLE" && (
                      <Badge tone="neutral">{PROPERTY_STATUS_LABELS[property.status]}</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted">
                    {OPERATION_TYPE_LABELS[property.operationType]} · {PROPERTY_TYPE_LABELS[property.propertyType]}
                  </p>
                  <p className="text-sm text-muted">
                    {[property.provincia, property.ciudad, property.sector].filter(Boolean).join(" · ")}
                  </p>
                </div>

                <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                  <li>{property.squareMeters} m²</li>
                  {property.bedrooms !== null && (
                    <li>
                      {property.bedrooms} {property.bedrooms === 1 ? "habitación" : "habitaciones"}
                    </li>
                  )}
                  {property.bathrooms !== null && (
                    <li>
                      {property.bathrooms} {property.bathrooms === 1 ? "baño" : "baños"}
                    </li>
                  )}
                </ul>

                {share.frozen && (
                  <p className="text-xs text-muted-2">
                    Versión compartida{share.versionDate ? ` el ${formatDate(share.versionDate)}` : ""}.
                  </p>
                )}
              </div>
            ) : (
              <p className="p-4 text-sm text-muted">El agente ya no tiene esta propiedad publicada.</p>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
