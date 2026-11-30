# Cómo desplegar Propiedad Conecta a producción

Guía práctica para la primera puesta en producción. El pago sigue siendo
**manual** en esta etapa (revisión humana de comprobantes desde
`/admin/compras-creditos`) — todavía no hay ninguna pasarela de pago
(Payphone, Deuna, Stripe) conectada de verdad.

## Requisitos

- **Node 20+** y **npm** (el proyecto no usa pnpm/yarn).
- **PostgreSQL** — cualquier proveedor compatible (Neon, Vercel Postgres,
  Supabase, RDS, etc.). No hace falta instalar Postgres a mano: en local lo
  da `npm run db:start` (usa `prisma dev`).
- **Vercel** — el proyecto está pensado para desplegarse ahí (detecta
  Next.js automáticamente).
- **Dominio propio**: opcional. Vercel ya da una URL funcional
  (`tu-proyecto.vercel.app`) sin esto.

## Variables de entorno

Estas son **todas** las que el código realmente lee (verificado con
`grep -r "process.env" src/ prisma/`), no una lista aspiracional:

| Variable | ¿Para qué sirve? | ¿Necesaria en producción? | ¿Dónde se configura? |
|---|---|---|---|
| `DATABASE_URL` | Conexión a Postgres. La usa toda la app (`src/lib/db.ts`) y Prisma CLI (`prisma.config.ts`). | **Sí, obligatoria.** | Vercel → Settings → Environment Variables. La da tu proveedor de Postgres. |
| `SHADOW_DATABASE_URL` | Solo la usa Prisma CLI para *calcular* migraciones nuevas (`prisma migrate dev`) al desarrollar localmente. | **No.** Nunca se lee fuera de ese comando de desarrollo. | Solo en tu `.env` local. No la cargues en Vercel. |
| `STRIPE_SECRET_KEY` | La usa `src/lib/stripe.ts`, que hoy **no está conectado a ningún botón de la app** — es código dormido de una integración anterior. | **No, por ahora.** El flujo de créditos no depende de Stripe. | No hace falta configurarla. |
| `STRIPE_WEBHOOK_SECRET` | La usa `src/app/api/webhooks/stripe/route.ts`, mismo estado: dormido, sin uso activo. | **No, por ahora.** | No hace falta configurarla. |

`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` y `NEXT_PUBLIC_BASE_URL` aparecen en
`.env.example` pero **ningún archivo del código las lee hoy** (quedaron del
scaffold de Stripe). No hace falta configurarlas; se dejan documentadas acá
para que no generen confusión si las ves en `.env.example`.

### Variables solo para desarrollo local

No las cargues en Vercel ni en ningún servidor.

| Variable | ¿Para qué sirve? | Valor por defecto |
|---|---|---|
| `DEMO_MODE` | Con `on` habilita `/demo` y el ingreso de las cuentas demo de comprador y agente. | Apagado. |
| `SEED_PASSWORD` | Contraseña (12 caracteres o más) para las cuentas que crea `npm run db:seed`. | Se genera una y se muestra una sola vez. |
| `EVIDENCE_LOCAL_DIR` | Carpeta del almacenamiento local de evidencias. | `.data/` |

La demo y el almacenamiento local exigen además un entorno local demostrado:
`NODE_ENV` de desarrollo o de pruebas, sin las variables `VERCEL` ni
`VERCEL_ENV` (las define la plataforma) y con `DATABASE_URL` apuntando a
`localhost`, `127.0.0.1` o `[::1]`. En cualquier otro caso quedan apagados.

## Usar la base de producción sin dejar la URL en el historial

Sirve para aplicar migraciones y para consultar el estado de las cuentas. Los
scripts que crean o modifican cuentas **no escriben en bases remotas** (ver
«Dónde pueden escribir los scripts»).

La URL contiene la contraseña. No la escribas delante de un comando. Cárgala en
la terminal con una lectura oculta (pégala y pulsa Enter):

```bash
read -rs DATABASE_URL && export DATABASE_URL
```

Ejecuta los comandos que necesites y, al terminar, quítala:

```bash
unset DATABASE_URL
```

## Base de datos

### 1. Conectar Postgres de producción

Creá la base en tu proveedor (Neon, Vercel Postgres, Supabase...) y copiá su
cadena de conexión — normalmente ya viene con `?sslmode=require`. Esa es tu
`DATABASE_URL` de producción.

### 2. Migraciones

El script `build` del proyecto ya incluye el paso de migrar:

```json
"build": "prisma migrate deploy && next build"
```

Es decir: **no hace falta correr nada a mano** — cada vez que Vercel
construye el proyecto, aplica automáticamente las migraciones pendientes
contra la `DATABASE_URL` configurada, y recién después compila. Si alguna
vez necesitás aplicarlas manualmente (por ejemplo antes de crear el primer
admin), el comando es:

