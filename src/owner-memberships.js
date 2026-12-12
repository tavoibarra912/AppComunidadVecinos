// Membresías de una persona en varias comunidades. El DNI identifica a la
// persona y sigue siendo único; aquí se guardan sus vínculos, con rol, estado y
// fechas. No cambia los permisos de acceso: solo describe la pertenencia.
import { db } from "./db.js";
import { allowed, policyData } from "./security.js";

export const MEMBERSHIP_ROLES = [
  "member",
  "president",
  "vice_president",
  "secretary",
  "treasurer",
  "administrator",
];
export const MEMBERSHIP_STATUSES = ["active", "inactive", "pending"];

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value, label) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (!DATE.test(text) || Number.isNaN(Date.parse(text)))
    throw fail(`La ${label} de la membresía no es válida.`);
  return text;
}

export function listOwnerMemberships(ownerId) {
  return db
    .prepare(
      `SELECT ownerId, communityId, role, status, joinedAt, leftAt
       FROM owner_memberships WHERE ownerId = ? ORDER BY joinedAt, communityId`,
    )
    .all(ownerId);
}

/** Membresías de varios propietarios en una sola consulta. */
export function membershipsByOwner(ownerIds) {
  const map = new Map();
  if (!ownerIds.length) return map;
  const placeholders = ownerIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT ownerId, communityId, role, status, joinedAt, leftAt
       FROM owner_memberships WHERE ownerId IN (${placeholders})
       ORDER BY joinedAt, communityId`,
    )
    .all(...ownerIds);
  for (const row of rows) {
    const list = map.get(row.ownerId);
    if (list) list.push(row);
    else map.set(row.ownerId, [row]);
  }
  return map;
}

/**
 * Valida la lista completa de membresías y devuelve la función que la guarda
 * dentro de la transacción del propietario. Si el campo no viene, no se toca la
 * tabla (clientes antiguos).
 */
export function prepareOwnerMemberships(data, ownerId, user) {
  if (data.memberships === undefined) {
    const primaryId = data.isMember ? String(data.communityId || "").trim() : "";
    return () => {
      if (primaryId)
        db.prepare(
          `INSERT OR IGNORE INTO owner_memberships (ownerId, communityId, role, status, joinedAt, leftAt)
           VALUES (?, ?, 'member', 'active', '', '')`,
        ).run(ownerId, primaryId);
    };
  }
  if (!Array.isArray(data.memberships) || data.memberships.length > 200)
    throw fail("La lista de membresías no es válida.");
  const policy = policyData();
  const seen = new Set();
  const rows = data.memberships.map((entry) => {
    const communityId = String(entry?.communityId || "").trim();
    if (!communityId) throw fail("Cada membresía necesita una comunidad.");
    if (seen.has(communityId)) throw fail("Hay dos membresías para la misma comunidad.");
    seen.add(communityId);
    if (!policy.communities.some((community) => community.id === communityId))
      throw fail("La comunidad de la membresía no existe.");
    if (!allowed(user, "community:read", communityId, policy))
      throw fail("No tienes permiso para asignar esta comunidad.", 403);
    const role = String(entry.role || "member").trim();
    if (!MEMBERSHIP_ROLES.includes(role)) throw fail("El rol de la membresía no es válido.");
    const status = String(entry.status || "active").trim();
    if (!MEMBERSHIP_STATUSES.includes(status))
      throw fail("El estado de la membresía no es válido.");
    const joinedAt = validDate(entry.joinedAt, "fecha de alta");
    const leftAt = validDate(entry.leftAt, "fecha de baja");
    if (joinedAt && leftAt && leftAt < joinedAt)
      throw fail("La fecha de baja no puede ser anterior a la fecha de alta.");
    return { communityId, role, status, joinedAt, leftAt };
  });
  return () => {
    db.prepare("DELETE FROM owner_memberships WHERE ownerId = ?").run(ownerId);
    const insert = db.prepare(
      `INSERT INTO owner_memberships (ownerId, communityId, role, status, joinedAt, leftAt)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows)
      insert.run(ownerId, row.communityId, row.role, row.status, row.joinedAt, row.leftAt);
  };
}
