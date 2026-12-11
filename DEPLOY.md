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
| `DEPLOY_AUTH_PUBLIC_KEY` | Clave pública con la que el build verifica la autorización de migraciones. | **Sí, para aplicar migraciones** (ver «Migraciones en producción»). | Vercel, solo en el entorno de producción. La genera `npm run deploy:keygen`. |
| `VERCEL`, `VERCEL_ENV` | Indican al build dónde se ejecuta. | **Sí.** | Las pone Vercel; las variables de sistema del proyecto deben estar activadas. |
| `VERCEL_OIDC_TOKEN` | Token firmado por Vercel que identifica el proyecto y el entorno del build. | **Sí, en cada build de producción.** | Lo pone Vercel («Secure backend access with OIDC federation»). No lo configures a mano. |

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
`VERCEL_ENV` (las define la plataforma), y una conexión comprobada con una base
local (ver «Qué puede conectarse a qué»). En cualquier otro caso quedan
apagados. Con `next start` están siempre apagados.

## Qué puede conectarse a qué

| Cómo se ejecuta | Base admitida |
|---|---|
| `npm run dev`, `npm run start`, pruebas y scripts | Solo una instancia local aislada demostrada |
| `npm run db:*`, seed y scripts de administradores al escribir | Solo una instancia local aislada demostrada |
| `npx prisma …` que modifica datos, con la configuración del proyecto | Solo una instancia local aislada demostrada (excepción: `migrate deploy` autorizado en Vercel) |
| `npx prisma migrate status` y `secure-demo-accounts.ts` sin `--apply` | Cualquiera: solo consultan |
| `npm run build` fuera de la producción de Vercel | Ninguna: no abre conexiones para migrar |
| Aplicación desplegada en Vercel | La de su `DATABASE_URL`, sin comprobación |

«Instancia local aislada demostrada» no significa que la URL diga `localhost`.
En cada conexión se comprueba:

1. **Antes de conectar**, que quien escucha en ese puerto es un PostgreSQL de este
   equipo o el servidor de `prisma dev --detach` (el que inicia
   `npm run db:start`).
2. **Ya conectado**, que el proceso del otro extremo es el propio motor que
   responde, y que no es una réplica ni tiene replicación o servidores externos.

Se rechazan las bases remotas y los túneles y proxies en `localhost` antes de
que la conexión salga hacia ellos. Los contenedores tampoco se admiten
(comprobado por el nombre del proceso, no con Docker real). Ninguna variable ni
opción del proyecto desactiva la comprobación; sus límites están en
«Limitaciones de las protecciones».

Requisitos: `lsof` y el servidor ejecutándose con tu mismo usuario (un
PostgreSQL instalado como servicio de otro usuario no se puede comprobar y se
rechaza). Solo se ha probado en macOS. No funciona en Windows ni con URL
`[::1]`.

## Consultar la base de producción sin dejar la URL en el historial

Desde tu equipo solo se admiten consultas. La URL contiene la contraseña: no la
escribas delante de un comando. Cárgala en la terminal con una lectura oculta
(pégala y pulsa Enter):

```bash
read -rs DATABASE_URL && export DATABASE_URL
```

Ejecuta la consulta y, al terminar, quítala:

```bash
unset DATABASE_URL
```

No uses `npx prisma db pull`, `db execute` ni `studio` para consultar
producción: cuentan como comandos que pueden modificar y se rechazan.

## Base de datos

### 1. Conectar Postgres de producción

Crea la base en tu proveedor (Neon, Vercel Postgres, Supabase...) y copia su
cadena de conexión (normalmente ya incluye `?sslmode=require`). Esa es tu
`DATABASE_URL` de producción. Configúrala en Vercel; no la guardes en tu `.env`.

### 2. Migraciones en local

```bash
npm run db:migrate   # crea una migración y la aplica (prisma migrate dev)
```

También `db:deploy`, `db:status`, `db:push`, `db:reset` y `db:studio`. Solo
trabajan contra tu base local y rechazan `--url`, `--schema` y `--config`.

### Migraciones en producción

El build ya **no** ejecuta `prisma migrate deploy` por su cuenta:

```json
"build": "tsx scripts/deploy-migrations.ts && next build"
```

Fuera del entorno de producción de Vercel (equipo local, preview) ese paso no
abre ninguna conexión. En producción aplica migraciones solo si se cumple todo:

1. El build presenta un `VERCEL_OIDC_TOKEN` firmado por Vercel, de entorno
   `production`. Sin él **el build falla, aunque no haya nada pendiente**.
