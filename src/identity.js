import { getSettings } from "./db.js";

// Campos que pueden exigirse únicos en toda la app. La administración elige
// cuáles se controlan; el resto puede repetirse entre comunidades o personas.
export const UNIQUE_FIELDS = Object.freeze(["email", "dni", "usuario"]);

export const UNIQUE_LABELS = Object.freeze({
  email: "email",
  dni: "DNI / NIE / CIF",
  usuario: "nombre de usuario",
});

/** Campos únicos configurados. Si el ajuste no existe, se aplican los tres. */
export function uniqueValues() {
  const configured = getSettings().valoresUnicos;
  if (!Array.isArray(configured)) return new Set(UNIQUE_FIELDS);
  return new Set(configured.filter((value) => UNIQUE_FIELDS.includes(value)));
}

export function uniqueValue(field) {
  return uniqueValues().has(field);
}
