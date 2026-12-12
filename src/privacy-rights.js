import crypto from "node:crypto";
import { db } from "./db.js";
import { uniqueValue } from "./identity.js";
import { recordAudit } from "./audit.js";
import { validEmail, contactError } from "./validation.js";
import { avisarCambioOwner, avisarCambioPerfil } from "./avisos-cambios.js";
import { verifyPassword } from "./auth.js";
import { revokeInvitationsForUser } from "./invitations.js";
import {
  requestAccountDeletion,
  cancelAccountDeletion,
  approveDeletionRequest,
  rejectDeletionRequest,
} from "./account-deletion.js";

const TYPES = new Set([
  "access",
  "portability",
  "rectification",
  "deletion",
  "opposition",
  "restriction",
]);

function addMonths(value, count) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + count);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function requestFromRow(row) {
  if (!row) return null;
  const extensionMonths = Number(row.extensionMonths) || 0;
  const initialDeadline = addMonths(row.requestedAt, 1);
  const deadline = extensionMonths ? addMonths(initialDeadline, extensionMonths) : initialDeadline;
  return {
    ...row,
    extensionMonths,
    deadline,
    overdue:
      ["pending", "processing"].includes(row.state) &&
      !!deadline &&
      Date.parse(deadline) < Date.now(),
  };
}

export function listPrivacyRightsRequests(userId) {
  const requests = db
    .prepare(
      `SELECT id,userId,type,details,state,requestedAt,resolvedAt,resolvedBy,resolutionNote,
              extensionMonths,extensionBasis,extensionReason,extendedAt,extendedBy
       FROM privacy_rights_requests WHERE userId=? ORDER BY requestedAt DESC,id DESC`,
    )
    .all(userId)
    .map(requestFromRow);
  const deletions = db
    .prepare(
      `SELECT r.id,r.userId,r.reason AS details,r.state,r.requestedAt,r.resolvedAt,
              r.resolvedBy,r.resolutionNote,r.extensionMonths,r.extensionBasis,r.extensionReason,r.extendedAt,
              r.extendedBy,u.usuario,u.nombre,u.apellido,u.email
       FROM account_deletion_requests r LEFT JOIN users u ON u.id=r.userId
       WHERE r.userId=?`,
    )
    .all(userId)
    .map((row) => deletionFromRow(row));
  return [...requests, ...deletions].sort(
    (a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt) || b.id.localeCompare(a.id),
  );
}

export function listAllPrivacyRightsRequests() {
  const requests = db
    .prepare(
      `SELECT r.id,r.userId,r.type,r.details,r.state,r.requestedAt,r.resolvedAt,
              r.resolvedBy,r.resolutionNote,r.extensionMonths,r.extensionBasis,r.extensionReason,r.extendedAt,
              r.extendedBy,u.usuario,u.nombre,u.apellido,u.email
       FROM privacy_rights_requests r
       LEFT JOIN users u ON u.id=r.userId
       ORDER BY r.requestedAt DESC,r.id DESC`,
    )
    .all()
    .map(requestFromRow);
  const deletions = db
    .prepare(
      `SELECT r.id,r.userId,r.reason AS details,r.state,r.requestedAt,r.resolvedAt,
              r.resolvedBy,r.resolutionNote,r.extensionMonths,r.extensionBasis,r.extensionReason,r.extendedAt,
              r.extendedBy,u.usuario,u.nombre,u.apellido,u.email
       FROM account_deletion_requests r LEFT JOIN users u ON u.id=r.userId`,
    )
    .all()
    .map((row) => deletionFromRow(row));
  return [...requests, ...deletions].sort(
    (a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt) || a.id.localeCompare(b.id),
  );
}

function deletionFromRow(row) {
  const state =
    row.state === "approved" ? "resolved" : row.state === "cancelled" ? "cancelled" : row.state;
  return requestFromRow({ ...row, type: "deletion", state });
}