2. El repositorio contiene `prisma/deploy-authorization.json` firmado con tu
   clave, y su firma se verifica con `DEPLOY_AUTH_PUBLIC_KEY`.
3. La autorización no ha caducado (72 horas), es para ese proyecto y esa base, y
   nombra **exactamente** las migraciones pendientes, con el mismo SQL.

Si no hay migraciones pendientes no hace falta autorización. Si el build falla,
Vercel no publica esa versión.

**Preparación (una sola vez), antes de fusionar esta versión:**

1. En Vercel, activa las variables de sistema y revisa «Secure backend access
   with OIDC federation» (Settings → Security).
2. En tu equipo, crea la clave. Te pide una contraseña de 12 caracteres o más y
   la guarda cifrada en `~/.propiedad-conecta/deploy-key.pem`:

   ```bash
   npm run deploy:keygen
   ```

3. Copia la clave pública que muestra a Vercel como `DEPLOY_AUTH_PUBLIC_KEY`,
   **solo para producción**. Guarda la clave privada y la contraseña fuera del
   repositorio.

**En cada despliegue con migraciones:**

1. Autoriza las migraciones pendientes (si no sabes cuáles son, el build
   fallido las enumera). Pide la base como `host:puerto/base`, el ID del proyecto
   (`prj_…`), la palabra `AUTORIZO` y la contraseña de la clave. No se conecta a
   nada:

   ```bash
   npm run deploy:authorize -- 20261130120000_add_evidence_files
   ```

2. Revisa y commitea `prisma/deploy-authorization.json`, y despliega antes de que
   caduque.

**Si una migración falla a medias** en producción, estas herramientas no la
reparan: `prisma migrate resolve` contra una base remota se rechaza. Hace falta
un procedimiento manual con tu proveedor.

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
una instancia local aislada demostrada (ver «Qué puede conectarse a qué»). Las
pruebas automáticas aplican la misma regla.

**Consecuencia:** hoy no existe una forma admitida de crear el primer
administrador ni de asegurar las cuentas demo **en producción** con estos
scripts. Ese procedimiento está pendiente de definirse y autorizarse. Solo la
consulta de estado, de solo lectura, funciona contra una base remota.

## Limitaciones de las protecciones

Evitan **accidentes** en los flujos del proyecto. No son una barrera de
seguridad contra quien tenga las credenciales de producción o pueda ejecutar
otro código. En concreto:

- Prisma con otra configuración no pasa por la protección: `--config otro.ts`,
  ejecutarlo desde otra carpeta con su propia configuración, o añadir
  `prisma7.config.*` o `prisma.config.js` (Prisma los carga **antes** que
  `prisma.config.ts`; una prueba falla si aparecen).
- `psql`, un script propio con `pg`, o modificar el código o `NODE_OPTIONS`
  tampoco pasan por ella.
- Una aplicación compilada que se arranque sin la CLI de Next.js (un servidor
  propio) se trata como desplegada y no comprueba la base.
- `next build` no comprueba la base. Hoy no abre ninguna conexión al compilar
  (comprobado con URL remota y por túnel); una página nueva que consultara la
  base durante la compilación lo haría sin comprobar.
- El token OIDC demuestra que Vercel lo emitió para el proyecto, no que el
  proceso corra dentro de Vercel. Quien obtenga un token de producción **y**
  tenga una autorización vigente podría intentar migrar desde otro equipo. La
  comprobación de que el equipo es Amazon Linux solo frena descuidos.
- Quien administre el proyecto de Vercel puede cambiar la clave pública. Quien
  pueda cambiar el código puede quitar las comprobaciones: protege la rama y
  revisa los cambios.
- **Nada de esto se ha probado en Vercel real**: ni el token, ni la detección
  del build, ni que la aplicación desplegada conecte. Antes de producción,
  comprueba un despliegue de preview **con una base que no sea la de
  producción** (el build de preview no verifica el token ni migra).

**Arquitectura recomendada** (no implementada): no tener credenciales de
producción en equipos de desarrollo; usar en la aplicación un usuario de base
sin permisos para cambiar el esquema; y migrar con otro usuario desde un trabajo
de CI con aprobación manual, fuera del build de Vercel.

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
2. Vercel detecta Next.js automáticamente: no cambies el Build Command ni el
   Install Command (`npm install` ejecuta `prisma generate` vía `postinstall`, y
   `npm run build` incluye el paso de migraciones).
3. En **Settings → Environment Variables**, carga `DATABASE_URL` y, para
   producción, `DEPLOY_AUTH_PUBLIC_KEY`.
