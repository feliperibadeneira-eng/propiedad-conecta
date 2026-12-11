import { Check, Minus, X } from "lucide-react";
import type { MatchReason, MatchReasonTone } from "@/lib/services/propertyMatching";

const STYLE: Record<MatchReasonTone, { icon: typeof Check; className: string; label: string }> = {
  good: { icon: Check, className: "text-accent-2", label: "Coincide" },
  partial: { icon: Minus, className: "text-muted", label: "Coincide en parte" },
  bad: { icon: X, className: "text-danger", label: "No coincide" },
};

// Por qué una propiedad encaja (o no) con una solicitud, una línea por factor. El
// icono se acompaña de un texto oculto para quien usa lector de pantalla.
export function MatchReasons({ reasons }: { reasons: MatchReason[] }) {
  if (reasons.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 text-sm">
      {reasons.map((r) => {
        const { icon: Icon, className, label } = STYLE[r.tone];
        return (
          <li key={r.key} className={`flex items-start gap-1.5 ${className}`}>
            <Icon size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              <span className="sr-only">{label}: </span>
              {r.text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
