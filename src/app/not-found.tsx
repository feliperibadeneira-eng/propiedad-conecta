import type { Metadata } from "next";
import { ErrorScreen } from "@/components/ErrorScreen";

export const metadata: Metadata = { title: "Página no encontrada — Propiedad Conecta" };

export default function NotFound() {
  return (
    <ErrorScreen title="No encontramos esta página">
      <p>
        Puede que el enlace esté incompleto o que la página ya no exista. Revisa la dirección o
        vuelve al inicio.
      </p>
    </ErrorScreen>
  );
}