4. Completa «Migraciones en producción». En una base nueva todas las migraciones
   están pendientes y hay que autorizarlas todas.
5. **Deploy**. Vercel instala dependencias, aplica las migraciones autorizadas y
   compila el sitio.
6. El primer administrador de producción **no puede crearse todavía** con los
   scripts del repositorio (ver «Dónde pueden escribir los scripts»). Una base
   de producción nueva necesita antes un procedimiento autorizado.
7. Verificá que `https://tu-proyecto.vercel.app/admin` cargue y te pida
   login (no que muestre datos ni un error 500).

## Checklist post-deployment

- [ ] La aplicación abre (`/` carga sin error).
- [ ] Registro/login funciona (crear una cuenta compradora de prueba).
- [ ] El límite de intentos de ingreso funciona: con la cuenta compradora de
      prueba, tras 5 contraseñas incorrectas seguidas el siguiente intento
      muestra «Demasiados intentos fallidos…» aunque la contraseña sea la
      correcta, y a los 15 minutos vuelve a entrar. Hazlo solo con esa cuenta
      de prueba: bloquea el correo 15 minutos (no lo pruebes con la de
      administrador).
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
- [ ] Tras desbloquear, en «Mis leads» el contacto del comprador sigue
      oculto (ni teléfono, ni correo, ni botones de WhatsApp o Email) y
      aparece el botón «Ver contacto».
- [ ] Al pulsar «Ver contacto» y confirmar, aparecen el teléfono, el correo y
      los botones de WhatsApp y Email, en la lista y en el detalle del lead.
      (Las compras hechas antes del 9 dic 2026 04:00 UTC muestran el contacto
      como siempre.)
- [ ] El flujo de devolución de crédito funciona (solicitar → aprobar/
      rechazar desde `/admin/devoluciones`).
- [ ] Advertencia sobre datos de contacto en las fotos (sin migración). Con una
      cuenta de agente de prueba:
  - [ ] Al crear una propiedad (`/dashboard/agent/propiedades/nueva`), bajo
        «Fotos» aparece el aviso amarillo «No incluyas nombres de agencias,
        logos, teléfonos ni otros datos de contacto en las fotos…».
  - [ ] En la edición de una propiedad, el mismo aviso aparece encima del botón
        para subir fotos.
  - [ ] En el detalle de un lead comprado, la política «Protección del lead»
        termina con «La devolución no es válida si alguna foto de una propiedad
        que compartiste con este comprador incluye nombres de agencias, logos,
        teléfonos u otros datos de contacto.»
- [ ] Chat de administrador (sin migración: no hace falta `deploy:authorize`).
      Desde `/admin/devoluciones`, «Ver conversación y expediente →» abre el
      caso `/admin/devoluciones/<id>` con solo lectura: reclamo, conversación,
      historial de estados y contactos revelados, con las horas en Ecuador.
      Comprueba, con un caso real o de prueba:
  - [ ] Abrir el caso **no** marca mensajes como leídos: el agente y el comprador
        siguen viendo sus «mensajes sin leer» igual que antes.
  - [ ] Si el lead tiene una propiedad compartida que no figura en el chat (se
        compartió antes de que el envío dejara mensaje y copia), el caso la
        muestra en «Propiedades compartidas sin mensaje en el chat» con los datos
        de hoy y, si la propiedad cambió después de compartirse, el aviso con la
        fecha del cambio. Si no hay ninguna, esa sección no aparece.
  - [ ] Cada vez que se abre el caso (y cada página de «Ver mensajes anteriores»)
        queda una fila `ADMIN_CHAT_VIEWED` en el registro de auditoría con el
        usuario administrador, la devolución y la cantidad de mensajes, sin el
        texto de los mensajes.
  - [ ] Un agente o comprador que pegue la dirección del caso no ve nada (lo
        redirigen a su panel), y un id de lead o de conversación en lugar del id
        de la devolución da «no encontrado».
  - [ ] El aviso «Si se solicita una devolución de este lead, el equipo de
        administración puede revisar esta conversación.» aparece en el chat del
        agente y en el del comprador.
- [ ] Revisión fiel del chat para el administrador (la migración de esta parte ya
      está aplicada). Con un caso de prueba:
  - [ ] En el caso, la línea «Aquí se solicitó la devolución» separa lo anterior
        de lo posterior e indica cuántos mensajes hay después.
