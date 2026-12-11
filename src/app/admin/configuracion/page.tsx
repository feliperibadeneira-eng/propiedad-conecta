import { requireAdmin } from "@/lib/auth";
import { getAllSettings, getPayphoneLinks, SETTINGS } from "@/lib/settings";
import { getUnlockCosts } from "@/lib/services/credits";
import {
  getCreditPackages,
  PACKAGE_NAMES,
  PACKAGE_ORDER,
  PACKAGE_SETTINGS,
} from "@/lib/services/creditPackages";
import { PRICING_FIELD_BY_KEY } from "@/lib/pricingFields";
import { PRICING_LIMITS } from "@/lib/pricing";
import type { CreditPackageType } from "@/generated/prisma/enums";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Field, inputBase } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { adminNavLinks } from "../nav";
import { updateSettingsAction } from "./actions";

export const dynamic = "force-dynamic";

// Los settings numéricos que se renderizan en la grilla genérica de abajo.
// Los de métodos de pago (links, QR, instrucciones) tienen su propia
// sección porque no son números — ver el Card "Métodos de pago".
const NUMERIC_SETTINGS = [
  "maxAgentsDefault",
  "reactivationHours",
  "refundEligibleHours",
  "startingCredits",
] as const;

const LABELS: Record<(typeof NUMERIC_SETTINGS)[number], string> = {
  maxAgentsDefault: "Máximo de agentes por defecto",
  reactivationHours: "Horas sin contacto antes de poder reactivar",
  refundEligibleHours: "Horas mínimas para pedir devolución de crédito",
  startingCredits: "Créditos iniciales para agentes nuevos",
};

// Lo que dice el aviso de error: solo se muestran los campos que el
// sistema conoce (lo que llega en la dirección nunca se pinta tal cual).
function invalidFieldLines(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((key) => PRICING_FIELD_BY_KEY.get(key))
    .filter((f) => f !== undefined)
    .map((f) => `${f.label} (de ${f.limits.min} a ${f.limits.max})`);
}

function stalePackages(raw: string | undefined): CreditPackageType[] {
  if (!raw) return [];
  return raw
    .split(",")
    .filter((k): k is CreditPackageType => (PACKAGE_ORDER as readonly string[]).includes(k));
}

