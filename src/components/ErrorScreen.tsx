import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/Card";
import { buttonClasses } from "@/components/ui/Button";

// Pantalla de error con el aspecto del resto de la aplicación: la usan «página no
// encontrada» y el error de una página.
export function ErrorScreen({
  title,
  children,
  actions,
  code,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  // Código para pasarle a soporte (el que genera el servidor al fallar).
  code?: string;
}) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
      <Link href="/" className="mb-6 self-center">
        <Image src="/logo.png" alt="Propiedad Conecta" width={1079} height={299} className="h-10 w-auto" />
      </Link>
      <Card className="p-7 text-center">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <div className="mt-2 text-sm text-muted">{children}</div>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {actions}
          <Link href="/" className={buttonClasses(actions ? "secondary" : "primary", "md")}>
            Volver al inicio
          </Link>
        </div>
        {code && <p className="mt-5 text-xs text-muted-2">Código del error: {code}</p>}
      </Card>
    </main>
  );
}
