import { z } from "zod";
import { cleanNamePart } from "@/lib/personName";

// «Nombre(s)» y «Apellido(s)»: obligatorios y solo letras.
//
// Solo letras (con tildes, eñe, espacios, guion, apóstrofo y punto): los nombres
// se muestran a otras personas, y así no se puede escribir en ellos un teléfono,
// un correo o un enlace para saltarse la protección del contacto.
const NAME_PART = /^[\p{L}\p{M}][\p{L}\p{M}'’.\- ]*$/u;

function namePart(label: { empty: string; long: string; letters: string }) {
  return z
    .string()
    .transform(cleanNamePart)
    .pipe(
      z
        .string()
        .min(2, label.empty)
        .max(80, label.long)
        .regex(NAME_PART, label.letters)
        // Un punto entre letras sin espacio («sitio.com», «luis.morales») parece una
        // dirección web; las iniciales sí valen («J. Pablo»).
        .refine((value) => !/\p{L}\.\p{L}/u.test(value), label.letters),
    );
}

export const firstNamesSchema = namePart({
  empty: "Escribe tu nombre (o tus nombres).",
  long: "Los nombres no pueden superar los 80 caracteres.",
  letters: "Los nombres solo pueden tener letras.",
});

export const lastNamesSchema = namePart({
  empty: "Escribe tu apellido (o tus apellidos).",
  long: "Los apellidos no pueden superar los 80 caracteres.",
  letters: "Los apellidos solo pueden tener letras.",
});