- [ ] Compartir una propiedad deja una copia para el administrador (sin
      migración: no hace falta `deploy:authorize`). Con una cuenta de agente de
      prueba, un lead comprado con chat y una propiedad disponible:
  - [ ] Al pulsar «Enviar» en una propiedad de «Tus propiedades» aparece
        «Compartió «<título>».» en el chat del agente y en el del comprador, el
        comprador tiene un mensaje sin leer más y la propiedad queda como
        «Compartida».
  - [ ] Pulsar «Enviar» otra vez (o hacer doble clic) no crea un segundo mensaje.
  - [ ] Si el agente edita esa propiedad (título, precio o estado) o borra una
        foto, y después se solicita la devolución de ese lead, el caso del
        administrador muestra la propiedad con «Datos guardados al compartirse» y
        el cambio con el valor de antes y el de ahora.
  - [ ] Si se envían más de 10 mensajes en un minuto, el botón muestra el aviso de
        que se va demasiado rápido en vez de una página de error.
- [ ] Fotos originales para el administrador (lleva una migración: la columna
      `retiredAt` de `PropertyImage`, así que hace falta `deploy:authorize` con
      el nombre de esa migración antes de que el despliegue pueda publicarse).
      Con una cuenta de agente de prueba, un lead comprado con chat y una
      propiedad con 3 fotos:
  - [ ] Compartir la propiedad («Enviar») y, en la edición de la propiedad,
        pulsar «Eliminar» en una foto: desaparece de la galería del agente, que
        lee debajo «…se conserva para la revisión de devoluciones».
  - [ ] Pedir la devolución de ese lead. En `/admin/devoluciones/<id>`, el
        mensaje de la propiedad muestra «Fotos que se compartieron (3)» con las
        tres miniaturas, la eliminada con «Retirada el …», y cada miniatura abre
        la foto completa en otra pestaña.
  - [ ] Subir otra foto a esa propiedad después de compartirla: en el caso
        aparece en «Fotos agregadas después de compartir», y el cambio sale en
        la lista «La propiedad cambió después de compartirse» (Fotos: 3 → 3 (1
        retirada, 1 nueva)).
  - [ ] Con la cuenta de otro agente, abrir la dirección de una de esas fotos
        (`/api/propiedades/fotos/<id>`): no la muestra.

- [ ] Visor de propiedades compartidas para el comprador (no lleva migración;
      se despliega después de que la migración de las fotos originales ya esté
      aplicada). Con un comprador de prueba, un lead comprado con chat y una
      propiedad de 3 fotos compartida con «Enviar»:
  - [ ] En la solicitud del comprador, la tarjeta de la propiedad compartida
        muestra la miniatura y «Ver propiedad»; al pulsarla se abre una ventana
        encima de la página con las fotos (flechas y miniaturas), título,
        precio, ubicación y características, sin la descripción. Se cierra con
        la X, con Escape o con un clic en el fondo.
  - [ ] En el chat, el mensaje de la propiedad compartida tiene su propio
        «Ver propiedad» que abre la misma ventana.
  - [ ] Antes de pedir devolución: si el agente cambia el precio o sube otra
        foto, el comprador ve el cambio.
  - [ ] Pedir la devolución de ese lead (desde la cuenta del agente). Después, si
        el agente cambia el título, el precio o las fotos, el comprador sigue
        viendo lo que se compartió, con la nota «Versión compartida el …», y el
        título del mensaje en el chat tampoco cambia.
  - [ ] Con otra cuenta de comprador, abrir `/api/propiedades/fotos/<id>` de una
        de esas fotos: no la muestra.

- [ ] Mensaje claro al pedir una devolución y línea de tiempo del caso (no
      lleva migración y no cambia ninguna regla: quién puede pedir una
      devolución y cuándo es exactamente igual que antes). Con un agente de
      prueba y un lead comprado:
  - [ ] Sin marcar «Contacté al lead», pedir la devolución «El usuario no
        respondió»: el mensaje dice «Primero marca "Contacté al lead"…», no el
        texto largo con tres causas.
  - [ ] Marcar «Contacté al lead» y volver a pedirla enseguida: el mensaje dice
        «Todavía no pasaron las 48 horas…» y la fecha y hora exactas (hora de
        Ecuador) desde las que se podrá. En la ficha del lead, el aviso de
        arriba dice la misma fecha.
  - [ ] Con un lead donde el agente ya compartió su contacto, pedir «El
        usuario no respondió» o «Lead no válido»: el mensaje dice que ya
        compartió su contacto y que solo queda «Error de la plataforma».
  - [ ] Con un lead ya liberado: el mensaje dice que ya no está activo y su
        estado.
  - [ ] Como administrador, abrir una devolución con chat: sobre la
        conversación aparece la tarjeta «Línea de tiempo» con la compra,
        «Contacté al lead», el primer mensaje del agente, cuándo el comprador
        abrió la conversación, su primer mensaje, si el agente vio el contacto
        y la solicitud, en orden. Debajo, «Datos para la revisión» con las
        horas entre el primer mensaje y la devolución.
  - [ ] En un lead donde el comprador no escribió, la tarjeta lo dice. En un
        lead anterior a «Ver contacto», avisa que no hay registro de cuándo
        el agente vio el contacto.
  - [ ] Abrir el caso no marca ningún mensaje como leído (el agente sigue viendo
        sus mensajes como no leídos por el comprador).

