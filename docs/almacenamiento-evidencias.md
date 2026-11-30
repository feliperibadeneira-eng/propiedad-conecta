# Almacenamiento de evidencias: decisión pendiente

## Estado actual

- La aplicación usa la interfaz `EvidenceStorage` (`src/lib/storage/index.ts`).
- Solo existe un adaptador de disco para desarrollo y pruebas.
- Se usa únicamente en un entorno local demostrado (`NODE_ENV` de desarrollo o
  de pruebas, fuera de Vercel y con base de datos local). En cualquier otro,
  **no hay almacenamiento**: la carga, la descarga y el borrado responden que no
  está configurado. No hay alternativa temporal.
- Límites: 10 MB por archivo, 5 archivos por solicitud y 25 MB por caso (todas
  las solicitudes del mismo lead).
- Una carga tiene 15 minutos para guardarse y publicarse. Pasada una hora sin
  terminar, un administrador puede eliminarla.

## Qué falta revisar antes de elegir

- El plan de Vercel contratado. No se consultó desde este trabajo. Los
  [términos de Vercel](https://vercel.com/legal/terms) limitan el plan Hobby a
  uso personal no comercial.
- La configuración local del repositorio no declara ningún proveedor de
  archivos ni variables para ello.

## Comparación (documentación consultada en noviembre de 2026; verificar)

| Criterio | Vercel Blob privado | Cloudflare R2 |
|---|---|---|
| Privacidad | Almacén privado; lectura autenticada desde el servidor | Acceso por API S3 o URL firmadas |
| URL firmadas | Hasta 7 días; no se documenta cómo revocarlas | Hasta 7 días; no se documenta cómo revocarlas |
| Límite al subir | Tamaño y tipo en la firma | Tipo en la firma; límite de tamaño no documentado |
| Borrado | `del()`; hasta un minuto en salir de la caché de red | Su documentación lo describe como irreversible |
| Precio publicado | Ejemplo regional: 0,023 USD/GB-mes; borrar es gratis | 0,015 USD/GB-mes; salida y borrado gratis |
| Incluido | Hobby: 1 GB al mes | 10 GB-mes y cupo de operaciones |
| Dependencias | `@vercel/blob` 2.3 o superior; OIDC al conectar el almacén | Cliente S3, claves secretas y CORS |

Fuentes: [SDK](https://vercel.com/docs/vercel-blob/using-blob-sdk),
[precios de Blob](https://vercel.com/docs/vercel-blob/usage-and-pricing),
[almacenamiento privado](https://vercel.com/docs/vercel-blob/private-storage),
[precios de R2](https://developers.cloudflare.com/r2/pricing/),
[URL firmadas de R2](https://developers.cloudflare.com/r2/api/s3/presigned-urls/),
[borrado en R2](https://developers.cloudflare.com/r2/objects/delete-objects/).

## Requisitos para el adaptador de producción

1. Almacén privado, sin URL públicas ni enlaces de lectura entregados al usuario.
2. `get` solo desde el servidor y sin caché.
3. `delete` seguido de `exists`: `exists` solo devuelve `false` si consta que el
   archivo no está; ante un error debe lanzar. Con caché de red, comprobar
   contra el origen.
4. Nunca sobrescribir una clave existente.
   `put` debe tener un tiempo máximo muy inferior a una hora y, si falla, no
   completarse más tarde: de lo contrario podría aparecer un archivo después de
   comprobar que no existía.
5. **Subida directa desde el navegador:** Vercel limita el cuerpo de una función
   a 4,5 MB y el máximo por archivo es de 10 MB. La ruta actual
   (`POST /api/evidencias`) recibe el archivo completo y por eso solo sirve en
   local. Con proveedor habrá que subir a una zona temporal, y validar y
   recodificar en el servidor antes de publicar.
6. Revisar copias, versiones y retención del proveedor antes de prometer una
   eliminación permanente. Nunca se eliminan las copias ya descargadas.
