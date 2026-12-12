import crypto from "node:crypto";
import { db } from "./db.js";
import { allowed } from "./security.js";
import { recordAudit } from "./audit.js";
import {
  availableChannels,
  canInvite,
  createInvitation,
  normalizeInvitationChannels,
  normalizeInvitationPerson,
  normalizeInvitationProfile,
} from "./invitations.js";
import { detectDocumentType } from "../public/js/utils.js";
import { uniqueValue } from "./identity.js";

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (value, max = 300) =>
  String(value ?? "")
    .trim()
    .slice(0, max);
const lower = (value) => text(value, 300).toLowerCase();
const MAX_IMPORT_ROWS = 500;
const PREVIEW_TTL_MS = 24 * 3600000;
const ACTIVE_INVITATION_STATES = ["pending", "sending", "sent"];

const HEADER_ALIASES = {
  perfil: ["perfil", "tipo", "tipo_de_perfil", "profile"],
  nombre: ["nombre", "name"],
  apellido: ["apellido", "apellidos", "surname"],
  documento: ["documento", "dni", "nie", "cif", "documentid", "documento_identidad"],
  documentType: ["tipo_documento", "tipodocumento", "document_type", "documenttype", "tipo_doc"],
  email: ["email", "correo", "e_mail", "mail"],
  telefono: ["telefono", "phone", "movil", "celular"],
  direccion: ["direccion", "address"],
  localidad: ["localidad", "ciudad", "city", "municipio"],
  provincia: ["provincia", "province"],
  codigoPostal: ["codigo_postal", "codigopostal", "cp", "postal", "zip"],
  comunidad: ["comunidad", "community", "comunidad_nombre"],
  inmueble: ["inmueble", "propiedad", "vivienda", "piso", "plot", "property", "inmueble_id"],
  canal: ["canal", "canales", "canal_de_envio", "channels", "channel"],
  contratoInicio: ["contrato_inicio", "inicio_contrato", "contract_start", "inicio"],
  contratoFin: ["contrato_fin", "fin_contrato", "contract_end", "fin"],
};

function normalizeHeader(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function headerKey(header) {
  const normalized = normalizeHeader(header);
  for (const [key, aliases] of Object.entries(HEADER_ALIASES))
    if (aliases.includes(normalized)) return key;
  return "";
}

function parseCsv(content) {
  const source = content.replace(/^\uFEFF/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] || "";
  const delimiter = [
    [";", (firstLine.match(/;/g) || []).length],
    [",", (firstLine.match(/,/g) || []).length],
    ["\t", (firstLine.match(/\t/g) || []).length],
  ].sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    if (char === "\r") continue;
    field += char;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function parseXlsx(buffer) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw fail("El archivo no contiene ninguna hoja.");
  const rows = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const values = [];
    for (let column = 1; column <= row.cellCount; column += 1)
      values.push(row.getCell(column).text ?? "");
    rows.push(values);
  });
  return rows;
}

function toObjects(rows) {
  if (!rows.length) throw fail("El archivo está vacío.");
  const headers = rows[0].map(headerKey);
  if (!headers.some(Boolean))
    throw fail("La primera fila debe contener los títulos de las columnas.");
  return rows
    .slice(1)
    .filter((row) => row.some((value) => text(value)))
    .map((row) => {
      const item = {};
      headers.forEach((key, index) => {
        if (key) item[key] = text(row[index], 500);
      });
      return item;
    });
}

async function rowsFromFile(buffer, filename) {
  const extension = String(filename || "")
    .split(".")
    .pop()
    .toLowerCase();
  if (extension === "xlsx") return toObjects(await parseXlsx(buffer));
  if (["csv", "txt"].includes(extension)) {
    const content = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    return toObjects(parseCsv(content));
  }
  throw fail("El archivo debe ser CSV o XLSX.");
}

function communityOf(property) {
  return db.prepare("SELECT id,name FROM communities WHERE id=?").get(property.communityId);
}