- [ ] Sin botón «Contacté al lead»: el lead pasa a «Contactada» con el primer
      mensaje del agente (no lleva migración; cambia la forma de empezar el plazo
      de la devolución «no respondió», no el plazo). Con un agente de prueba y un
      lead recién comprado:
  - [ ] En «Mis leads» y en la ficha del lead ya no hay botón «Contacté al lead».
        «Marcar cita agendada» sigue ahí.
  - [ ] En la ficha, el texto de la garantía dice que escriba al comprador por el
        chat (el plazo cuenta desde su primer mensaje).
  - [ ] Pedir la devolución «El usuario no respondió» sin haber escrito: el
        mensaje dice «Primero escríbele al comprador por el chat…».
  - [ ] Enviar un mensaje de texto en el chat: el lead pasa a «Contactada»
        (filtro «Contactados» de «Mis leads»). Enviar un segundo mensaje no
        cambia nada.
  - [ ] En otro lead, compartir una propiedad con «Enviar» también lo pasa a
        «Contactada».
  - [ ] Volver a pedir la devolución justo después: el mensaje dice «Todavía no
        pasaron las 48 horas desde tu primer mensaje…» con la fecha exacta.
  - [ ] Un mensaje del comprador no cambia el estado del lead.
  - [ ] En el expediente del administrador, la línea de tiempo muestra «El lead
        pasó a "Contactada"» junto al primer mensaje del agente.
- [ ] Esquinas apenas redondeadas (solo cambia el aspecto: no lleva migración ni
      cambia ninguna regla). Botones, campos, etiquetas y avisos: 6 px; tarjetas,
      ventanas, fotos y bloques con borde: 7 px. Recorrer, con un agente y un
      comprador de prueba:
  - [ ] Ingreso, marketplace, «Mis leads» y la ficha del lead: tarjetas, campos y
        botones redondeados de forma pareja, sin esquinas rectas sueltas.
  - [ ] Una ventana (por ejemplo «Solicitar devolución»): redondeada, y su
        contenido no se sale por las esquinas.
  - [ ] Fotos de una propiedad (lista, detalle y visor del comprador): sin
        esquinas que sobresalgan del marco.
  - [ ] Burbujas del chat, etiquetas de estado y avisos de error: redondeados.
  - [ ] Nada de lo anterior cambió de tamaño ni de lugar.

- [ ] Pantalla de carga al hacer clic en el panel del agente y del comprador (solo
      cambia lo que se ve mientras se espera: no lleva migración ni cambia
      ninguna regla). Con un agente y un comprador de prueba, hacer clic en cada
      enlace del menú y en cada ficha:
  - [ ] Agente: Marketplace → Mis propiedades → Créditos → Mi perfil → Mis leads.
        Al hacer clic la dirección cambia y aparecen los bloques grises de
        inmediato, sin quedarse la pantalla anterior quieta.
  - [ ] Agente: de «Mis leads» a la ficha de un lead, y de «Mis propiedades» a
        una propiedad y a «Nueva propiedad»: lo mismo.
  - [ ] Comprador: de «Mis solicitudes» a una solicitud: lo mismo.
  - [ ] Administrador: de «Devoluciones» al detalle de un caso: lo mismo (antes
        la lista se quedaba quieta).
  - [ ] Al terminar de cargar, la página real reemplaza los bloques grises sin
        que nada salte de lugar.

