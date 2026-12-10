"use client";

import { useActionState } from "react";
import { updateBuyerContactAction, type BuyerProfileState } from "./actions";
import { Field, inputBase } from "@/components/ui/Field";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { CONTACT_PREFERENCE_LABELS } from "@/lib/enums";
import type { ContactPreference } from "@/generated/prisma/enums";
import { submitKeepingValues } from "@/lib/submitKeepingValues";

const initialState: BuyerProfileState = {};

export function BuyerContactForm({
  defaults,
}: {
  defaults: { phone: string; contactPreference: ContactPreference };
}) {
  const [state, formAction, pending] = useActionState(updateBuyerContactAction, initialState);

  return (
    // La `key` hace que, al guardar, el formulario se vuelva a montar con lo que
    // quedó en el servidor (por ejemplo el teléfono ya sin espacios). Reiniciarlo
    // con `reset()` dejaba la lista de preferencia en su valor anterior.
    <form
      key={`${defaults.phone}|${defaults.contactPreference}`}
      action={formAction}
      onSubmit={submitKeepingValues(formAction)}
      className="space-y-5"
    >
      <Card className="space-y-4 p-6">
        <h2 className="text-base font-semibold">Tus contactos</h2>
        <Field label="Teléfono / WhatsApp">
          <input
            name="phone"
            defaultValue={defaults.phone}
            required
            className={inputBase}
            placeholder="0991234567"
          />
        </Field>
        <Field label="Preferencia de contacto">
          <select
            name="contactPreference"
            defaultValue={defaults.contactPreference}
            className={inputBase}
          >
            {Object.entries(CONTACT_PREFERENCE_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <p className="text-xs text-muted">
          Al guardar, el cambio se aplica también a tus solicitudes activas. Los agentes que ya
          tengan tu contacto verán el dato nuevo.
        </p>
      </Card>

      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.success && (
        <p className="text-sm text-success">
          Contacto actualizado
          {state.requestsUpdated
            ? ` en ${state.requestsUpdated} ${state.requestsUpdated === 1 ? "solicitud activa" : "solicitudes activas"}`
            : ""}
          .
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Guardando..." : "Guardar cambios"}
      </Button>
    </form>
  );
}
