import { z } from "zod";
import { firstNamesSchema, lastNamesSchema } from "./personName";

export const agentRegisterSchema = z.object({
  firstNames: firstNamesSchema,
  lastNames: lastNamesSchema,
  email: z.string().email().max(160),
  password: z.string().min(8).max(72),
  phone: z.string().min(7).max(20),
  company: z.string().max(120).optional().or(z.literal("")),
  city: z.string().max(60).optional().or(z.literal("")),
});
export type AgentRegisterInput = z.infer<typeof agentRegisterSchema>;

export const loginSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(1).max(72),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const buyerRegisterSchema = z.object({
  firstNames: firstNamesSchema,
  lastNames: lastNamesSchema,
  email: z.string().email().max(160),
  password: z.string().min(8).max(72),
  phone: z.string().min(7).max(20),
  contactConsent: z.literal(true, {
    message: "Debes autorizar que los agentes puedan contactarte.",
  }),
});
export type BuyerRegisterInput = z.infer<typeof buyerRegisterSchema>;
