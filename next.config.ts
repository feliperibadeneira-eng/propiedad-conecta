import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // El navegador no debe adivinar tipos: un archivo subido nunca puede
  // terminar interpretado como HTML o script.
  async headers() {
    return [
      { source: "/:path*", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }] },
    ];
  },
  compiler: {
    // Marca el código que compiló Next.js. src/lib/databaseConnection.ts la usa:
    // lo que se ejecuta sin compilar (scripts, pruebas) siempre tiene que
    // demostrar que la base es local, sean cuales sean sus variables.
    defineServer: { __COMPILED_BY_NEXT__: true },
  },
  experimental: {
    // Default de Next es 1MB; insuficiente para una foto de comprobante de
    // pago tomada con el celular. El límite real que ve el agente (5MB) se
    // valida en submitCreditPurchaseAction — esto solo evita que Next
    // rechace el body antes de que esa validación corra.
    serverActions: { bodySizeLimit: "8mb" },
  },
};

export default nextConfig;
