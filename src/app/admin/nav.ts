import { isDemoModeEnabled } from "@/lib/demoMode";

export const ADMIN_NAV_LINKS = [
  { href: "/admin", label: "Resumen" },
  { href: "/admin/metricas", label: "Métricas" },
  { href: "/admin/usuarios", label: "Usuarios" },
  { href: "/admin/solicitudes", label: "Solicitudes" },
  { href: "/admin/leads", label: "Leads vendidos" },
  { href: "/admin/devoluciones", label: "Devoluciones" },
  { href: "/admin/compras-creditos", label: "Compras de créditos" },
  { href: "/admin/pagos", label: "Pagos" },
  { href: "/admin/configuracion", label: "Configuración" },
  ...(isDemoModeEnabled() ? [{ href: "/demo", label: "Modo Demo" }] : []),
];
