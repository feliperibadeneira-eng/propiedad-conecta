// Comprueba con la firma de Vercel quién está ejecutando el build.
//
// Vercel entrega a cada build un token OIDC firmado (VERCEL_OIDC_TOKEN) que
// nombra el proyecto y el entorno: https://vercel.com/docs/oidc/reference
// La variable solo transporta el token; lo que prueba algo es la firma, que se
// verifica con las claves que publica Vercel.
//
// Lo que NO prueba: que el proceso corra dentro de Vercel. Quien consiga un
// token de producción del proyecto podría presentarlo desde otro equipo.
import { createPublicKey, verify, type JsonWebKey } from "crypto";
import { PrismaGuardError } from "./prismaPolicy";

export const VERCEL_ISSUER = "https://oidc.vercel.com";
const CLOCK_SKEW_SECONDS = 60;

export type VercelIdentity = { projectId: string; environment: string };
export type TokenCheck = {
  fetchJson?: (url: string) => Promise<unknown>;
  now?: number;
};

async function download(url: string): Promise<unknown> {
  // Sin seguir redirecciones: las claves solo pueden venir de esta dirección.
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function isVercelIssuer(issuer: unknown): issuer is string {
  if (typeof issuer !== "string") return false;
  if (issuer === VERCEL_ISSUER) return true;
  // Modo "Team": el emisor lleva el identificador del equipo.
  const prefix = `${VERCEL_ISSUER}/`;
  return issuer.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(issuer.slice(prefix.length));
}

export async function verifyVercelToken(
  token: string | undefined,
  { fetchJson = download, now = Date.now() }: TokenCheck = {},
): Promise<VercelIdentity> {
  const refuse = (reason: string): never => {
    throw new PrismaGuardError(`No se puede verificar que sea el build de Vercel: ${reason}.`);
  };
  if (!token) {
    return refuse(
      "falta VERCEL_OIDC_TOKEN (revisa «Secure backend access with OIDC federation» en el proyecto)",
    );
  }
  const parts = token.split(".");
  if (parts.length !== 3) refuse("el token no tiene el formato esperado");
  const decode = (part: string): Record<string, unknown> => {
    try {
      const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
      if (value && typeof value === "object") return value;
    } catch {
      // Se informa abajo.
    }
    return refuse("el token no se puede leer");
  };
  const header = decode(parts[0]);
  const claims = decode(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    refuse("el algoritmo o la clave no se admiten");
  }
  // El emisor decide de dónde se descargan las claves: solo puede ser Vercel.
  const issuer = claims.iss;
  if (!isVercelIssuer(issuer)) return refuse("el emisor no es Vercel");

  let keys: (JsonWebKey & { kid?: string })[] = [];
  try {
    const discovery = (await fetchJson(`${issuer}/.well-known/openid-configuration`)) as {
      jwks_uri?: unknown;
    };
    const location = discovery.jwks_uri;
    if (typeof location !== "string" || !location.startsWith(`${VERCEL_ISSUER}/`)) {
      refuse("las claves no las publica Vercel");
    }
    keys = ((await fetchJson(location as string)) as { keys: typeof keys }).keys;
  } catch (e) {
    if (e instanceof PrismaGuardError) throw e;
    refuse(`no se pudieron descargar las claves de Vercel (${(e as Error).message})`);
  }
  const key = keys?.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!key) return refuse("Vercel no publica la clave que firma el token");

  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  if (!verify("RSA-SHA256", signed, createPublicKey({ key, format: "jwk" }), signature)) {
    refuse("la firma del token no es válida");
  }
  const seconds = Math.floor(now / 1000);
  if (typeof claims.exp !== "number" || claims.exp < seconds - CLOCK_SKEW_SECONDS) {
    refuse("el token caducó");
  }
  if (typeof claims.nbf === "number" && claims.nbf > seconds + CLOCK_SKEW_SECONDS) {
    refuse("el token todavía no es válido");
  }
  const { project_id: projectId, environment } = claims;
  if (typeof projectId !== "string" || typeof environment !== "string") {
    return refuse("el token no indica el proyecto y el entorno");
  }
  return { projectId, environment };
}
