"use client";

import { useActionState } from "react";
import { deleteEvidenceAction, type DeleteEvidenceState } from "./actions";
import { Button } from "@/components/ui/Button";
import { inputBase } from "@/components/ui/Field";
import { submitKeepingValues } from "@/lib/submitKeepingValues";

const initialState: DeleteEvidenceState = {};

export function EvidenceDeleteForm({
  evidenceId,
  retry,
}: {
  evidenceId: string;
  retry: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    deleteEvidenceAction.bind(null, evidenceId),
    initialState,
  );
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-sm text-danger">
        {retry ? "Reintentar eliminación" : "Eliminar archivo"}
      </summary>
      <form
        action={formAction}
        onSubmit={submitKeepingValues(formAction)}
        className="mt-2 space-y-2"
      >
        <textarea
          name="reason"
          required
          maxLength={500}
          rows={2}
          placeholder="Motivo de la eliminación"
          aria-label="Motivo de la eliminación"
          className={`${inputBase} w-full`}
        />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="confirm" required className="mt-1" />
          Confirmo que quiero eliminar este archivo de forma permanente. Las copias que alguien
          ya haya descargado no se eliminan.
        </label>
        <Button type="submit" size="sm" variant="danger" disabled={pending}>
          {pending ? "Eliminando..." : "Eliminar definitivamente"}
        </Button>
        {state.error && (
          <p role="alert" className="text-sm text-danger">
            {state.error}
          </p>
        )}
      </form>
    </details>
  );
}
