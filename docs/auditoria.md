# Auditoría — Flujos y reglas de negocio

**Última ejecución:** 2026-12-12  
**Alcance:** Tandas 1 a 4 (auth, invitaciones, comunidades, censo, cuotas, comunicación, reuniones, documentos, borrado, privacidad y arranque), más el refresco de pantallas y los canales de invitación.  
**Estado:** 0 P0 y 0 P1 abiertos. Queda 1 punto abierto (HAL-001). El aviso de censo incompleto ya está en la ficha y antes de emitir. De los 6 fallos de la suite, comunicación UI e informes están en verde; queda 1 en certificados de inmueble (voto ponderado).

## Abiertos o parciales

| ID               | Tipo           | Qué pasa                                                                                                                                   | Cómo arreglarlo                                                                                                                                                                                         |
| ---------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HAL-001 / FR-006 | P2 · Seguridad | `/forgot-password` limita 5 intentos por email, pero no hay tope por IP. Se pueden pedir correos a muchas direcciones. No enumera cuentas. | Añadir un límite agregado por IP (por ejemplo, 20 por hora) en `src/auth-rate-limit.js` para `/forgot-password`. Mantener la respuesta genérica. Añadir un test con emails distintos desde la misma IP. |

## Tests corregidos (10)

- `api.integration.test.mjs` · «registro nuevo…»: la aserción ahora espera `null`, que es lo que devuelve el helper cuando no hay cookie.
- `fees-ui.test.mjs` (3 tests): el banco de pruebas no cargaba `public/js/coefficient-census.js`. El diálogo fallaba antes de abrirse y el importe único no llegaba a copiarse. Se añadió el módulo al fixture del test.
- `meeting-agreements-ui.test.mjs` · «catálogo…»: el formulario ahora captura `submit`, evita el envío nativo, cancela el refresco con retardo y aplica los filtros.

- `communication-inbox-ui.test.mjs` (4): `editorData()` leía casillas de canales externos que no existen cuando no hay proveedor configurado. Ahora usa opcional. El banco de pruebas carga `coefficient-census.js`.
- `reports-ui.test.mjs` · «constructor de informes»: el botón es solo icono con `aria-label`; la prueba ahora lo busca por ese atributo.

Verificado: `fees-ui` 40/40, `meeting-agreements-ui` 3/3 y `api.integration` 82/82. El 12/12: `communication-inbox-ui` 9/9, `reports-ui` 4/4 y `fees-ui` 40/40.

## Cerrado (resumen)

- Censo de coeficientes: se puede guardar incompleto. El aviso «Censo incompleto: X %» aparece en la ficha de la comunidad y en los editores de cuota, derrama, servicio y votación, sin bloquear el guardado. La emisión por coeficiente sigue bloqueada hasta sumar 100 %.
- Tandas 2 a 4: reglas aplicadas y hallazgos P1/P2/P3 corregidos.
- Tanda 1: aplicados el registro con verificación, la asignación de `super_admin`, la PII mínima de la invitación y el bloqueo del borrado con administrador asignado.
- Retención de copias de borrado: 12 a 120 meses (72 por defecto), con purga diaria.
- Membresías: una ficha puede pertenecer a varias comunidades con rol, estado y fechas. El DNI sigue siendo único.
- Junta con convocatoria obligatoria; reunión informativa sin convocatoria.
- Pantallas: refresco de datos al abrir y aviso «Actualizando…», sin quedarse en «Cargando…».
- Invitaciones: solo se ofrecen los canales habilitados y configurados.

## Pruebas manuales

`docs/pruebas-manuales-correcciones-2026-12-10.md`.
