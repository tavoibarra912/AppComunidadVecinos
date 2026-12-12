# Pruebas manuales de las correcciones

Usa una copia de la base o un entorno local. **No pruebes borrados ni la purga sobre producción.**

Preparación:

```bash
npm start
```

Abre `http://127.0.0.1:3000`. Para las pruebas de administración entra con una cuenta `super_admin`. Para votar, usa una cuenta de propietario con derecho a voto.

## 1. Publicación con votos

1. Crea una comunidad de prueba y una publicación de tipo consulta.
2. Publícala y vota con una cuenta del censo.
3. Entra como autor o moderador e intenta borrarla.
4. **Esperado:** no aparece la opción de borrar o la API responde `409`. El voto sigue en la base.
5. Crea otra consulta sin votos y bórrala.
6. **Esperado:** se borra con `200`.

## 2. Carpeta vacía

1. En Documentos, crea una carpeta sin archivos ni subcarpetas.
2. Bórrala.
3. **Esperado:** se borra sin pedir confirmación.
4. Crea una carpeta con un documento y bórrala.
5. **Esperado:** pide confirmación y muestra el recuento. Con `confirm=1`, se borra.

## 3. Borrado de un documento

1. Sube un documento.
2. Anota su nombre en `uploads/`.
3. Bórralo desde Documentos.
4. **Esperado:** desaparecen la fila y el archivo. No queda un documento que dé `404` al descargar.

No se puede simular un fallo de SQL desde la interfaz. La prueba automática cubre el orden del cambio.

## 4. Arranque de producción sin base

Hazlo solo en una carpeta temporal:

```bash
tmp=$(mktemp -d)
export APP_DATA_DIR="$tmp/data"
export APP_UPLOADS_DIR="$tmp/uploads"
sh -c '[ -n "$APP_DATA_DIR" ] || { echo "Falta APP_DATA_DIR; ejecuta el bloque completo." >&2; exit 1; }; case "$APP_DATA_DIR" in /data|/data/*) echo "APP_DATA_DIR no puede ser /data." >&2; exit 1;; esac; exec env NODE_ENV=production node server.js'
```

**Esperado:** error «Falta la base de producción existente…» y `$tmp/data` no se crea.

La última línea se puede copiar sola: el `sh -c` exige `APP_DATA_DIR` y rechaza `/data` antes de arrancar. Si copias solo la asignación sin `tmp`, el valor sería `/data` y el guardia lo impide.

Para inicializar una instalación nueva, la excepción debe ser explícita:

```bash
APP_ALLOW_NEW_DB=true APP_ADMIN_PASSWORD='Clave-De-Prueba-123' \
sh -c '[ -n "$APP_DATA_DIR" ] || { echo "Falta APP_DATA_DIR; ejecuta el bloque completo." >&2; exit 1; }; case "$APP_DATA_DIR" in /data|/data/*) echo "APP_DATA_DIR no puede ser /data." >&2; exit 1;; esac; exec env NODE_ENV=production node server.js'
```

**Esperado:** arranca y crea la base. Detén el proceso y borra `$tmp`.

## 5. Detalle de solicitudes de derechos

1. Crea una cuenta de prueba.
2. Entra y solicita un derecho de acceso con un detalle personal.
3. Como administración, aprueba la baja de esa cuenta.
4. Consulta la base local:

```bash
sqlite3 data/penarrubia.db \
  "SELECT type,state,details FROM privacy_rights_requests WHERE userId='ID';"
```

**Esperado:** `details` vacío; `type`, `state` y fechas se conservan.

## 6. Cuerpo de autenticación

Con la app en marcha:

```bash
head -c 1100000 /dev/zero | tr '\0' 'a' > /tmp/relleno.txt
{ printf '{"usuario":"x","password":"x","relleno":"'; cat /tmp/relleno.txt; printf '"}'; } > /tmp/grande.json
curl -i -X POST http://127.0.0.1:3000/api/auth/signin \
  -H 'Content-Type: application/json' --data-binary @/tmp/grande.json
```

