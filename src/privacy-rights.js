import crypto from "node:crypto";
import { db } from "./db.js";
import { recordAudit } from "./audit.js";
import { validEmail, contactError } from "./validation.js";
import { avisarCambioOwner, avisarCambioPerfil } from "./avisos-cambios.js";

const TYPES = new Set([
  "access",
  "portability",
  "rectification",
  "deletion",
  "opposition",
  "restriction",
]);

function addMonth(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function requestFromRow(row) {
  if (!row) return null;
  const deadline = addMonth(row.requestedAt);
  return {
    ...row,
    deadline,
    overdue:
      ["pending", "processing"].includes(row.state) &&
      !!deadline &&
      Date.parse(deadline) < Date.now(),
  };
}

export function listPrivacyRightsRequests(userId) {
  return db
    .prepare(
      `SELECT id,userId,type,details,state,requestedAt,resolvedAt,resolvedBy,resolutionNote
       FROM privacy_rights_requests WHERE userId=? ORDER BY requestedAt DESC,id DESC`,
    )
    .all(userId)
    .map(requestFromRow);
}

export function listAllPrivacyRightsRequests() {
  return db
    .prepare(
      `SELECT r.id,r.userId,r.type,r.details,r.state,r.requestedAt,r.resolvedAt,
              r.resolvedBy,r.resolutionNote,u.usuario,u.nombre,u.apellido,u.email
       FROM privacy_rights_requests r
       LEFT JOIN users u ON u.id=r.userId
       ORDER BY r.requestedAt DESC,r.id DESC`,
    )
    .all()
    .map(requestFromRow);
}

export function resolvePrivacyRightsRequest({ requestId, state, resolutionNote = "", actor, req }) {
  if (!["processing", "resolved", "rejected"].includes(state))
    throw fail("Estado de resolución no válido.", 400);
  if (typeof resolutionNote !== "string" || resolutionNote.length > 500)
    throw fail("La constancia no puede superar los 500 caracteres.", 400);
  const row = db
    .prepare("SELECT id,userId,type,state FROM privacy_rights_requests WHERE id=?")
    .get(requestId);
  if (!row) throw fail("Solicitud no encontrada.", 404);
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
      `SELECT id,userId,type,details,state,requestedAt,resolvedAt,resolvedBy,resolutionNote
       FROM privacy_rights_requests WHERE id=?`,
    )
    .get(requestId);
}

export function createPrivacyRightsRequest({ user, type, details = "", req }) {
  if (!user) throw fail("Inicia sesión para solicitar tus derechos.", 401);
  if (!TYPES.has(type)) throw fail("Tipo de solicitud no válido.", 400);
  if (typeof details !== "string" || details.length > 1000)
    throw fail("Los detalles no pueden superar los 1000 caracteres.", 400);
  if (
    db
      .prepare(
        "SELECT 1 FROM privacy_rights_requests WHERE userId=? AND type=? AND state IN ('pending','processing')",
      )
      .get(user.id, type)
  )
    throw fail("Ya tienes una solicitud de este derecho pendiente.", 409);
  const id = crypto.randomUUID();
  const requestedAt = new Date().toISOString();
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
  return listPrivacyRightsRequests(user.id).find((item) => item.id === id);
}

export function cancelPrivacyRightsRequest({ user, requestId, req }) {
  const row = db
    .prepare("SELECT id,state FROM privacy_rights_requests WHERE id=? AND userId=?")
    .get(requestId, user.id);
  if (!row) throw fail("Solicitud no encontrada.", 404);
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
  for (const key of ["email", "phone", "otherPhone", "address", "province", "city", "postalCode"]) {
    if (Object.hasOwn(data, key)) allowed[key] = data[key];
  }
  const error = contactError(allowed);
  if (error) throw fail(error, 400);
  if (allowed.email !== undefined) {
    const email = String(allowed.email).trim().toLowerCase();
    if (!validEmail(email)) throw fail("El email no es válido.", 400);
    const existing = db
      .prepare("SELECT id FROM users WHERE LOWER(email)=LOWER(?) AND id<>?")
      .get(email, user.id);
    if (existing) throw fail("Ese email ya está asociado a otra cuenta.", 409);
  }
  const normalized = {
    email: allowed.email === undefined ? user.email : String(allowed.email).trim().toLowerCase(),
    phone: allowed.phone === undefined ? user.phone || "" : String(allowed.phone).trim(),
    otherPhone:
      allowed.otherPhone === undefined ? user.otherPhone || "" : String(allowed.otherPhone).trim(),
    address: allowed.address === undefined ? "" : String(allowed.address).trim().slice(0, 200),
    province: allowed.province === undefined ? "" : String(allowed.province).trim().slice(0, 100),
    city: allowed.city === undefined ? "" : String(allowed.city).trim().slice(0, 100),
    postalCode:
      allowed.postalCode === undefined ? "" : String(allowed.postalCode).trim().slice(0, 10),
  };
  db.exec("BEGIN");
  try {
    if (allowed.email !== undefined) {
      db.prepare("UPDATE users SET email=? WHERE id=?").run(normalized.email, user.id);
    }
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
      avisarCambioOwner(before, after, user).catch(() => {});
    }
    for (const row of db.prepare("SELECT * FROM tenants WHERE userId=?").all(user.id)) {
      const before = { ...row };
      db.prepare(
        `UPDATE tenants SET email=?,phone=?,address=?,province=?,city=?,postalCode=? WHERE id=?`,
      ).run(
        allowed.email !== undefined ? normalized.email : row.email,
        allowed.phone !== undefined ? normalized.phone : row.phone,
        allowed.address !== undefined ? normalized.address : row.address,
        allowed.province !== undefined ? normalized.province : row.province,
        allowed.city !== undefined ? normalized.city : row.city,
        allowed.postalCode !== undefined ? normalized.postalCode : row.postalCode,
        row.id,
      );
      const after = db.prepare("SELECT * FROM tenants WHERE id=?").get(row.id);
      avisarCambioPerfil({
        tipo: "inquilino",
        antes: before,
        despues: after,
        actor: user,
      }).catch(() => {});
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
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
