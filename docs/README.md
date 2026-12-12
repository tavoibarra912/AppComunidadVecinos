# Documentación del proyecto

Índice de la documentación versionada. Para las reglas permanentes de los
agentes de AI y el flujo de trabajo, empezar por [`../AGENTS.md`](../AGENTS.md).

## Operación y despliegue

- [Puesta en producción excepcional del censo BASE 26](puesta-en-produccion-base26.md):
  sustitución única del censo, preparación de la candidata, conservación de
  `.env` y credenciales, y qué no debe repetirse en un deploy normal.
- [Importación local de «BASE DE DATOS 26»](importacion-base-datos-26.md):
  importador de un solo uso del Excel a una base SQLite local, opciones,
  validaciones y mapping.
- [Pruebas manuales de las correcciones (2026-12-10)](pruebas-manuales-correcciones-2026-12-10.md):
  guion de comprobaciones sobre una copia local, sin tocar producción.

## Auditoría y negocio

- [Auditoría — flujos y reglas de negocio](auditoria.md): alcance, hallazgos
  abiertos, correcciones aplicadas y estado de las tandas de revisión.
- [Mapa de negocio y reglas funcionales](business-rules-map.html): visualización
  HTML autocontenida de comunidades, censo, inmuebles, cuotas, votaciones,
  permisos y borrado avanzado.
- [Registro de actividades de tratamiento (RGPD, art. 30)](rat-actividades-tratamiento.md):
  plantilla para la comunidad o asociación responsable del tratamiento, con
  finalidades, bases legales y plazos.

## Herramientas de AI

- [Graphify en este repositorio](graphify.md): instalación, uso, reglas por
  herramienta, `.graphifyignore`, hooks y mantenimiento de las skills.
- [Reglas permanentes para agentes](../AGENTS.md): datos de producción,
  contexto compartido, documentación y uso obligatorio del grafo.
- [README del proyecto](../README.md): arquitectura, puesta en marcha y
  funcionalidades.
