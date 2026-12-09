"use client";

import { useActionState, useRef } from "react";
import { Eye } from "lucide-react";
import { revealContactAction, type RevealContactState } from "./actions";
import { Button } from "@/components/ui/Button";
import { dialogClasses } from "@/components/ui/Modal";
import { submitKeepingValues } from "@/lib/submitKeepingValues";

const initialState: RevealContactState = {};

export function RevealContactDialog({ leadPurchaseId }: { leadPurchaseId: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [state, formAction, pending] = useActionState(
    revealContactAction.bind(null, leadPurchaseId),
    initialState,
  );

  return (
    <>
      <Button
        type="button"
        variant="accent2"
        size="sm"
        onClick={() => dialogRef.current?.showModal()}
      >
        <Eye size={15} /> Ver contacto
      </Button>
      <dialog ref={dialogRef} className={dialogClasses()}>
        <form action={formAction} onSubmit={submitKeepingValues(formAction)} className="p-5">
          <h3 className="font-semibold">Ver el contacto de este usuario</h3>
          <p className="mt-1 text-sm text-muted">
            Vas a ver su teléfono y, si lo indicó, su correo. Queda registrado que
            lo viste, con fecha y hora. Úsalo solo para este lead.
          </p>
          {state.error && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {state.error}
            </p>
          )}
          <div className="mt-4 flex gap-2">
            <Button
              type="button"
              variant="secondary"
              className="flex-1"
              onClick={() => dialogRef.current?.close()}
            >
              Cancelar
            </Button>
            <Button type="submit" variant="accent2" className="flex-1" disabled={pending}>
              {pending ? "Abriendo..." : "Ver contacto"}
            </Button>
          </div>
        </form>
      </dialog>
    </>
  );
}
