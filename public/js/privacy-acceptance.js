/**
 * Orígenes con los que una cuenta puede aceptar el aviso de privacidad.
 * Los comparten el panel de administración (chips e historial) y el servidor
 * (resumen, exportación), para que la etiqueta no pueda divergir según dónde
 * se muestre la aceptación.
 */
export const ACCEPTANCE_ORIGIN_LABELS = {
  registro: "Alta de la cuenta",
  "primer-acceso": "Primer acceso",
  "cambio-de-version": "Cambio de versión",
};

/** Etiqueta legible del origen de una aceptación. */
export function acceptanceOriginLabel(origin) {
  return ACCEPTANCE_ORIGIN_LABELS[origin] || origin || "";
}