- [ ] Contacto externo por solicitud (no lleva migración). El comprador ya NO ve el
      teléfono, el WhatsApp ni el correo del agente al desbloquear el lead: debe pedirlo
      y el agente aprobarlo. Aplica a todas las compras, sin fecha de corte. Probar con un
      comprador y un agente de prueba (no con cuentas reales):
  - [ ] Comprador: en «Agentes conectados» ya no hay botones de WhatsApp, Llamar ni Email;
        aparece «Solicitar contacto externo». Al pulsarlo se lee el aviso y se envía; queda
        «Solicitud enviada» con la opción de cancelarla.
  - [ ] Agente: en «Mis leads» aparece arriba «Tienes 1 solicitud de contacto externo
        pendiente» y, dentro de la tarjeta del lead (y en la ficha), el bloque con
        «Aprobar…» y «Rechazar». El aviso de aprobar dice que ya no podrá pedir la
        devolución por «no respondió» ni por «mala calidad», solo por «Error de la
        plataforma».
  - [ ] Agente aprueba marcando solo uno o dos medios: el comprador ve únicamente esos, y
        el agente ve el teléfono del comprador. Quedan registradas la solicitud y la
        aprobación.
  - [ ] Agente rechaza: el comprador ve «prefirió seguir por el chat» con la fecha desde la
        que podrá volver a pedirlo (24 horas después); pasado ese plazo puede pedirlo otra vez.
  - [ ] Un lead devuelto o liberado ya no permite pedir el contacto externo.
  - [ ] En la ventana de aprobar, un medio que el agente no tiene registrado aparece
        desmarcado y sin poder elegirse (el WhatsApp se agrega en «Mi perfil»).
  - [ ] Los avisos de la solicitud se guardan, pero hoy ninguna pantalla los muestra (no hay
        campanita): el agente se entera por «Mis leads». Queda para cuando haya correo.

- [ ] Chat cerrado mientras hay una devolución solicitada (no lleva migración).
      Con un agente y un comprador de prueba que tengan una conversación:
  - [ ] Antes de pedir la devolución, los dos pueden escribir con normalidad.
  - [ ] El agente pide una devolución (cualquier categoría): en su ficha del lead,
        la caja de escritura se reemplaza por un aviso, y los botones «Enviar» de
        «Tus propiedades» pasan a «No disponible» (las ya compartidas siguen como
        «Compartida»). Los mensajes anteriores se siguen leyendo.
  - [ ] El comprador, con su pantalla de la solicitud ya abierta, ve el mismo aviso
        en pocos segundos, sin recargar, y no puede escribir.
  - [ ] El administrador sigue viendo toda la conversación en el caso.
  - [ ] El administrador rechaza la devolución: el chat se vuelve a abrir para los
        dos y se puede escribir otra vez.
  - [ ] El administrador aprueba otra devolución: el chat queda cerrado, con el
        aviso de que el lead ya no está activo.
  - [ ] Un lead que el agente libera también deja el chat cerrado.

- [ ] Teléfonos bloqueados en el chat y en los textos de una propiedad, y español
      neutro sin voseo (no lleva migración ni `deploy:authorize`). Con un agente y un
      comprador de prueba que tengan una conversación:
  - [ ] En el chat, escribir «Llámame al 099 123 4567» (el agente y el comprador): no
        se envía y aparece «No puedes compartir un teléfono por el chat…».
  - [ ] En el chat, «Mi presupuesto máximo es 1850000» y «Busco hasta $150.000, de 120
        m2» sí se envían.
  - [ ] Un correo o un enlace siguen bloqueados como antes.
  - [ ] «Enviar» una propiedad con el comentario «llámame al 0998887766»: no se envía
        y la propiedad no queda compartida.
  - [ ] Crear o editar una propiedad con el título «Casa — llámame al 099 123 4567»: el
        formulario marca el título con «El título no puede incluir teléfonos, correos
        ni enlaces.» Lo mismo en «Sector» y en «Descripción».
  - [ ] Un título normal como «Departamento 2 hab 85 m2 desde $120.000» se guarda.
  - [ ] En el diálogo de devolución se lee «Selecciona un motivo» y «Cuéntanos qué
        pasó»; en «Créditos» (con QR de Deuna configurado) «También puedes pagar con
        Deuna».
  - [ ] Las propiedades que ya tenían un teléfono en el título no cambian hasta que
        se editen (el filtro actúa al guardar).

