import Link from "next/link";
import Image from "next/image";
import { getCurrentUser } from "@/lib/auth";
import { buttonClasses } from "@/components/ui/Button";

export async function PublicNav() {
  const user = await getCurrentUser();
  const dashboardHref = user
    ? user.role === "AGENT"
      ? "/dashboard/agent/leads"
      : user.role === "ADMIN"
        ? "/admin"
        : "/dashboard/buyer"
    : null;

  // «Para agentes»: el agente va a su marketplace; quien no tiene cuenta de agente
  // (sin sesión, comprador o administrador) va al registro de agentes. Antes todos
  // iban al marketplace, que los devolvía a «Ingresar».
  const agentHref = user?.role === "AGENT" ? "/dashboard/agent/leads" : "/agente/registro";

  return (
    <header className="border-b border-border bg-background-alt/80 backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4">
        {/* Logueado: el logo lleva a su panel (mismo destino que "Mi
            cuenta"), no a la home pública. Sin sesión, mantiene "/". */}
        <Link href={dashboardHref ?? "/"} className="flex items-center">
          <Image
            src="/logo.png"
            alt="Propiedad Conecta"
            width={1079}
            height={299}
            priority
            className="h-8 w-auto sm:h-10"
          />
        </Link>
        <nav className="flex items-center gap-2">
          <Link href={agentHref} className="hidden text-sm text-muted hover:text-foreground sm:block">
            Para agentes
          </Link>
          {dashboardHref ? (
            <Link href={dashboardHref} className={buttonClasses("secondary", "sm")}>
              Mi cuenta
            </Link>
          ) : (
            <>
              <Link href="/login" className={buttonClasses("ghost", "sm")}>
                Ingresar
              </Link>
              <Link href="/buscar" className={buttonClasses("primary", "sm")}>
                <span className="sm:hidden">Publicar</span>
                <span className="hidden sm:inline">Publicar lo que busco</span>
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
