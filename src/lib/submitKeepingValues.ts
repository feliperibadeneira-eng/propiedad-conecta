import { startTransition, type SubmitEvent } from "react";

// Cuando React ejecuta la `action` de un formulario, al terminar lo vacía,
// también si el servidor devolvió un error. Como `onSubmit`, esto envía los
// mismos datos sin vaciar nada: si hay que limpiar tras un envío correcto,
// hay que hacerlo explícitamente. Conviene mantener además la prop `action`,
// que atiende los envíos hechos antes de que cargue JavaScript.
export function submitKeepingValues(dispatch: (data: FormData) => void) {
  return (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  };
}
