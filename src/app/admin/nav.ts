import { isDemoModeEnabled } from "@/lib/devFeatures";

const LINKS = [
  { href: "/admin", label: "Resumen" },
  { href: "/admin/metricas", label: "Métricas" },
  { href: "/admin/usuarios", label: "Usuarios" },
  { href: "/admin/solicitudes", label: "Solicitudes" },
  { href: "/admin/leads", label: "Leads vendidos" },
  { href: "/admin/devoluciones", label: "Devoluciones" },
  { href: "/admin/compras-creditos", label: "Compras de créditos" },
  { href: "/admin/pagos", label: "Pagos" },
  { href: "/admin/configuracion", label: "Configuración" },
];

// "Modo Demo" depende de una comprobación en cada petición.
export async function adminNavLinks() {
  return (await isDemoModeEnabled()) ? [...LINKS, { href: "/demo", label: "Modo Demo" }] : LINKS;
}
