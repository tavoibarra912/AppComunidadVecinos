// Carga los datos de demostración extendidos en la base local.
// El catálogo y los casos cubiertos están en src/demo-comunidades.js.
//
// Uso:  node scripts/seed-demo-comunidades.mjs
// Idempotente: si ya se cargó, no duplica nada. Nunca corre en producción.

import { db } from "../src/db.js";
import { seedDemoComunidadesData } from "../src/demo-comunidades.js";

if (process.env.NODE_ENV === "production") {
  console.error("Este script es solo para datos de demostración (no corre en producción).");
  process.exit(1);
}

if (
  db.prepare("SELECT COUNT(*) AS total FROM communities WHERE id LIKE 'com-demo-%'").get().total > 0
) {
  console.log("El demo de comunidades extendidas ya está cargado. Nada que hacer.");
  process.exit(0);
}

const resumen = seedDemoComunidadesData();

console.log(
  `Demo extendido cargado: ${resumen.comunidades} comunidades, ${resumen.propietarios} propietarios, ${resumen.inmuebles} inmuebles, ${resumen.inquilinos} inquilinos, ${resumen.publicaciones} publicaciones.`,
);
console.log("Casos cubiertos:");
console.log("  propietario con inmuebles en 2 comunidades y 2 membresías (own-demo-1)");
console.log("  inmueble con varios titulares al 60/40 y al 50/50 (prop-demo-8 y prop-demo-9)");
console.log(
  "  membresías con rol presidenta, secretario, administradora, tesorera, vicepresidente y socio",
);
console.log("  membresía activa, inactiva con fecha de baja, y propietario sin membresía");
console.log("  inmueble ocupado por su propietario con contacto principal definido");
console.log("  inquilino vigente con y sin cuenta, contrato vencido y contrato futuro");
console.log("  local comercial, vivienda, ático, chalet y garaje");