export async function resolvePrivacyRightsRequest({
  requestId,
  state,
  resolutionNote = "",
  actor,
  req,
}) {
  if (!["processing", "resolved", "rejected"].includes(state))
    throw fail("Estado de resolución no válido.", 400);
  if (typeof resolutionNote !== "string" || resolutionNote.length > 500)
    throw fail("La constancia no puede superar los 500 caracteres.", 400);
  if (["resolved", "rejected"].includes(state) && !resolutionNote.trim())
    throw fail("Indica la constancia de respuesta o el motivo del rechazo.", 400);
  const row = db
    .prepare("SELECT id,userId,type,state FROM privacy_rights_requests WHERE id=?")
    .get(requestId);
  if (!row) {
    const deletion = db
      .prepare("SELECT id,userId,state FROM account_deletion_requests WHERE id=?")
      .get(requestId);
    if (!deletion) throw fail("Solicitud no encontrada.", 404);
    if (state === "processing") {
      db.prepare(
        `UPDATE account_deletion_requests
         SET state='processing',resolvedAt='',resolvedBy='',resolutionNote=''
         WHERE id=? AND state IN ('pending','processing')`,
      ).run(requestId);
      recordAudit({
        actor,
        action: "privacy.rights-processing",
        resourceType: "privacy_rights_request",
        resourceId: requestId,
        req,
        details: { type: "deletion", state },
      });
      return deletionFromRow(
        db
          .prepare(
            `SELECT r.id,r.userId,r.reason AS details,r.state,r.requestedAt,r.resolvedAt,
                    r.resolvedBy,r.resolutionNote,r.extensionMonths,r.extensionBasis,r.extensionReason,
                    r.extendedAt,r.extendedBy,u.usuario,u.nombre,u.apellido,u.email
             FROM account_deletion_requests r LEFT JOIN users u ON u.id=r.userId WHERE r.id=?`,
          )
          .get(requestId),
      );
    }
    if (state === "resolved") {
      await approveDeletionRequest(requestId, actor, { resolutionNote: resolutionNote.trim() });
      return deletionFromRow(
        db
          .prepare(
            `SELECT r.id,r.userId,r.reason AS details,r.state,r.requestedAt,r.resolvedAt,
                    r.resolvedBy,r.resolutionNote,r.extensionMonths,r.extensionBasis,r.extensionReason,
                    r.extendedAt,r.extendedBy,u.usuario,u.nombre,u.apellido,u.email
             FROM account_deletion_requests r LEFT JOIN users u ON u.id=r.userId WHERE r.id=?`,
          )
          .get(requestId),
      );
    }
    const result = rejectDeletionRequest(requestId, actor, resolutionNote.trim());
    return deletionFromRow({
      ...result,
      details: result.reason,
      type: "deletion",
    });
  }
  if (["resolved", "rejected", "cancelled"].includes(row.state))
    throw fail("La solicitud ya fue cerrada.", 409);
  db.prepare(
    `UPDATE privacy_rights_requests
     SET state=?,resolvedAt=?,resolvedBy=?,resolutionNote=? WHERE id=?`,
  ).run(
    state,
    state === "processing" ? "" : new Date().toISOString(),
    state === "processing" ? "" : actor.id,
    resolutionNote.trim(),
    requestId,
  );
  recordAudit({
    actor,
    action: `privacy.rights-${state}`,
    resourceType: "privacy_rights_request",
    resourceId: requestId,
    req,
    details: { type: row.type, state },
  });
  return db
    .prepare(
      `SELECT id,userId,type,details,state,requestedAt,resolvedAt,resolvedBy,resolutionNote,
              extensionMonths,extensionBasis,extensionReason,extendedAt,extendedBy
       FROM privacy_rights_requests WHERE id=?`,
    )
    .get(requestId);
}