**Esperado:** `413`. Un inicio de sesión normal sigue devolviendo `200`.

## 7. Tipo de reunión y cierre electoral

1. Crea una publicación de tipo reunión y elige **Junta (convocatoria formal obligatoria)**.
2. **Esperado:** aparece la convocatoria formal y el guardado exige sus datos.
3. Cambia el tipo a **Reunión informativa (sin convocatoria formal)**.
4. **Esperado:** desaparece la convocatoria y la reunión se puede guardar sin ella.
5. Para probar el cierre electoral, crea una reunión que termine en unos 2 minutos.
6. Convoca una elección y deja **sin marcar** «Mantener la votación abierta después de la reunión».
7. Presenta una candidatura y abre la votación.
8. Espera a que pase la hora de fin y vota.
9. **Esperado:** `409`; la votación se cerró con la reunión.
10. Repite con otra elección y marca el cierre manual.
11. **Esperado:** después de la hora de fin, el voto se acepta y el cierre queda en manos de la organización.

## 8. Retención de archivos de borrado

1. Entra en Administración → Configuración → Documentos.
2. Revisa «Retención de archivos de borrado (meses)». **Esperado:** 72 por defecto; acepta de 12 a 120.
3. Guarda 12 o 24 y recarga. **Esperado:** conserva el valor.
4. Vista previa sin borrar nada:

```bash
APP_DATA_DIR=/ruta/a/copia/data APP_UPLOADS_DIR=/ruta/a/copia/uploads \
node scripts/purge-archives.mjs
```

**Esperado:** muestra `wouldPurge` y el plazo, sin borrar.

5. Para ejecutar en una copia:

```bash
APP_DATA_DIR=/ruta/a/copia/data APP_UPLOADS_DIR=/ruta/a/copia/uploads \
node scripts/purge-archives.mjs --apply
```

**Esperado:** borra los archivos anteriores al plazo, sus documentos, carpetas, publicaciones y adjuntos. Los recientes se conservan. La app ejecuta esta purga una vez al día.

Para probar una purga real sin tocar producción, usa una copia y envejece un archivo de borrado avanzado. Si la tabla está vacía, crea uno borrando una publicación con la opción de archivo avanzado:

```bash
copia=$(mktemp -d)
cp -R data "$copia/data"
cp -R uploads "$copia/uploads"
sqlite3 "$copia/data/penarrubia.db" \
  "UPDATE cascade_archives SET createdAt=strftime('%Y-%m-%dT%H:%M:%fZ','now','-73 months') WHERE id=(SELECT id FROM cascade_archives ORDER BY createdAt LIMIT 1);"
APP_DATA_DIR="$copia/data" APP_UPLOADS_DIR="$copia/uploads" \
  node scripts/purge-archives.mjs
APP_DATA_DIR="$copia/data" APP_UPLOADS_DIR="$copia/uploads" \
  node scripts/purge-archives.mjs --apply
```

**Esperado:** la vista previa muestra `wouldPurge: 1`; `--apply` borra el archivo y sus documentos. Borra `$copia` al terminar.

La prueba automática crea un archivo viejo y uno reciente:

```bash
node --test --test-concurrency=1 scripts/tests/archive-retention.test.mjs
```

## 9. Aviso de privacidad

La versión inicial nueva incluye la retención de copias de borrado. En una base existente, publica una nueva versión desde Administración → Privacidad para que ese texto quede vigente.

## 10. Pruebas automáticas

```bash
node --test --test-concurrency=1 \
  scripts/tests/archive-retention.test.mjs \
  scripts/tests/communications.test.mjs \
  scripts/tests/meeting-notice.test.mjs \
  scripts/tests/meeting-elections.test.mjs \
  scripts/tests/account-deletion.test.mjs \
  scripts/tests/production-data-guard.test.mjs
```

Todas deben pasar. La suite completa (`scripts/tests/*.test.mjs`) tiene fallos abiertos ajenos a estas tandas, incluido el conocido `api.integration.test.mjs:1675` (`null !== undefined`). No los introdujo este cambio.