```bash
npx prisma migrate deploy
```

(con `DATABASE_URL` cargada como se explica arriba).

`prisma migrate deploy` **nunca borra datos** — solo aplica los cambios de
esquema pendientes, uno por uno, sin tocar filas existentes.

### 3. Qué NO correr en producción

**Nunca corras `npm run db:seed` contra la base de producción.** El script
de seed (`prisma/seed.ts`) empieza borrando **todos** los usuarios
(`prisma.user.deleteMany()`) y todo lo relacionado, para poder recrear datos
de ejemplo limpios en desarrollo. Es intencional y seguro en local, pero en
producción borraría cuentas reales de compradores, agentes y admin. Para
producción existe un mecanismo separado y no destructivo (ver siguiente
sección).

## Dónde pueden escribir los scripts

`create-first-admin.ts`, `secure-demo-accounts.ts` y el seed solo escriben en
una instancia **local y aislada**, y lo comprueban en cada conexión: no basta con
que la URL diga `localhost`. El proceso de este equipo que atiende la conexión
debe ser el propio servidor de base de datos:

- un PostgreSQL instalado en el equipo, o
- el de `prisma dev --detach` (el que inicia `npm run db:start`).

Se rechazan las bases remotas, los túneles y proxies (SSH, `port-forward`,
proxy de la nube), los contenedores, las réplicas y las instancias con
replicación o servidores externos. Hace falta la herramienta `lsof` (incluida en
macOS). Las pruebas automáticas aplican la misma regla. No hay ninguna variable
ni opción para saltársela.

**Consecuencia:** hoy no existe una forma admitida de crear el primer
administrador ni de asegurar las cuentas demo **en producción** con estos
scripts. Ese procedimiento está pendiente de definirse y autorizarse. Solo la
consulta de estado, de solo lectura, funciona contra una base remota.

## Primer administrador

Una base nueva arranca sin ningún usuario. Para crear la primera cuenta admin
en una instancia local existe `prisma/create-first-admin.ts` — un script aparte
de `seed.ts`, pensado específicamente para no borrar nada. Sin `--apply` solo
comprueba y muestra el destino:

```bash
npx tsx prisma/create-first-admin.ts "Tu nombre" "tu@email.com"
```

Para crear la cuenta, repite con el destino que mostró:

```bash
npx tsx prisma/create-first-admin.ts "Tu nombre" "tu@email.com" --apply --confirm-target=<destino>
```

Te va a mostrar una contraseña generada al azar, **una sola vez** —
guardala y entrá con esa cuenta en `/login`. Es seguro en cuanto a que:

- **No borra ni modifica usuarios existentes** — solo hace un `create`.
- **Es de una sola vez**: si ya existe cualquier cuenta con rol `ADMIN`, se
  niega a crear otra y no hace nada (para que no lo uses por accidente para
  ir sumando administradores sin control). Si más adelante necesitás un
  segundo admin, hacelo manualmente por ahora — todavía no hay una pantalla
  para promover el rol de un usuario existente.
- **No tiene ninguna contraseña hardcodeada** en el código — se genera al
  azar en cada ejecución y solo se muestra esa vez en la terminal.

## Cuentas demo existentes

Versiones anteriores del repositorio publicaban una contraseña común para las
cuentas de los dominios `@propiedadconecta.test` y `@propertymatch.test`.
Considérala **comprometida**: quitarla del código no cambia las cuentas que ya
existan en una base de datos.

Al desplegar el código actual, las cuentas demo de comprador y agente de ambos
dominios dejan de poder ingresar fuera de un entorno local. Una cuenta demo
**administradora no se bloquea sola**, para no dejarte sin acceso: hay que
asegurarla con este procedimiento.

El script toma `DATABASE_URL` del entorno, muestra el destino como
`usuario@host:puerto/base` y rechaza URL con parámetros que cambien ese destino.
Solo escribe con `--apply`, con `--confirm-target` igual al destino mostrado y
en una instancia local aislada (ver arriba). Contra una base remota, que exige
`sslmode=require`, `verify-ca` o `verify-full`, solo funciona el paso 1. Los
pasos 2 y 4 en producción están pendientes de un procedimiento autorizado.
Mientras tanto, un administrador real puede desactivar cuentas demo desde el
panel: eso borra sus sesiones, pero no cambia su contraseña.

1. Revisa el estado (solo lectura) y copia el destino:

   ```bash
   npx tsx prisma/secure-demo-accounts.ts
   ```

