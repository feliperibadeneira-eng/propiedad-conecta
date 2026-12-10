"use client";

import { ErrorScreen } from "@/components/ErrorScreen";
import { buttonClasses } from "@/components/ui/Button";

// Se muestra cuando una página falla al cargarse. No enseña el detalle técnico del
// fallo (puede traer datos internos): solo el código que genera el servidor, para que
// el equipo pueda encontrarlo en los registros.
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorScreen
      title="Algo salió mal"
      code={error.digest}
      actions={
        <button type="button" onClick={reset} className={buttonClasses("primary", "md")}>
          Intentar de nuevo
        </button>
      }
    >
      <p>
        No pudimos cargar esta página. Inténtalo de nuevo; si el problema continúa, escríbenos
        indicando el código que aparece abajo.
      </p>
    </ErrorScreen>
  );
}
