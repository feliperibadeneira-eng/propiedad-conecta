"use client";

import { useActionState } from "react";
import { sharePropertyAction, type SharePropertyState } from "../actions";
import { buttonClasses } from "@/components/ui/Button";

const initialState: SharePropertyState = {};

// Botón «Enviar» de una propiedad. Muestra el motivo si el envío falla y evita
// el doble clic mientras se guarda (el servidor además no duplica el mensaje).
export function SharePropertyButton({
  leadPurchaseId,
  propertyId,
}: {
  leadPurchaseId: string;
  propertyId: string;
}) {
  const [state, formAction, pending] = useActionState(
    sharePropertyAction.bind(null, leadPurchaseId, propertyId),
    initialState,
  );
  return (
    <form action={formAction} className="flex flex-col items-end gap-1">
      <button type="submit" disabled={pending} className={buttonClasses("secondary", "sm")}>
        {pending ? "Enviando…" : "Enviar"}
      </button>
      {state.error && (
        <p role="alert" className="max-w-48 text-right text-xs text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
