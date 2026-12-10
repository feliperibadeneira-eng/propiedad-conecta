import { TriangleAlert } from "lucide-react";
import { PHOTO_CONTACT_NOTICE } from "@/lib/photoContactNotice";

// Aviso fijo sobre datos de contacto dentro de las fotos. Se muestra siempre
// que el agente puede adjuntar o revisar las fotos de una propiedad (alta y
// edición): un test comprueba que cada pantalla con PhotoPicker lo incluya.
export function PhotoContactNotice() {
  return (
    <p
      role="note"
      className="flex items-start gap-2 rounded-control border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning"
    >
      <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>{PHOTO_CONTACT_NOTICE}</span>
    </p>
  );
}