- [ ] Administración: filtros de «Solicitudes» y datos del comprador en «Devoluciones» (solo
      cambia la interfaz y lo que se lee: no lleva migración ni `deploy:authorize`). Con una
      cuenta de administrador:
  - [ ] En «Solicitudes», escribir «quito» y pulsar «Filtrar» (con «Estado» en «Todos») ya
        no da una página de error: muestra las solicitudes de Quito y «N solicitudes con
        estos filtros».
  - [ ] Los filtros «Estado», «Operación», «Tipo», «Ciudad», «Sector», «Habitaciones mín.»
        y «Ordenar por» (más recientes / más antiguas) funcionan, solos y combinados;
        «Limpiar» vuelve a la lista completa. «Buscar» encuentra por nombre, correo o
        teléfono del comprador.
  - [ ] El marketplace del agente se ve y filtra igual que antes.
  - [ ] En «Devoluciones», cada solicitud muestra bajo el nombre el teléfono y el correo del
        usuario.
  - [ ] Al abrir «Ver conversación y expediente», aparece la tarjeta «Datos del comprador»:
        nombre completo, correo y teléfono de la cuenta, desde cuándo es usuario, lo que
        escribió en esa solicitud, y cuántas solicitudes, leads comprados y devoluciones
        (pedidas y aprobadas) tiene. Una cuenta desactivada lo indica.
  - [ ] Español neutro: en la configuración de pagos se lee «deja esto vacío», y no queda
        voseo en los avisos de devolución.

- [ ] Nombre(s) y apellido(s) por separado, y el agente ve «Luis M...» hasta tener
      el contacto del comprador (lleva una migración: las columnas `firstNames` y
      `lastNames` de `User`, vacías y sin tocar ningún dato; hace falta
      `deploy:authorize` con `20261210120000_add_user_first_last_names` antes de
      que el despliegue pueda publicarse). Con un agente y un comprador de prueba
      nuevos (no las cuentas demo):
  - [ ] Registro del comprador y del agente: casillas «Nombre(s)» y
        «Apellido(s)», las dos obligatorias. Escribir números, un correo o una
        dirección web en cualquiera de las dos se rechaza con un aviso.
  - [ ] Con el comprador, `/buscar`: el nombre aparece como texto (el de la cuenta)
        y ya no hay casilla para escribirlo. Publicar la solicitud.
  - [ ] Con el agente, comprar ese lead: en «Mis leads» y en la ficha el nombre se
        ve «Nombre A...» (nombres completos e inicial del primer apellido). El
        chat muestra lo mismo sobre los mensajes del comprador.
  - [ ] Pulsar «Ver contacto»: la ficha y el chat muestran el nombre completo.
  - [ ] Una cuenta de comprador anterior a este cambio (por ejemplo una cuenta real
        que ya tenía solicitudes): su lead se ve con la primera palabra y la
        inicial de la última («María V...»).
  - [ ] Con el administrador, un caso de devolución sigue mostrando el nombre
        completo.
  - [ ] «Mi perfil» del agente: «Nombre(s)» y «Apellido(s)». En una cuenta de
        agente anterior aparecen con una división propuesta, que hay que revisar y
        guardar.

- [ ] «Mi perfil» del comprador (no lleva migración ni `deploy:authorize`; se
      despliega después del bloque de nombre y apellido separados). Con una cuenta
      de comprador de prueba que tenga una solicitud activa:
  - [ ] En el menú aparece «Mi perfil»; la página muestra el nombre y el correo de
        acceso como texto, sin casilla para cambiarlos.
  - [ ] Cambiar el teléfono y la preferencia y guardar: aparece «Contacto
        actualizado en N solicitudes activas». Al recargar, los valores quedan.
  - [ ] En `/buscar` (solicitud nueva) el teléfono y la preferencia vienen ya
        escritos con lo guardado en el perfil.
  - [ ] Con un agente que ya compró ese lead y pidió «Ver contacto»: la ficha
        muestra el teléfono nuevo.
  - [ ] Una solicitud cerrada conserva el teléfono que tenía.
  - [ ] Un teléfono muy corto («123») se rechaza con un aviso.

- [ ] Tarjeta de «Mis leads» clicable, chat más visible y enlace «Para agentes» (solo
      cambia la interfaz: no lleva migración ni `deploy:authorize`). Con una cuenta de
      agente de prueba que tenga al menos un lead:
  - [ ] En «Mis leads», hacer clic en el nombre o en un espacio vacío de la tarjeta abre
        la ficha del lead.
  - [ ] Los botones de la tarjeta («Ver contacto», «Marcar cita agendada», «Liberar
        lead», «Solicitar devolución», WhatsApp) siguen haciendo lo suyo y NO abren la
        ficha. Se puede seleccionar el teléfono y copiarlo.
  - [ ] «Ver conversación» es el primer botón, con color principal; con mensajes sin leer
        muestra «N nuevos».
  - [ ] En la ficha del lead, el chat aparece justo debajo de los botones de contacto,
        antes de «Tus propiedades».
  - [ ] Sin sesión, «Para agentes» (menú de arriba) lleva a «Regístrate como agente», que
        trae «¿Ya tienes cuenta? Ingresa». Con sesión de agente, lleva al marketplace, y
        abrir `/agente/registro` redirige al marketplace.

