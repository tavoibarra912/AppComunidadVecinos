import { Worker } from "node:worker_threads";
import { db } from "./db.js";
import { EXPORT_INVENTORY } from "./export-inventory.js";
import { ExportError, select } from "./export-service.js";
import { allowed, policyData } from "./security.js";
import { recordAudit } from "./audit.js";

const SCHEMA_VERSION = 1;
const MAX_ROWS = 100_000;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_MS = 30_000;
// Estos bloques son de plataforma: no se mezclan con el paquete de una comunidad.
const PLATFORM_ONLY = new Set([
  "users",
  "roles",
  "audit",
  "admin_notifications",
  "privacy_acceptances",
  "privacy_acceptance_history",
]);

const parse = (value, fallback) => {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

function publicCommunity(row) {
  if (!row) return null;
  const { logoDataUrl: _logo, documents: _documents, ...community } = row;
  return {
    ...community,
    legalConfig: parse(row.legalConfig, {}),
    marca: parse(row.marca, {}),
  };
}

function csvValue(value) {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@]/.test(text.trim()) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

function csvFor(dataset, rows) {
  const lines = [dataset.columns.map((column) => csvValue(column.label)).join(";")];
  for (const row of rows)
    lines.push(dataset.columns.map((column) => csvValue(row[column.key])).join(";"));
  return `\uFEFF${lines.join("\r\n")}`;
}

function permitted(user, dataset, policy) {
  const readable = (dataset.readAnyPermissions || [dataset.readPermission]).some((permission) =>
    allowed(user, permission, "", policy),
  );
  return readable && allowed(user, dataset.exportPermission, "", policy);
}

function readme(manifest) {
  const omitted = manifest.omitted.length
    ? manifest.omitted.map((item) => `- \`${item.block}\`: ${item.reason}`).join("\n")
    : "Ninguno.";
  const configFile =
    manifest.scope.type === "community"
      ? "json/community-config.json"
      : "json/platform-communities.json";
  return `# Paquete de datos · ${manifest.scope.label}

Generado el ${manifest.generatedAt} por ${manifest.generatedBy}.

## Contenido

- \`manifest.json\`: ámbito, versión de esquema, bloques incluidos/omitidos, recuentos y totales de control.
- \`json/<bloque>.json\`: una entidad por archivo, con columnas, filas y metadatos de origen.
- \`csv/<bloque>.csv\`: las mismas filas en CSV UTF-8 con separador \`;\`.
- \`${configFile}\`: configuración, régimen jurídico y datos base de la comunidad o plataforma.

Versión de esquema: **${manifest.schemaVersion}**.

## Formato

- Los importes se expresan en **EUR** y en euros con dos decimales. No se exportan informes agregados ni cifras precalculadas: los totales del manifiesto se calculan desde los recibos incluidos.
- Las fechas de calendario usan \`AAAA-MM-DD\`; los instantes de auditoría usan ISO-8601 UTC.
- En los JSON, \`columnas\` describe la etiqueta y el tipo de cada campo; \`filas\` conserva los valores normalizados de la vista autorizada.
- En los CSV, la primera fila son las etiquetas visibles. Las celdas que empiezan por \`=\`, \`+\`, \`-\` o \`@\` se neutralizan para evitar fórmulas.

## Permisos

El paquete exige \`export:read\` y el permiso de exportación de cada bloque. Los bloques sin permiso no se incluyen y se declaran en \`manifest.json\`:

${omitted}

## Documentos y privacidad

La biblioteca documental se exporta como **metadatos** (nombre, tipo, tamaño, fecha y carpeta), no como contenido binario. El paquete no contiene contraseñas, hashes, tokens, credenciales ni secretos. Es confidencial: incluye datos personales del censo y datos financieros.

## Restauración

Este formato está pensado para verificación y migración. Para restaurar, respeta el orden de las entidades: comunidades y configuración, inmuebles, personas, contratos, acuerdos, derramas/servicios, recibos y cobros. No importes el paquete directamente sobre una base en producción sin una copia de seguridad y una revisión previa. La versión de esquema permite detectar cambios incompatibles antes de importar.
`;
}

let activePackages = 0;
function generateZip(files, limits) {
  return new Promise((resolve, reject) => {
    if (activePackages >= 2) {
      reject(
        new ExportError(
          "Hay otros paquetes en curso. Inténtalo de nuevo en unos segundos.",
          429,
        ),
      );
      return;
    }
    activePackages++;
    const worker = new Worker(new URL("./export-package-worker.js", import.meta.url), {
      workerData: { files, maxBytes: limits.bytes },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      activePackages--;
      clearTimeout(timer);
      void worker.terminate();
      error ? reject(error) : resolve(result);
    };
    const timer = setTimeout(
      () =>
        finish(
          new ExportError("La generación del paquete superó el tiempo permitido.", 413),
        ),
      limits.ms,
    );
    worker.on("message", (message) =>
      message.error
        ? finish(new ExportError(message.error, message.status || 500))
        : finish(null, Buffer.from(message.buffer)),
    );
    worker.on("error", () =>
      finish(new ExportError("No se pudo generar el paquete. Inténtalo de nuevo.", 500)),
    );
    worker.on("exit", () => {
      if (!settled) finish(new ExportError("La generación del paquete se interrumpió.", 500));
    });
  });
}

/**
 * Genera un ZIP coherente con los datos autorizados del usuario. La lectura se
 * hace dentro de una transacción SQLite para que los bloques compartan una
 * instantánea; la compresión se ejecuta en un worker y nunca usa archivos
 * temporales persistentes.
 */
export async function buildExportPackage({
  user,
  scope = "community",
  communityId = "",
  req = null,
}) {
  const started = performance.now();
  let blocks = [];
  let omitted = [];
  let rowsTotal = 0;
  let transaction = false;
  let community = null;

  try {
    const policy = policyData();
    if (!allowed(user, "export:read", "", policy))
      throw new ExportError("No tienes permiso para exportar datos.", 403);
    if (!["community", "platform"].includes(scope))
      throw new ExportError("El ámbito del paquete no es válido.");
    if (scope === "community") {
      if (typeof communityId !== "string" || !communityId)
        throw new ExportError("Selecciona una comunidad para el paquete.");
      community = db.prepare("SELECT * FROM communities WHERE id=?").get(communityId);
      if (!community) throw new ExportError("Comunidad no encontrada.", 404);
      if (!allowed(user, "community:read", communityId, policy))
        throw new ExportError("La comunidad está fuera de tu ámbito.", 403);
    } else if (user.rol !== "super_admin") {
      throw new ExportError(
        "Solo un superadministrador puede generar el paquete completo de la plataforma.",
        403,
      );
    }

    const filters = scope === "community" ? { communityId } : {};
    const dataFiles = [];
    const scopeLabel =
      scope === "community" ? community.name || community.id : "Plataforma completa";
    let receiptTotals = null;

    db.exec("BEGIN");
    transaction = true;
    try {
      if (scope === "community") {
        const config = publicCommunity(community);
        dataFiles.push({
          path: "json/community-config.json",
          content: JSON.stringify(config, null, 2),
        });
        blocks.push({
          block: "community-config",
          title: "Configuración de la comunidad",
          rows: 1,
          permission: "community:read",
          files: ["json/community-config.json"],
        });
        rowsTotal += 1;
      } else {
        const configs = db
          .prepare("SELECT * FROM communities ORDER BY name, id")
          .all()
          .map(publicCommunity);
        dataFiles.push({
          path: "json/platform-communities.json",
          content: JSON.stringify(configs, null, 2),
        });
        blocks.push({
          block: "platform-communities",
          title: "Configuración de las comunidades",
          rows: configs.length,
          permission: "community:read",
          files: ["json/platform-communities.json"],
        });
        rowsTotal += configs.length;
      }

      for (const dataset of Object.values(EXPORT_INVENTORY)) {
        // Los informes son agregados derivados: el paquete exporta datos base
        // para que los totales se puedan recalcular, no cifras precalculadas.
        if (dataset.id.startsWith("report_")) continue;
        if (scope === "community" && PLATFORM_ONLY.has(dataset.id)) continue;
        if (!permitted(user, dataset, policy)) {
          omitted.push({
            block: dataset.id,
            title: dataset.title,
            reason: `Sin permiso ${dataset.exportPermission}.`,
          });
          continue;
        }
        let selected;
        try {
          selected = select({ user, tableId: dataset.id, filters, forExport: true });
        } catch (error) {
          if (error.status === 403) {
            omitted.push({
              block: dataset.id,
              title: dataset.title,
              reason: "El bloque quedó fuera de tu ámbito o permisos.",
            });
            continue;
          }
          throw error;
        }
        const { rows, columns } = selected;
        rowsTotal += rows.length;
        if (rowsTotal > MAX_ROWS)
          throw new ExportError(
            `El paquete supera el máximo de ${MAX_ROWS.toLocaleString("es-ES")} filas. Acota el ámbito.`,
            413,
          );
        const cleanRows = rows.map(({ __groupValues: _group, ...row }) => row);
        dataFiles.push({
          path: `json/${dataset.id}.json`,
          content: JSON.stringify(
            {
              schemaVersion: SCHEMA_VERSION,
              generatedAt: new Date().toISOString(),
              entity: dataset.id,
              title: dataset.title,
              source: dataset.source,
              currency: "EUR",
              dateFormat: "AAAA-MM-DD / ISO-8601 UTC en instantes",
              columns: columns.map(({ key, label, type }) => ({ key, label, type })),
              rows: cleanRows,
            },
            null,
            2,
          ),
        });
        dataFiles.push({
          path: `csv/${dataset.id}.csv`,
          content: csvFor(dataset, cleanRows),
        });
        blocks.push({
          block: dataset.id,
          title: dataset.title,
          rows: cleanRows.length,
          permission: dataset.exportPermission,
          files: [`json/${dataset.id}.json`, `csv/${dataset.id}.csv`],
        });
        if (dataset.id === "receipts") {
          const active = cleanRows.filter((row) => row.status !== "Anulado");
          receiptTotals = {
            count: active.length,
            amount: Number(
              active.reduce((sum, row) => sum + (Number(row.amount) || 0), 0).toFixed(2),
            ),
            currency: "EUR",
          };
        }
      }
    } catch (error) {
      if (transaction) db.exec("ROLLBACK");
      transaction = false;
      throw error;
    }
    db.exec("COMMIT");
    transaction = false;

    if (!blocks.length)
      throw new ExportError(
        "No hay bloques autorizados para este paquete. Revisa tus permisos.",
        403,
      );

    const generatedAt = new Date().toISOString();
    const manifest = {
      schemaVersion: SCHEMA_VERSION,
      application: "AppComunidadVecinos",
      generatedAt,
      generatedBy: `${user.nombre || ""} ${user.apellido || ""}`.trim() || user.usuario,
      generatedByRole: user.rol,
      scope: {
        type: scope,
        communityId: scope === "community" ? community.id : "",
        communityName: scope === "community" ? community.name || "" : "",
        label: scopeLabel,
      },
      currency: "EUR",
      dateFormat: "AAAA-MM-DD / ISO-8601 UTC en instantes",
      blocks,
      omitted,
      totals: { receipts: receiptTotals },
      rowCount: rowsTotal,
      files: [],
    };
    const allFiles = [
      ...dataFiles,
      { path: "README.md", content: readme(manifest) },
      { path: "manifest.json", content: JSON.stringify(manifest, null, 2) },
    ];
    manifest.files = allFiles.map((file) => file.path);

    const elapsed = performance.now() - started;
    const buffer = await generateZip(allFiles, {
      bytes: MAX_ZIP_BYTES,
      ms: Math.max(1, MAX_MS - elapsed),
    });
    if (buffer.length > MAX_ZIP_BYTES)
      throw new ExportError("El paquete supera el tamaño permitido.", 413);

    recordAudit({
      actor: user,
      action: "export.package",
      resourceType: "package",
      resourceId: scope === "community" ? community.id : "platform",
      outcome: "success",
      req,
      details: {
        scope,
        communityId: scope === "community" ? community.id : "",
        blocks: blocks.map((block) => block.block),
        omitted: omitted.map((block) => block.block),
        rowCount: rowsTotal,
        bytes: buffer.length,
      },
    });

    return {
      buffer,
      filename: `paquete-${scope}-${community?.id || "plataforma"}-${generatedAt.slice(0, 10).replace(/-/g, "")}.zip`,
      contentType: "application/zip",
      manifest,
    };
  } catch (error) {
    if (transaction) {
      try {
        db.exec("ROLLBACK");
      } catch {}
    }
    recordAudit({
      actor: user,
      action: "export.package",
      resourceType: "package",
      resourceId: scope === "community" ? communityId || "" : "platform",
      outcome: error.status === 403 ? "denied" : "failure",
      req,
      details: {
        scope: typeof scope === "string" ? scope.slice(0, 20) : "",
        communityId: typeof communityId === "string" ? communityId.slice(0, 80) : "",
        status: error.status || 500,
      },
    });
    throw error instanceof ExportError
      ? error
      : new ExportError(
          "No se pudo generar el paquete completo. Inténtalo de nuevo.",
          502,
        );
  }
}
