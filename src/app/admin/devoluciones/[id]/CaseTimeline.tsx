import { Card } from "@/components/ui/Card";
import type { CaseTimeline as CaseTimelineData } from "@/lib/refundTimeline";
import { formatDateTime } from "@/lib/format";

// Qué pasó y en qué orden entre la compra, el chat y el contacto, más los datos
// que ayudan a decidir. Solo lectura. Describe, no juzga: la decisión es del
// administrador.
export function CaseTimeline({ timeline }: { timeline: CaseTimelineData }) {
  return (
    <Card className="mt-6 p-5" role="region" aria-labelledby="case-timeline-title">
      <h2 id="case-timeline-title" className="font-semibold">
        Línea de tiempo
      </h2>
      <ol className="mt-3 space-y-1.5 text-sm">
        {timeline.events.map((e) => (
          <li key={e.key} className="flex flex-wrap gap-x-3">
            <time dateTime={e.at.toISOString()} className="w-36 shrink-0 text-xs text-muted-2">
              {formatDateTime(e.at)}
            </time>
            <span>{e.label}</span>
          </li>
        ))}
      </ol>
      <h3 className="mt-4 text-sm font-medium">Datos para la revisión</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
        {timeline.findings.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted-2">
        Los mensajes y las lecturas salen del chat de la plataforma. Lo que ocurra fuera de ella (llamadas,
        WhatsApp) no queda registrado.
      </p>
    </Card>
  );
}