- [ ] Costos y paquetes de créditos editables (no lleva migración ni `deploy:authorize`:
      usa la configuración que ya existe, y los valores de fábrica son los de hoy):
  - [ ] Como administrador, en «Configuración» aparecen «Costo de desbloquear una solicitud»
        (10 para comprar, 2 para alquilar) y «Paquetes de créditos» (Starter $10 y 10
        créditos, Pro $40 y 50, Premium $75 y 100). Cada paquete trae su link de PayPhone, y
        los links que ya tenías cargados siguen ahí.
  - [ ] Escribir un valor que no sirve (cero, o un número con decimales) y guardar: avisa qué
        campo está mal y no guarda nada, ni siquiera lo demás del formulario. Si el
        navegador lo frena antes de enviar, también está bien.
  - [ ] Cambiar el costo de alquilar y guardar: sale «Configuración guardada». Como agente, en
        «Mis créditos» y en una solicitud de alquiler se ve el costo nuevo. Dejarlo como estaba.
  - [ ] Cambiar el precio de un paquete sin tocar su link de PayPhone: al guardar sale el aviso
        de que ese link sigue cobrando el monto anterior. Pegar un link nuevo del mismo
        paquete hace que el aviso no salga. Dejarlo como estaba.
  - [ ] Si hay una compra de créditos pendiente de antes de un cambio, en «Compras de
        créditos» sigue mostrando el precio y los créditos con que se pidió.
  - [ ] Al terminar las pruebas, dejar todo como estaba (10 y 2 créditos; $10 por 10, $40 por
        50, $75 por 100).

- [ ] Solicitudes compatibles y código de solicitud (solo cambia la interfaz y las
      consultas: no lleva migración ni `deploy:authorize`):
  - [ ] Como agente, en una propiedad disponible, «Ver solicitudes compatibles»: cada tarjeta
        muestra «SOLICITUD #…», el tipo de propiedad, por qué coincide, el costo de
        desbloqueo y los cupos libres («2 de 3»). Una solicitud que ya desbloqueaste no
        aparece, ni tampoco una que ya no tiene cupos.
  - [ ] Abrir una de esas tarjetas: la ficha muestra los puntos de esa propiedad («85 pts»,
        no «%») y las mismas razones.
  - [ ] En el marketplace, escribir un código en «Código de solicitud» (con o sin «#»): sale
        esa solicitud. Con el código de una que ya desbloqueaste avisa y enlaza a «Mis
        leads»; con letras inventadas avisa que no es válido.
  - [ ] Como administrador, en «Solicitudes», buscar por ese código: aparece la solicitud, y
        el código también se ve en cada solicitud y en las devoluciones.

- [ ] Saludo sugerido en el chat y respuesta de administración en las devoluciones (solo
      cambia la interfaz: no lleva migración ni `deploy:authorize`):
  - [ ] Como agente, abrir un lead sin mensajes: la barra del chat trae un saludo con tu
        nombre, lo que busca el comprador y la zona. No se envía solo.
  - [ ] Borrar el saludo y recargar la página: no vuelve a aparecer en ese lead. Si en lugar
        de borrarlo se envía, tampoco vuelve.
  - [ ] Escribir un mensaje de dos líneas con Shift+Enter y enviarlo con Enter: llega con las
        dos líneas y la caja vuelve a su tamaño normal.
  - [ ] Con la devolución de un lead ya decidida (aprobada o rechazada), la ficha del lead
        muestra «Devoluciones de este lead» con la respuesta de administración, y la
        tarjeta de «Mis leads» la muestra cuando fue rechazada.
  - [ ] Como administrador, en «Devoluciones», los formularios de decisión avisan que el
        agente verá el motivo.

- [ ] Páginas de error en español (solo cambia la interfaz: no lleva migración ni
      `deploy:authorize`):
  - [ ] Abrir una dirección que no existe, por ejemplo `/esta-pagina-no-existe`: sale
        «No encontramos esta página» con el logo y el botón «Volver al inicio» (ya no el
        404 en inglés).
  - [ ] La página de error («Algo salió mal», con «Intentar de nuevo» y un código) y la
        de error general solo se pueden ver cuando algo falla de verdad: se probaron en
        local y no hay una forma segura de provocarlas en producción. Si alguna vez
        aparece un error real, comprobar que sale en español.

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
