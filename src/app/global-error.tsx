"use client";

// Último recurso: se muestra cuando falla la estructura general de la aplicación (el
// diseño raíz). Reemplaza toda la página, así que lleva su propio <html> y estilos
// mínimos propios, sin depender de nada que pueda haber fallado.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="es">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
          background: "#fbf9f4",
          color: "#1b1f1a",
          padding: "1rem",
        }}
      >
        <main style={{ maxWidth: "26rem", textAlign: "center" }}>
          <h1 style={{ fontSize: "1.5rem", margin: "0 0 0.5rem" }}>Algo salió mal</h1>
          <p style={{ margin: 0, color: "#555", fontSize: "0.95rem" }}>
            No pudimos cargar Propiedad Conecta. Inténtalo de nuevo; si el problema continúa,
            vuelve a intentarlo en unos minutos.
          </p>
          <div style={{ marginTop: "1.5rem" }}>
            <button
              type="button"
              onClick={reset}
              style={{
                padding: "0.6rem 1.2rem",
                borderRadius: "0.4rem",
                border: "none",
                background: "#173125",
                color: "#fff",
                fontSize: "0.95rem",
                cursor: "pointer",
              }}
            >
              Intentar de nuevo
            </button>
          </div>
          {error.digest && (
            <p style={{ marginTop: "1.25rem", fontSize: "0.75rem", color: "#888" }}>
              Código del error: {error.digest}
            </p>
          )}
        </main>
      </body>
    </html>
  );
}
