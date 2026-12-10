import { z } from "zod";
import { AGENT_SHAREABLE_METHODS } from "@/lib/services/contactAccess";

// Los identificadores llegan desde el navegador: se validan antes de tocar la base.
export const contactReleaseIdSchema = z.string().uuid("Identificador inválido.");

// El agente elige cuáles de SUS medios comparte al aprobar.
export const approveContactReleaseSchema = z.object({
  methods: z
    .array(z.enum(AGENT_SHAREABLE_METHODS))
    .min(1, "Elige al menos un medio para compartir.")
    .transform((methods) => Array.from(new Set(methods))),
});