2. Si **no puedes entrar con ningún administrador real**, crea uno. La
   contraseña se muestra una sola vez. Siempre crea una cuenta nueva: no
   modifica, reactiva ni asciende ninguna existente.

   Cuando no hay ninguno activo (todos son demo o los reales están
   desactivados):

   ```bash
   npx tsx prisma/secure-demo-accounts.ts create-admin "Tu nombre" tu@correo.com --apply --confirm-target=<destino>
   ```

   Si hay administradores reales activos pero nadie puede entrar con ninguno
   (por ejemplo, porque se olvidaron las credenciales), añade la opción
   `--lost-access` con **todos** sus
   correos separados por comas. Queda registrado en la auditoría. Después,
   desactiva desde el panel las cuentas que ya no se usen.

   Si no hay ningún administrador, usa `prisma/create-first-admin.ts`.

3. **Entra en `/login`** con tu administrador real y comprueba que funciona.

4. Asegura las cuentas demo. El script pide la contraseña de ese
   administrador (sin mostrarla) y solo continúa si es correcta. Cambia la
   contraseña de cada cuenta demo por una aleatoria, la desactiva y borra sus
   sesiones, todo en una transacción:

   ```bash
   npx tsx prisma/secure-demo-accounts.ts secure --verified-admin=tu@correo.com --apply --confirm-target=<destino>
   ```

5. Repite el paso 1 y revisa en la base la actividad de esas cuentas.

No desactives administradores con SQL basándote en que exista otra fila con
rol `ADMIN`: eso no demuestra que puedas entrar con ella.

## Vercel

1. En [vercel.com](https://vercel.com/new), **Add New → Project** e
   importá el repositorio de GitHub de Propiedad Conecta.
2. Vercel detecta Next.js automáticamente — no hace falta tocar el
   Build Command ni el Install Command (`npm install` + `npm run build`,
   que ya incluye `prisma generate` vía `postinstall` y `prisma migrate
   deploy` vía `build`).
3. En **Settings → Environment Variables**, cargá únicamente
   `DATABASE_URL` (ver tabla arriba — es la única obligatoria).
4. **Deploy**. Vercel va a instalar dependencias, generar el cliente de
   Prisma, aplicar las migraciones contra tu Postgres de producción, y
   compilar el sitio.
5. Si preferís aplicar las migraciones antes del primer deploy (opcional,
   ya que el build las aplica solo), podés correr `prisma migrate deploy`
   manualmente como se explicó arriba.
6. El primer administrador de producción **no puede crearse todavía** con los
   scripts del repositorio (ver «Dónde pueden escribir los scripts»). Una base
   de producción nueva necesita antes un procedimiento autorizado.
7. Verificá que `https://tu-proyecto.vercel.app/admin` cargue y te pida
   login (no que muestre datos ni un error 500).

## Checklist post-deployment

- [ ] La aplicación abre (`/` carga sin error).
- [ ] Registro/login funciona (crear una cuenta compradora de prueba).
- [ ] Un usuario puede publicar una solicitud (`/buscar`).
- [ ] La solicitud aparece en el marketplace del agente.
- [ ] Un agente puede registrarse (`/agente/registro`).
- [ ] El agente puede ver solicitudes disponibles en `/dashboard/agent/leads`.
- [ ] Los filtros del marketplace funcionan (probar Operación/Tipo/Ciudad
      sin crashear).
- [ ] Los datos de contacto permanecen ocultos antes de desbloquear.
- [ ] El admin puede acceder a `/admin` con la cuenta creada arriba.
- [ ] El admin puede aprobar una compra de créditos en
      `/admin/compras-creditos`.
- [ ] Los créditos aparecen correctamente en el saldo del agente tras la
      aprobación.
- [ ] El agente puede desbloquear un lead (se descuentan los créditos
      correctos: 10 compra / 2 alquiler).
- [ ] El botón de WhatsApp y el link de email funcionan después del
      desbloqueo.
- [ ] El flujo de devolución de crédito funciona (solicitar → aprobar/
      rechazar desde `/admin/devoluciones`).

## Qué queda pendiente después de esto

- **Pagos**: siguen siendo 100% manuales (revisión humana de comprobantes).
  Conectar Payphone/Deuna es un paso futuro, deliberadamente fuera de esta
  etapa.
- **Instrucciones de pago**: configuralas en `/admin/configuracion` antes de
  invitar agentes reales — vienen vacías a propósito (nunca se inventó un
  número de cuenta o teléfono).
- **Dominio propio**: opcional, se agrega después en Vercel → Settings →
  Domains sin necesidad de redesplegar nada.
- **Segundo administrador**: hoy no hay pantalla para promover un usuario
  existente a admin ni para crear uno adicional de forma segura — solo el
  primero, vía el script de esta guía.
