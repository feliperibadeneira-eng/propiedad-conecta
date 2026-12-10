import { ImageOff } from "lucide-react";
import type { SharedPhotosView } from "@/lib/services/adminCases";
import { formatDateTime } from "@/lib/format";
import { propertyPhotoUrl } from "@/lib/propertyPhotos";

// Las fotos de una propiedad compartida, tal como estaban al compartirla. Solo
// lectura. Una foto que el agente retiró después sigue viéndose aquí (el
// archivo se conserva), con la fecha en que la quitó. Las miniaturas abren la
// foto completa en otra pestaña.
function Thumb({ id, caption }: { id: string; caption?: string }) {
  return (
    <figure className="w-20">
      <a
        href={propertyPhotoUrl(id)}
        target="_blank"
        rel="noopener noreferrer"
        className="block h-20 w-20 overflow-hidden rounded-card border border-border bg-surface"
        aria-label="Abrir la foto completa en otra pestaña"
      >
        {/* Foto privada servida por nuestra ruta protegida: next/image no aplica. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={propertyPhotoUrl(id)} alt="" className="h-full w-full object-cover" loading="lazy" />
      </a>
      {caption && <figcaption className="mt-0.5 text-[11px] font-medium text-warning">{caption}</figcaption>}
    </figure>
  );
}

export function SharedPhotosForCase({ photos }: { photos: SharedPhotosView }) {
  const { original, originalCount, addedAfter } = photos;

  return (
    <div className="mt-2 space-y-2 border-t border-border pt-2">
      <div>
        <p className="text-xs font-medium">
          Fotos que se compartieron{original ? ` (${original.length})` : ""}
        </p>
        {original === null ? (
          <p className="mt-0.5 text-xs opacity-70">
            Esta copia no guarda la lista de fotos: solo registra que había {originalCount}.
          </p>
        ) : original.length === 0 ? (
          <p className="mt-0.5 text-xs opacity-70">La propiedad no tenía fotos.</p>
        ) : (
          <div className="mt-1 flex flex-wrap gap-2">
            {original.map((p) =>
              p.stored ? (
                <Thumb
                  key={p.id}
                  id={p.id}
                  caption={p.retiredAt ? `Retirada el ${formatDateTime(p.retiredAt)}` : undefined}
                />
              ) : (
                <figure key={p.id} className="w-20">
                  <div className="flex h-20 w-20 items-center justify-center rounded-card border border-border bg-surface">
                    <ImageOff size={18} className="text-muted-2" aria-hidden="true" />
                  </div>
                  <figcaption className="mt-0.5 text-[11px] font-medium text-warning">Ya no se conserva</figcaption>
                </figure>
              ),
            )}
          </div>
        )}
      </div>

      {addedAfter.length > 0 && (
        <div>
          <p className="text-xs font-medium text-warning">
            Fotos agregadas después de compartir ({addedAfter.length})
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            {addedAfter.map((id) => (
              <Thumb key={id} id={id} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