export function extendPrivacyRightsRequest({ requestId, months, basis, reason, actor, req }) {
  if (!Number.isInteger(months) || months < 1 || months > 2)
    throw fail("La prórroga debe ser de uno o dos meses.", 400);
  if (!["complexity", "number_of_requests"].includes(basis))
    throw fail("Selecciona la causa legal de la prórroga.", 400);
  if (typeof reason !== "string" || !reason.trim() || reason.length > 500)
    throw fail("Indica el motivo de la prórroga en un máximo de 500 caracteres.", 400);

  db.exec("BEGIN IMMEDIATE");
  try {
    let table = "privacy_rights_requests";
    let request = db
      .prepare(
        "SELECT id,userId,type,state,requestedAt,extensionMonths FROM privacy_rights_requests WHERE id=?",
      )
      .get(requestId);
    if (!request) {
      table = "account_deletion_requests";
      request = db
        .prepare(
          "SELECT id,userId,state,requestedAt,extensionMonths FROM account_deletion_requests WHERE id=?",
        )
        .get(requestId);
    }
    if (!request) throw fail("Solicitud no encontrada.", 404);
    if (!["pending", "processing"].includes(request.state))
      throw fail("Solo se puede ampliar el plazo de una solicitud activa.", 409);
    if (Number(request.extensionMonths) > 0)
      throw fail("Esta solicitud ya tiene una prórroga.", 409);
    const initialDeadline = Date.parse(addMonths(request.requestedAt, 1));
    if (!Number.isFinite(initialDeadline) || Date.now() >= initialDeadline)
      throw fail("La prórroga debe comunicarse antes de vencer el plazo inicial.", 409);

    const extendedAt = new Date().toISOString();
    const result = db
      .prepare(
        `UPDATE ${table}
         SET extensionMonths=?,extensionBasis=?,extensionReason=?,extendedAt=?,extendedBy=?
         WHERE id=? AND extensionMonths=0 AND state IN ('pending','processing')`,
      )
      .run(months, basis, reason.trim(), extendedAt, actor.id, requestId);
    if (!result.changes) throw fail("La solicitud ya fue modificada.", 409);
    recordAudit({
      actor,
      action: "privacy.rights-extended",
      resourceType: "privacy_rights_request",
      resourceId: requestId,
      req,
      details: { type: request.type || "deletion", months },
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return listAllPrivacyRightsRequests().find((item) => item.id === requestId);
}

export function createPrivacyRightsRequest({ user, type, details = "", password, req }) {
  if (!user) throw fail("Inicia sesión para solicitar tus derechos.", 401);
  if (!TYPES.has(type)) throw fail("Tipo de solicitud no válido.", 400);
  if (typeof details !== "string" || details.length > 1000)
    throw fail("Los detalles no pueden superar los 1000 caracteres.", 400);
  if (type === "deletion") {
    if (
      typeof password !== "string" ||
      password.length > 128 ||
      !verifyPassword(password, user.passwordHash)
    )
      throw fail("La contraseña actual es incorrecta.", 401);
    const request = requestAccountDeletion({ user, reason: details });
    return deletionFromRow({ ...request, details: request.reason, type });
  }
  const id = crypto.randomUUID();
  const requestedAt = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (
      db
        .prepare(
          "SELECT 1 FROM privacy_rights_requests WHERE userId=? AND type=? AND state IN ('pending','processing')",
        )
        .get(user.id, type)
    )
      throw fail("Ya tienes una solicitud de este derecho pendiente.", 409);
    db.prepare(
      `INSERT INTO privacy_rights_requests
       (id,userId,type,details,state,requestedAt) VALUES (?,?,?,?,'pending',?)`,
    ).run(id, user.id, type, details.trim(), requestedAt);
    recordAudit({
      actor: user,
      action: "privacy.rights-requested",
      resourceType: "privacy_rights_request",
      resourceId: id,
      req,
      details: { type },
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return listPrivacyRightsRequests(user.id).find((item) => item.id === id);
}

export function cancelPrivacyRightsRequest({ user, requestId, req }) {
  const row = db
    .prepare("SELECT id,state FROM privacy_rights_requests WHERE id=? AND userId=?")
    .get(requestId, user.id);
  if (!row) {
    const deletion = db
      .prepare("SELECT id FROM account_deletion_requests WHERE id=? AND userId=?")
      .get(requestId, user.id);
    if (!deletion) {
      recordAudit({
        actor: user,
        action: "privacy.rights-cancel-denied",
        resourceType: "privacy_rights_request",
        resourceId: requestId,
        req,
      });
      throw fail("Solicitud no encontrada.", 404);
    }
    return deletionFromRow(cancelAccountDeletion({ user, requestId: deletion.id }));
  }
  if (!["pending", "processing"].includes(row.state))
    throw fail("Solo se puede cancelar una solicitud pendiente.", 409);
  db.prepare(
    "UPDATE privacy_rights_requests SET state='cancelled',resolvedAt=?,resolvedBy=? WHERE id=?",
  ).run(new Date().toISOString(), user.id, requestId);
  recordAudit({
    actor: user,
    action: "privacy.rights-cancelled",
    resourceType: "privacy_rights_request",
    resourceId: requestId,
    req,
  });
  return listPrivacyRightsRequests(user.id).find((item) => item.id === requestId);
}

export function updateOwnContact({ user, data, req }) {
  if (!user) throw fail("Inicia sesión para modificar tus datos.", 401);
  const allowed = {};
  const limits = {
    email: 254,
    phone: 30,
    otherPhone: 30,
    address: 200,
    province: 100,
    city: 100,
    postalCode: 10,
  };
  for (const [key, value] of Object.entries(data)) {
    if (!Object.hasOwn(limits, key)) throw fail(`El campo "${key}" no se puede modificar.`, 400);
    if (typeof value !== "string" || value.length > limits[key])
      throw fail(`El campo "${key}" no es válido.`, 400);
    allowed[key] = value.trim();
  }
  if (!Object.keys(allowed).length) throw fail("Indica al menos un dato de contacto.", 400);
  const error = contactError(allowed);
  if (error) throw fail(error, 400);
  if (allowed.email && uniqueValue("email")) {
    const email = String(allowed.email).trim().toLowerCase();
    if (!validEmail(email)) throw fail("El email no es válido.", 400);
    const existing = db
      .prepare("SELECT id FROM users WHERE LOWER(email)=LOWER(?) AND id<>?")
      .get(email, user.id);
    if (existing) throw fail("Ese email ya está asociado a otra cuenta.", 409);
  }
  const normalized = {
    email: allowed.email === undefined ? user.email : allowed.email.toLowerCase(),
    phone: allowed.phone === undefined ? user.phone || "" : String(allowed.phone).trim(),
    otherPhone:
      allowed.otherPhone === undefined ? user.otherPhone || "" : String(allowed.otherPhone).trim(),
    address: allowed.address === undefined ? user.address || "" : allowed.address,
    province: allowed.province === undefined ? user.province || "" : allowed.province,
    city: allowed.city === undefined ? user.city || "" : allowed.city,
    postalCode: allowed.postalCode === undefined ? user.postalCode || "" : allowed.postalCode,
  };
  const notifications = [];
  const beforeUser = { ...user };
  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE users SET email=?,phone=?,otherPhone=?,address=?,province=?,city=?,postalCode=?
       WHERE id=?`,
    ).run(
      normalized.email,
      normalized.phone,
      normalized.otherPhone,
      normalized.address,
      normalized.province,
      normalized.city,
      normalized.postalCode,
      user.id,
    );
    if (normalized.email !== String(user.email || "").toLowerCase())
      revokeInvitationsForUser(user.id, "El email de la cuenta cambió.");
    const afterUser = db.prepare("SELECT * FROM users WHERE id=?").get(user.id);
    notifications.push(() =>
      avisarCambioPerfil({
        tipo: "user",
        antes: beforeUser,
        despues: afterUser,
        actor: user,
      }),
    );
    for (const row of db.prepare("SELECT * FROM owners WHERE userId=?").all(user.id)) {
      const before = { ...row };
      db.prepare(
        `UPDATE owners SET email=?,phone=?,otherPhone=?,address=?,province=?,city=?,postalCode=?,
         emailVerified=?,emailVerifiedAt=?,phoneVerified=?,phoneVerifiedAt=? WHERE id=?`,
      ).run(
        allowed.email !== undefined ? normalized.email : row.email,
        allowed.phone !== undefined ? normalized.phone : row.phone,
        allowed.otherPhone !== undefined ? normalized.otherPhone : row.otherPhone,
        allowed.address !== undefined ? normalized.address : row.address,
        allowed.province !== undefined ? normalized.province : row.province,
        allowed.city !== undefined ? normalized.city : row.city,
        allowed.postalCode !== undefined ? normalized.postalCode : row.postalCode,
        allowed.email !== undefined ? 0 : row.emailVerified,
        allowed.email !== undefined ? "" : row.emailVerifiedAt,
        allowed.phone !== undefined || allowed.otherPhone !== undefined ? 0 : row.phoneVerified,
        allowed.phone !== undefined || allowed.otherPhone !== undefined ? "" : row.phoneVerifiedAt,
        row.id,
      );
      const after = db.prepare("SELECT * FROM owners WHERE id=?").get(row.id);
      notifications.push(() => avisarCambioOwner(before, after, user));
    }
    for (const row of db.prepare("SELECT * FROM tenants WHERE userId=?").all(user.id)) {
      const before = { ...row };
      db.prepare(
        `UPDATE tenants SET email=?,phone=?,otherPhone=?,address=?,province=?,city=?,postalCode=?,
         emailVerified=?,emailVerifiedAt=?,phoneVerified=?,phoneVerifiedAt=? WHERE id=?`,
      ).run(
        allowed.email !== undefined ? normalized.email : row.email,
        allowed.phone !== undefined ? normalized.phone : row.phone,
        allowed.otherPhone !== undefined ? normalized.otherPhone : row.otherPhone,
        allowed.address !== undefined ? normalized.address : row.address,
        allowed.province !== undefined ? normalized.province : row.province,
        allowed.city !== undefined ? normalized.city : row.city,
        allowed.postalCode !== undefined ? normalized.postalCode : row.postalCode,
        allowed.email !== undefined ? 0 : row.emailVerified,
        allowed.email !== undefined ? "" : row.emailVerifiedAt,
        allowed.phone !== undefined || allowed.otherPhone !== undefined ? 0 : row.phoneVerified,
        allowed.phone !== undefined || allowed.otherPhone !== undefined ? "" : row.phoneVerifiedAt,
        row.id,
      );
      const after = db.prepare("SELECT * FROM tenants WHERE id=?").get(row.id);
      notifications.push(() =>
        avisarCambioPerfil({
          tipo: "tenant",
          antes: before,
          despues: after,
          actor: user,
        }),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  for (const notify of notifications)
    notify().catch((error) =>
      console.error("[privacy] no se pudo notificar la rectificación de contacto:", error.message),
    );
  recordAudit({
    actor: user,
    action: "privacy.contact-rectified",
    resourceType: "user",
    resourceId: user.id,
    req,
    details: { fields: Object.keys(allowed).sort() },
  });
  return {
    ok: true,
    changedFields: Object.keys(allowed).sort(),
  };
}
