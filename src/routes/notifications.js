import { Router } from "express";
import crypto from "node:crypto";
import { db, adminEmailFromRow, ownerFromRow, ownerNotificationFromRow } from "../db.js";
import { allowed, policyData } from "../security.js";

const router = Router();

const safeText = (value, limit) => (typeof value === "string" ? value.trim().slice(0, limit) : "");
const safeMultiline = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "");
const displayDate = () => new Date().toLocaleString("es-ES", { timeZone: "Europe/Madrid" });

/**
 * El expediente manda: nombre, documento, comunidad e inmueble se leen de la
 * base y nunca de los campos de presentación que envía el navegador. Así una
 * notificación no puede atribuirse a otra persona ni a otra vivienda.
 */
function ownerContext(ownerId) {
  const row = db.prepare("SELECT * FROM owners WHERE id=?").get(ownerId);
  if (!row) return null;
  const owner = ownerFromRow(row);
  const community =
    db.prepare("SELECT name FROM communities WHERE id=?").get(owner.communityId)?.name ||
    owner.communityName ||
    "";
  let plot = owner.plot || "";
  for (const propertyId of owner.propertyIds || []) {
    if (plot) break;
    plot = db.prepare("SELECT plot FROM properties WHERE id=?").get(propertyId)?.plot || "";
  }
  return {
    name: `${owner.name || ""} ${owner.surname || ""}`.trim(),
    dni: owner.dni || "",
    community,
    plot,
  };
}

function safeDocs(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 50)
    .map((doc) => ({
      key: safeText(doc?.key, 40),
      title: safeText(doc?.title, 120),
      fileName: safeText(doc?.fileName, 200),
      validation: safeText(doc?.validation, 200),
      legibility: safeText(doc?.legibility, 200),
    }))
    .filter((doc) => doc.title || doc.fileName);
}

// ---- Buzón de correo del Administrador ----

router.get("/admin-emails", (req, res) => {
  res.json(
    db.prepare("SELECT * FROM admin_emails ORDER BY timestamp DESC").all().map(adminEmailFromRow),
  );
});

router.post("/admin-emails", (req, res) => {
  const data = req.body || {};
  const owner = ownerContext(data.ownerId);
  if (!owner) return res.status(400).json({ error: "El propietario indicado no existe." });
  const docs = safeDocs(data.docs);
  // El servidor fija id, timestamp, fecha, identidad del expediente, asunto,
  // detalle y estado de lectura: el cliente no puede crear un aviso ya leído,
  // atribuirlo a otra persona ni redactar un «cambio de datos» falso.
  const id = crypto.randomUUID();
  const subject = docs.length
    ? `Documentación pendiente: ${owner.name}`
    : "Aviso administrativo";
  const detalle = docs.length
    ? `Documentación enviada: ${docs.map((doc) => doc.title || doc.fileName).join(", ")}.`
    : "";
  db.prepare(
    `INSERT INTO admin_emails (id, ownerId, ownerName, ownerDni, ownerCommunity, ownerPlot, subject, date, timestamp, read, docs, detalle)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    data.ownerId,
    owner.name,
    owner.dni,
    owner.community,
    owner.plot,
    subject,
    displayDate(),
    Date.now(),
    0,
    JSON.stringify(docs),
    detalle,
  );
  const row = db.prepare("SELECT * FROM admin_emails WHERE id = ?").get(id);
  res.status(201).json(adminEmailFromRow(row));
});

router.patch("/admin-emails", (req, res) => {
  // Marca como leídas las notificaciones visibles para el usuario, sin tocar
  // las de expedientes sobre los que no tiene permiso.
  const read = req.body?.read !== false;
  const data = policyData();
  const rows = db.prepare("SELECT * FROM admin_emails WHERE read = ?").all(read ? 0 : 1);
  const update = db.prepare("UPDATE admin_emails SET read = ? WHERE id = ?");
  let updated = 0;
  for (const row of rows) {
    if (!allowed(req.user, "owner:read", row.ownerId, data)) continue;
    update.run(read ? 1 : 0, row.id);
    updated += 1;
  }
  res.json({ ok: true, updated });
});

router.patch("/admin-emails/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM admin_emails WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Notificación no encontrada." });
  db.prepare("UPDATE admin_emails SET read = ? WHERE id = ?").run(req.body?.read ? 1 : 0, row.id);
  res.json(adminEmailFromRow(db.prepare("SELECT * FROM admin_emails WHERE id = ?").get(row.id)));
});

router.delete("/admin-emails/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM admin_emails WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Notificación no encontrada." });
  db.prepare("DELETE FROM admin_emails WHERE id = ?").run(row.id);
  res.json({ ok: true });
});

// ---- Buzón de avisos del propietario ----

router.get("/owner-notifications", (req, res) => {
  res.json(
    db
      .prepare("SELECT * FROM owner_notifications ORDER BY timestamp DESC")
      .all()
      .map(ownerNotificationFromRow),
  );
});

router.post("/owner-notifications", (req, res) => {
  const data = req.body || {};
  // El servidor fija id, timestamp y estado de lectura (ver POST /admin-emails).
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO owner_notifications (id, ownerId, title, type, message, date, timestamp, read)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    data.ownerId || "",
    safeText(data.title, 200) || "Aviso de administración",
    ["info", "success", "warning", "error"].includes(data.type) ? data.type : "info",
    safeMultiline(data.message, 4000),
    displayDate(),
    Date.now(),
    0,
  );
  const row = db.prepare("SELECT * FROM owner_notifications WHERE id = ?").get(id);
  res.status(201).json(ownerNotificationFromRow(row));
});

router.patch("/owner-notifications/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM owner_notifications WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Notificación no encontrada." });
  db.prepare("UPDATE owner_notifications SET read = ? WHERE id = ?").run(
    req.body?.read ? 1 : 0,
    row.id,
  );
  res.json(
    ownerNotificationFromRow(
      db.prepare("SELECT * FROM owner_notifications WHERE id = ?").get(row.id),
    ),
  );
});

router.patch("/owner-notifications", (req, res) => {
  const { ownerId, read } = req.body || {};
  // Defensa en profundidad: nunca marcar notificaciones sin acotar al propietario.
  if (!ownerId)
    return res.status(400).json({ error: "Indicá el propietario de las notificaciones." });
  db.prepare("UPDATE owner_notifications SET read = ? WHERE ownerId = ?").run(
    read === false ? 0 : 1,
    ownerId,
  );
  res.json({ ok: true });
});

router.delete("/owner-notifications/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM owner_notifications WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Notificación no encontrada." });
  db.prepare("DELETE FROM owner_notifications WHERE id = ?").run(row.id);
  res.json({ ok: true });
});

export default router;