function findProperty(row) {
  const reference = text(row.inmueble, 120);
  if (!reference) return { error: "Indicá el inmueble (identificador, nombre o dirección)." };
  const communityReference = lower(row.comunidad);
  const matches = db
    .prepare("SELECT * FROM properties ORDER BY createdAt")
    .all()
    .filter(
      (property) =>
        property.id === reference ||
        [property.plot, property.address, property.cadastralRef].some(
          (value) => lower(value) && lower(value) === lower(reference),
        ),
    );
  if (!matches.length)
    return {
      error: `No se encontró el inmueble «${reference}»${
        row.comunidad ? ` en «${row.comunidad}»` : ""
      }.`,
    };
  const inCommunity = communityReference
    ? matches.filter((property) => {
        const community = communityOf(property);
        return [property.communityId, community?.name || "", property.communityName || ""].some(
          (value) => lower(value) === communityReference,
        );
      })
    : matches;
  if (!inCommunity.length)
    return {
      error: `El inmueble «${reference}» no pertenece a la comunidad «${row.comunidad}». Un inmueble no se mueve de comunidad.`,
    };
  if (inCommunity.length > 1)
    return {
      error: `Hay varios inmuebles que coinciden con «${reference}». Indicá la comunidad exacta.`,
    };
  return { property: inCommunity[0] };
}

