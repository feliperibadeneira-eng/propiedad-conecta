import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { PublicNav } from "@/components/PublicNav";
import { Card } from "@/components/ui/Card";
import { RegisterForm } from "./RegisterForm";

export const metadata = { title: "Registro de agentes — Propiedad Conecta" };

export default async function AgentRegisterPage() {
  // Un agente que ya tiene sesión no necesita registrarse otra vez.
  const user = await getCurrentUser();
  if (user?.role === "AGENT") redirect("/dashboard/agent/leads");

  return (
    <>
      <PublicNav />
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10">
        <Card className="p-7">
          <h1 className="text-2xl font-bold tracking-tight">
            Regístrate como agente
          </h1>
          <p className="mt-1 text-sm text-muted">
            Accede al marketplace de solicitudes de compradores y
            arrendatarios reales.
          </p>
          <RegisterForm />
          <p className="mt-4 text-center text-sm text-muted">
            ¿Ya tienes cuenta?{" "}
            <Link href="/login" className="text-accent hover:underline">
              Ingresa
            </Link>
          </p>
        </Card>
      </main>
    </>
  );
}