export default async function AdminSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ guardado?: string; error?: string; "revisar-link"?: string }>;
}) {
  const user = await requireAdmin();
  const query = await searchParams;
  const [values, unlockCosts, packages, payphoneLinks] = await Promise.all([
    getAllSettings(),
    getUnlockCosts(),
    getCreditPackages(),
    getPayphoneLinks(),
  ]);
  const invalidLines = invalidFieldLines(query.error);
  const staleLinks = stalePackages(query["revisar-link"]);

  return (
    <>
      <DashboardHeader userName={user.name} links={await adminNavLinks()} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">Configuración</h1>
        <p className="mt-1 text-sm text-muted">
          Ajustes generales del marketplace: límites de agentes por
          solicitud, ventanas de reactivación y devolución de créditos, el
          costo de desbloquear una solicitud, los paquetes de créditos y los
          métodos de pago.
        </p>

        {invalidLines.length > 0 && (
          <div role="alert" className="mt-4 rounded-control bg-danger-bg px-4 py-3 text-sm text-danger">
            <p className="font-medium">
              No se guardó nada. Estos valores deben ser números enteros:
            </p>
            <ul className="mt-1 list-disc pl-5">
              {invalidLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {query.guardado === "1" && invalidLines.length === 0 && (
          <p role="status" className="mt-4 rounded-control bg-success-bg px-4 py-3 text-sm text-success">
            Configuración guardada.
          </p>
        )}
        {staleLinks.length > 0 && (
          <p role="alert" className="mt-3 rounded-control bg-warning-bg px-4 py-3 text-sm text-warning">
            {staleLinks.length > 1
              ? `Cambiaste el precio de los paquetes ${staleLinks.map((k) => `«${PACKAGE_NAMES[k]}»`).join(" y ")}, pero sus links de PayPhone siguen siendo los de antes.`
              : `Cambiaste el precio del paquete «${PACKAGE_NAMES[staleLinks[0]]}», pero su link de PayPhone sigue siendo el de antes.`}{" "}
            Un link de PayPhone cobra el monto con el que se creó: crea uno nuevo
            por el precio nuevo y pégalo en el paquete (más abajo). Mientras tanto,
            los agentes pagarían el monto anterior.
          </p>
        )}

        <form action={updateSettingsAction} className="mt-6" encType="multipart/form-data">
          <Card className="grid gap-4 p-6 sm:grid-cols-2">
            {NUMERIC_SETTINGS.map((name) => (
              <Field key={SETTINGS[name].key} label={LABELS[name]}>
                <input
                  name={SETTINGS[name].key}
                  type="number"
                  min={0}
                  defaultValue={values[name]}
                  className={inputBase}
                />
              </Field>
            ))}
          </Card>

          <Card className="mt-4 p-6">
            <h2 className="font-semibold">Costo de desbloquear una solicitud</h2>
            <p className="mt-1 text-sm text-muted">
              Créditos que gasta un agente al desbloquear los datos de contacto de
              una solicitud. Solo afecta los desbloqueos nuevos: los que ya se
              hicieron conservan su costo, y una devolución devuelve esa misma
              cantidad.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Solicitudes de compra (créditos)">
                <input
                  name={SETTINGS.unlockCostComprar.key}
                  type="number"
                  inputMode="numeric"
                  min={PRICING_LIMITS.unlockCost.min}
                  max={PRICING_LIMITS.unlockCost.max}
                  step={1}
                  defaultValue={unlockCosts.COMPRAR}
                  className={inputBase}
                />
              </Field>
              <Field label="Solicitudes de alquiler (créditos)">
                <input
                  name={SETTINGS.unlockCostAlquilar.key}
                  type="number"
                  inputMode="numeric"
                  min={PRICING_LIMITS.unlockCost.min}
                  max={PRICING_LIMITS.unlockCost.max}
                  step={1}
                  defaultValue={unlockCosts.ALQUILAR}
                  className={inputBase}
                />
              </Field>
            </div>
          </Card>

          <Card className="mt-4 p-6">
            <h2 className="font-semibold">Paquetes de créditos</h2>
            <p className="mt-1 text-sm text-muted">
              Precio en dólares y créditos de cada paquete. Los nombres no se
              pueden cambiar. Una compra que un agente ya envió a revisión
              conserva el precio y los créditos con que la pidió.
            </p>
            <div className="mt-4 space-y-5">
              {PACKAGE_ORDER.map((key) => {
                const pkg = packages[key];
                const setting = PACKAGE_SETTINGS[key];
                return (
                  <div key={key} className="rounded-card border border-border p-4">
                    <h3 className="text-sm font-semibold">Paquete {pkg.name}</h3>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <Field label="Precio (USD)">
                        <input
                          name={setting.price.key}
                          type="number"
                          inputMode="numeric"
                          min={PRICING_LIMITS.packagePrice.min}
                          max={PRICING_LIMITS.packagePrice.max}
                          step={1}
                          defaultValue={pkg.price}
                          className={inputBase}
                        />
                      </Field>
                      <Field label="Créditos que recibe el agente">
                        <input
                          name={setting.credits.key}
                          type="number"
                          inputMode="numeric"
                          min={PRICING_LIMITS.packageCredits.min}
                          max={PRICING_LIMITS.packageCredits.max}
                          step={1}
                          defaultValue={pkg.credits}
                          className={inputBase}
                        />
                      </Field>
                    </div>
                    <div className="mt-4">
                      <Field
                        label="Link de PayPhone"
                        hint={`Debe cobrar exactamente $${pkg.price}. Si cambias el precio, crea un link nuevo en PayPhone por el monto nuevo y pégalo aquí.`}
                      >
                        <input
                          name={setting.payphoneLink.key}
                          type="url"
                          defaultValue={payphoneLinks[key]}
                          className={inputBase}
                        />
                      </Field>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="mt-4 p-6">
            <h2 className="font-semibold">Métodos de pago</h2>
            <p className="mt-1 text-sm text-muted">
              Lo que ve el agente en la pantalla de compra de créditos, además
              del link de PayPhone de cada paquete.
            </p>

            <div className="mt-4 space-y-4">
              <Field
                label="QR de Deuna"
                hint="Sube una imagen para reemplazar la actual. Si lo dejas vacío, se mantiene la que ya está configurada."
              >
                {values.deunaQrImage && (
                  // eslint-disable-next-line @next/next/no-img-element -- data URI, no un asset estático
                  <img
                    src={values.deunaQrImage}
                    alt="QR de Deuna actual"
                    className="mb-3 h-40 w-40 rounded-card border border-border object-contain"
                  />
                )}
                <input
                  name={SETTINGS.deunaQrImage.key}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className={inputBase}
                />
              </Field>

              <Field
                label="Instrucciones adicionales"
                hint="Se muestra tal cual al agente en la pantalla de pago. No inventes datos bancarios: deja esto vacío hasta tener el método real."
              >
                <textarea
                  name={SETTINGS.paymentInstructions.key}
                  rows={4}
                  defaultValue={values.paymentInstructions}
                  className={inputBase}
                  placeholder="Ej: Transferencia a la cuenta X del banco Y a nombre de..."
                />
              </Field>
            </div>
          </Card>

          <Button type="submit" className="mt-5">
            Guardar configuración
          </Button>
        </form>
      </main>
    </>
  );
}