function parseChannels(value) {
  const raw = text(value, 120);
  if (!raw) return { channels: ["email"], error: "" };
  if (["ninguno", "ninguna", "sin_canal", "-"].includes(raw.toLowerCase()))
    return {
      channels: [],
      error: "Elegí al menos un canal: la invitación no se muestra en pantalla.",
    };
  const channels = [
    ...new Set(
      raw
        .split(/[|,;/\s]+/)
        .map((channel) => channel.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  return { channels, error: "" };
}

function profileParts(profile) {
  return {
    owner: profile === "propietario" || profile === "ambos",
    tenant: profile === "inquilino" || profile === "ambos",
  };
}

function previewRow(actor, row, line) {
  const errors = [];
  const warnings = [];
  let profile;
  try {
    profile = normalizeInvitationProfile(row.perfil || "propietario");
  } catch (error) {
    errors.push(error.message);
    profile = "propietario";
  }
  let person = null;
  if (!text(row.documentType, 10) && text(row.documento, 20))
    row.documentType = detectDocumentType(row.documento);
  try {
    person = normalizeInvitationPerson(row);
  } catch (error) {
    errors.push(error.message);
  }
  const propertyMatch = findProperty(row);
  if (propertyMatch.error) errors.push(propertyMatch.error);
  const property = propertyMatch.property || null;
  if (property && !allowed(actor, "property:read", property.id))
    errors.push("No tienes permiso sobre el inmueble indicado.");
  const channelInfo = parseChannels(row.canal);
  if (channelInfo.error) errors.push(channelInfo.error);
  const channels = channelInfo.channels;
  let normalizedChannels = [];
  try {
    normalizedChannels = normalizeInvitationChannels(channels);
  } catch (error) {
    errors.push(error.message);
  }
  const available = availableChannels();
  if (!available.email)
    errors.push("El envío de email no está habilitado; la activación exige verificar el email.");
  for (const channel of normalizedChannels)
    if (!available[channel])
      errors.push(
        channel === "whatsapp"
          ? "WhatsApp requiere una plantilla aprobada configurada."
          : `El canal ${channel} no está habilitado en Proveedores de comunicación.`,
      );
  const parts = profileParts(profile);
  if (person && property) {
    if (parts.owner) {
      const owner = db
        .prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)")
        .get(person.documento);
      if (owner) {
        if (!allowed(actor, "owner:read", owner.id))
          errors.push("No tienes permiso para ver la ficha de propietario existente.");
        else if (!canInvite(actor, owner.id))
          errors.push("No tienes permiso para invitar desde la ficha de propietario existente.");
        else if (owner.userId) {
          const pending = db
            .prepare(
              `SELECT id FROM user_invitations WHERE userId=? AND state IN ('pending','sending','sent')`,
            )
            .get(owner.userId);
          if (pending) warnings.push("La ficha ya tiene una invitación pendiente.");
        }
      } else if (!allowed(actor, "owner:create", property.id)) {
        errors.push("No tienes permiso para crear propietarios en ese inmueble.");
      }
    }
    if (parts.tenant) {
      const tenant = db
        .prepare("SELECT * FROM tenants WHERE propertyId=? AND UPPER(documentId)=UPPER(?)")
        .get(property.id, person.documento);
      if (tenant) {
        if (!allowed(actor, "tenant:read", tenant.id))
          errors.push("No tienes permiso para ver la ficha de inquilino existente.");
        else if (!canInvite(actor, tenant.id))
          errors.push("No tienes permiso para invitar desde la ficha de inquilino existente.");
      } else if (!allowed(actor, "tenant:create", property.id)) {
        errors.push("No tienes permiso para crear inquilinos en ese inmueble.");
      }
    }
  }
  return {
    line,
    perfil: profile,
    nombre: person?.nombre || text(row.nombre, 60),
    apellido: person?.apellido || text(row.apellido, 80),
    documento: person?.documento || text(row.documento, 20),
    documentType: person?.documentType || text(row.documentType, 10).toUpperCase() || "DNI",
    email: person?.email || lower(row.email),
    telefono: person?.telefono || text(row.telefono, 30),
    direccion: person?.direccion || text(row.direccion, 200),
    localidad: person?.localidad || text(row.localidad, 100),
    provincia: person?.provincia || text(row.provincia, 100),
    codigoPostal: person?.codigoPostal || text(row.codigoPostal, 5),
    comunidad: (property && communityOf(property)?.name) || text(row.comunidad, 120),
    inmueble: property?.plot || property?.address || text(row.inmueble, 120),
    propertyIds: parts.owner ? [property?.id].filter(Boolean) : [],
    tenantPropertyId: parts.tenant ? property?.id || "" : "",
    canales: normalizedChannels,
    contratoInicio: text(row.contratoInicio, 10),
    contratoFin: text(row.contratoFin, 10),
    errors,
    warnings,
    accion: "crear",
    detalle: "",
  };
}

function samePersonData(first, next) {
  for (const [label, current, incoming] of [
    ["nombre", first.nombre, next.nombre],
    ["apellidos", first.apellido, next.apellido],
    ["tipo de documento", first.documentType, next.documentType],
    ["email", first.email, next.email],
    ["teléfono", first.telefono, next.telefono],
  ])
    if (lower(current) && lower(incoming) && lower(current) !== lower(incoming))
      return `${label} distinto entre las filas ${first.line} y ${next.line}`;
  return "";
}

function mergeDuplicates(rows) {
  const groups = new Map();
  const output = [];
  for (const row of rows) {
    // Con el DNI configurado como no único, dos personas pueden compartirlo:
    // no se fusionan filas distintas por documento.
    const key = uniqueValue("dni") ? row.documento.toUpperCase() : "";
    if (!key) {
      output.push(row);
      continue;
    }
    const current = groups.get(key);
    if (!current) {
      const group = {
        ...row,
        ownerPropertyIds: [...(row.propertyIds || [])],
        tenantPropertyIds: row.tenantPropertyId ? [row.tenantPropertyId] : [],
        lines: [row.line],
        warnings: [...row.warnings],
        errors: [...row.errors],
      };
      groups.set(key, group);
      output.push(group);
      continue;
    }
    current.lines.push(row.line);
    current.errors.push(...row.errors);
    current.warnings.push(`Fila ${row.line} unida a la misma ficha por documento.`);
    const conflict = samePersonData(current, row);
    if (conflict) current.errors.push(`Datos contradictorios: ${conflict}.`);
    for (const propertyId of row.propertyIds || [])
      if (!current.ownerPropertyIds.includes(propertyId)) current.ownerPropertyIds.push(propertyId);
    if (row.tenantPropertyId && !current.tenantPropertyIds.includes(row.tenantPropertyId))
      current.tenantPropertyIds.push(row.tenantPropertyId);
    const parts = new Set([current.perfil, row.perfil]);
    current.perfil =
      parts.has("ambos") || (parts.has("propietario") && parts.has("inquilino"))
        ? "ambos"
        : parts.has("inquilino")
          ? "inquilino"
          : "propietario";
  }
  return output.map((group) => {
    const errors = [...new Set(group.errors)];
    const tenantPropertyId = group.tenantPropertyIds[0] || "";
    if (group.tenantPropertyIds.length > 1)
      errors.push(
        "Un inquilino no puede figurar en dos inmuebles. Corregí las filas indicadas; no se elige uno en silencio.",
      );
    if (group.perfil === "inquilino" && !tenantPropertyId)
      errors.push("Indicá el inmueble del inquilino.");
    if (
      (group.perfil === "propietario" || group.perfil === "ambos") &&
      !group.ownerPropertyIds.length
    )
      errors.push("Indicá al menos un inmueble del propietario.");
    return {
      ...group,
      propertyIds: group.perfil === "inquilino" ? [] : group.ownerPropertyIds,
      tenantPropertyId: group.perfil === "propietario" ? "" : tenantPropertyId,
      errors,
      warnings: [...new Set(group.warnings)],
      line: group.lines.join(", "),
    };
  });
}

function assertUniqueAccounts(rows) {
  const byEmail = uniqueValue("email") ? new Map() : null;
  const byDocument = uniqueValue("dni") ? new Map() : null;
  for (const row of rows) {
    if (byEmail && row.email) {
      const key = lower(row.email);
      const previous = byEmail.get(key);
      if (previous && previous.documento.toUpperCase() !== row.documento.toUpperCase()) {
        const message = "El mismo email aparece con documentos distintos en el archivo.";
        previous.errors.push(message);
        row.errors.push(message);
      } else byEmail.set(key, row);
    }
    const document = row.documento.toUpperCase();
    if (!byDocument || !document) continue;
    const other = byDocument.get(document);
    if (
      other &&
      lower(other.email) &&
      lower(row.email) &&
      lower(other.email) !== lower(row.email)
    ) {
      const message = "El mismo documento aparece con emails distintos en el archivo.";
      other.errors.push(message);
      row.errors.push(message);
    } else byDocument.set(document, row);
  }
}

// El mensaje de la vista previa debe coincidir con lo que hará la confirmación:
// con admin:users se corrigen los datos de la cuenta; con user:invite solo la ficha.
function accountUpdateDetail(actor, user) {
  return allowed(actor, "admin:users", user.id)
    ? "La cuenta está activa: se actualizan sus datos y sus fichas; no se crea una invitación."
    : "La cuenta está activa: se actualizan solo sus fichas; la cuenta no cambia sin admin:users. No se crea una invitación.";
}

function classify(actor, row) {
  if (row.errors.length) {
    row.accion = "error";
    row.detalle = row.errors[0];
    return row;
  }
  const user = db.prepare("SELECT * FROM users WHERE LOWER(email)=?").get(lower(row.email));
  if (user) {
    if (!user.activo) {
      row.accion = "error";
      row.detalle = "La cuenta asociada a ese email está desactivada.";
      return row;
    }
    if (user.ssoProvider) {
      row.accion = "error";
      row.detalle = "Ese email pertenece a una cuenta con acceso externo.";
      return row;
    }
    if (user.passwordHash) {
      row.accion = "vincular";
      row.detalle = accountUpdateDetail(actor, user);
      return row;
    }
    if (user.rol !== "user") {
      row.accion = "error";
      row.detalle = "Ese email pertenece a una cuenta de administración.";
      return row;
    }
    const pending = db
      .prepare(
        `SELECT id FROM user_invitations WHERE userId=? AND state IN ('pending','sending','sent')`,
      )
      .get(user.id);
    if (pending) {
      row.accion = "vincular";
      row.detalle = "Se actualizan los datos y se reemplaza la invitación pendiente por una nueva.";
      return row;
    }
  }
  const parts = profileParts(row.perfil);
  const existingOwner = parts.owner
    ? db.prepare("SELECT id,userId FROM owners WHERE UPPER(dni)=UPPER(?)").get(row.documento)
    : null;
  const existingTenant = parts.tenant
    ? db
        .prepare("SELECT id,userId FROM tenants WHERE propertyId=? AND UPPER(documentId)=UPPER(?)")
        .get(row.tenantPropertyId, row.documento)
    : null;
  // La ficha existente puede estar vinculada a una cuenta activa aunque el
  // email de la fila sea otro: la vista previa debe decir que solo cambia la ficha.
  const linkedUserId = existingOwner?.userId || existingTenant?.userId || "";
  const linkedUser = linkedUserId
    ? db.prepare("SELECT * FROM users WHERE id=?").get(linkedUserId)
    : null;
  if (linkedUser) {
    if (!linkedUser.activo) {
      row.accion = "error";
      row.detalle = "La cuenta vinculada a esa ficha está desactivada.";
      return row;
    }
    if (linkedUser.ssoProvider) {
      row.accion = "error";
      row.detalle = "Esa ficha está vinculada a una cuenta con acceso externo.";
      return row;
    }
    if (linkedUser.rol !== "user") {
      row.accion = "error";
      row.detalle = "Esa ficha está vinculada a una cuenta de administración.";
      return row;
    }
    if (linkedUser.passwordHash) {
      row.accion = "vincular";
      row.detalle = accountUpdateDetail(actor, linkedUser);
      return row;
    }
  }
  row.accion = existingOwner || existingTenant || user ? "vincular" : "crear";
  row.detalle =
    row.accion === "vincular"
      ? "Se vincula a la ficha existente con una cuenta sin contraseña."
      : "Se crea la ficha, la cuenta y la invitación.";
  return row;
}

function purgeOldBatches() {
  db.prepare("DELETE FROM user_import_batches WHERE createdAt < ?").run(
    new Date(Date.now() - 7 * 24 * 3600000).toISOString(),
  );
}

export async function createImportPreview({ actor, buffer, filename, req }) {
  const rows = await rowsFromFile(buffer, filename);
  if (rows.length > MAX_IMPORT_ROWS)
    throw fail(`El archivo no puede superar las ${MAX_IMPORT_ROWS} filas.`);
  if (!rows.length) throw fail("No hay filas de datos para importar.");
  purgeOldBatches();
  const preview = mergeDuplicates(rows.map((row, index) => previewRow(actor, row, index + 2)));
  assertUniqueAccounts(preview);
  for (const row of preview) classify(actor, row);
  const summary = {
    total: preview.length,
    validas: preview.filter((row) => row.accion === "crear" || row.accion === "vincular").length,
    conErrores: preview.filter((row) => row.accion === "error").length,
    aCrear: preview.filter((row) => row.accion === "crear").length,
    aVincular: preview.filter((row) => row.accion === "vincular").length,
    omitidas: preview.filter((row) => row.accion === "omitir").length,
  };
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    "INSERT INTO user_import_batches(id,createdBy,createdAt,status,data,summary) VALUES (?,?,?,'preview',?,?)",
  ).run(id, actor.id, createdAt, JSON.stringify(preview), JSON.stringify(summary));
  recordAudit({
    actor,
    action: "invitation.bulk-preview",
    resourceType: "user-import",
    resourceId: id,
    req,
    details: summary,
  });
  return {
    batchId: id,
    expiresAt: new Date(Date.now() + PREVIEW_TTL_MS).toISOString(),
    rows: preview,
    summary,
  };
}

export async function confirmImport({ actor, batchId, req }) {
  const batch = db
    .prepare("SELECT * FROM user_import_batches WHERE id=? AND createdBy=?")
    .get(batchId, actor.id);
  if (!batch) throw fail("La vista previa no existe o caducó. Volvé a cargar el archivo.", 404);
  if (batch.status !== "preview") throw fail("Esa importación ya fue confirmada.", 409);
  if (Date.parse(batch.createdAt) < Date.now() - PREVIEW_TTL_MS)
    throw fail("La vista previa caducó. Volvé a cargar el archivo.", 410);
  let rows;
  try {
    rows = JSON.parse(batch.data);
  } catch {
    rows = [];
  }
  const outcome = (row, estado, mensaje, extra = {}) => ({
    line: row.line,
    estado,
    nombre: row.nombre,
    email: row.email,
    perfil: row.perfil,
    inmueble: row.inmueble,
    mensaje,
    ...extra,
  });
  const results = [];
  for (const row of rows) {
    if (row.accion === "error" || row.errors?.length) {
      results.push(outcome(row, "error", row.detalle || row.errors[0] || "La fila tiene errores."));
      continue;
    }
    if (row.accion === "omitir") {
      results.push(outcome(row, "omitida", row.detalle || "Ya tenía una invitación pendiente."));
      continue;
    }
    try {
      const created = createInvitation({
        actor,
        data: {
          perfil: row.perfil,
          persona: row,
          propertyIds: row.propertyIds,
          tenantPropertyId: row.tenantPropertyId,
          canales: row.canales,
          contrato: { contractStart: row.contratoInicio, contractEnd: row.contratoFin },
          batchId: batch.id,
        },
        req,
      });
      results.push(
        outcome(
          row,
          created.actualizado ? "actualizada" : "creada",
          created.actualizado ? created.mensaje : "Invitación creada y encolada.",
          created.invitation ? { invitationId: created.invitation.id } : {},
        ),
      );
    } catch (error) {
      results.push(outcome(row, "error", error.message || "No se pudo crear la invitación."));
    }
  }
  const summary = {
    total: results.length,
    creadas: results.filter((row) => row.estado === "creada").length,
    actualizadas: results.filter((row) => row.estado === "actualizada").length,
    fallidas: results.filter((row) => row.estado === "error").length,
    omitidas: results.filter((row) => row.estado === "omitida").length,
  };
  db.prepare("UPDATE user_import_batches SET status='done',data=?,summary=? WHERE id=?").run(
    JSON.stringify(results),
    JSON.stringify(summary),
    batch.id,
  );
  recordAudit({
    actor,
    action: "invitation.bulk-commit",
    resourceType: "user-import",
    resourceId: batch.id,
    req,
    details: summary,
  });
  return { batchId: batch.id, summary, results };
}

function csvCell(value) {
  let cell = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  return `"${cell.replace(/"/g, '""')}"`;
}

export function importReport({ actor, batchId }) {
  const batch = db
    .prepare("SELECT * FROM user_import_batches WHERE id=? AND createdBy=?")
    .get(batchId, actor.id);
  if (!batch) throw fail("La importación no existe.", 404);
  if (batch.status !== "done")
    throw fail("Confirmá la importación antes de descargar el reporte.", 409);
  let results;
  try {
    results = JSON.parse(batch.data);
  } catch {
    results = [];
  }
  const header = ["fila", "estado", "perfil", "nombre", "email", "inmueble", "mensaje"];
  const lines = [
    header.map(csvCell).join(";"),
    ...results.map((row) =>
      [row.line, row.estado, row.perfil, row.nombre, row.email, row.inmueble, row.mensaje]
        .map(csvCell)
        .join(";"),
    ),
  ];
  return {
    filename: `resultado-invitaciones-${batchId.slice(0, 8)}.csv`,
    csv: `\uFEFF${lines.join("\r\n")}\r\n`,
  };
}
