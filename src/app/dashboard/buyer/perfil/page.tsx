import { requireBuyer } from "@/lib/auth";
import { getBuyerContact } from "@/lib/services/buyerProfile";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { BUYER_NAV_LINKS } from "../nav";
import { BuyerContactForm } from "./BuyerContactForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mi perfil — Propiedad Conecta" };

export default async function BuyerProfilePage() {
  const user = await requireBuyer();
  const contact = await getBuyerContact(user.buyerProfileId!);

  return (
    <>
      <DashboardHeader userName={user.name} links={BUYER_NAV_LINKS} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">Mi perfil</h1>
        <p className="mt-2 text-sm text-muted">
          Aquí puedes cambiar cómo te contactan los agentes. Tu nombre y tu correo de acceso no se
          pueden cambiar desde aquí.
        </p>

        <Card className="mt-6 space-y-4 p-6">
          <div>
            <span className="block text-sm font-medium">Nombre</span>
            <p className="mt-1.5 rounded-control border border-border bg-background-alt px-3 py-2 text-sm">
              {user.name}
            </p>
            <p className="mt-1 text-xs text-muted">
              Los agentes solo ven tus nombres y la inicial de tu apellido hasta que compartas tu
              contacto.
            </p>
          </div>
          <div>
            <span className="block text-sm font-medium">Correo de acceso</span>
            <p className="mt-1.5 rounded-control border border-border bg-background-alt px-3 py-2 text-sm">
              {user.email}
            </p>
            <p className="mt-1 text-xs text-muted">Es el correo con el que entras a tu cuenta.</p>
          </div>
        </Card>

        <div className="mt-6">
          <BuyerContactForm defaults={contact} />
        </div>
      </main>
    </>
  );
}
