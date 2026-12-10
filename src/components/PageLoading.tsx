// Pantalla de carga de las páginas del panel. Next.js la muestra al instante
// mientras el servidor termina de armar la página nueva, así que al hacer clic
// algo cambia de inmediato en vez de quedarse la pantalla vieja congelada.
// Es solo una forma (barra de arriba y bloques grises): no consulta nada.
//
// Regla: Next.js solo la muestra cuando cambia la ruta HIJA directa de la
// carpeta donde está el `loading.tsx`. Por eso hace falta uno en cada carpeta
// que tiene rutas hijas (agent, agent/leads, admin/devoluciones…); con uno solo
// en `dashboard/`, moverse dentro de «agent» dejaba la pantalla vieja quieta.
// `src/lib/loadingBoundaries.test.ts` falla si se crea una carpeta con rutas
// hijas sin su `loading.tsx`.
export function PageLoading() {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="flex flex-1 flex-col">
      <span className="sr-only">Cargando…</span>
      <div className="border-b border-border bg-background-alt/80">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4">
          <div className="h-8 w-32 animate-pulse rounded-control bg-border motion-reduce:animate-none sm:h-10" />
          <div className="h-8 w-40 animate-pulse rounded-control bg-border motion-reduce:animate-none" />
        </div>
      </div>
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="h-8 w-56 animate-pulse rounded-control bg-border motion-reduce:animate-none" />
        <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-card border border-border bg-surface motion-reduce:animate-none" />
          ))}
        </div>
        <div className="mt-6 space-y-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="h-28 animate-pulse rounded-card border border-border bg-surface motion-reduce:animate-none" />
          ))}
        </div>
      </main>
    </div>
  );
}
