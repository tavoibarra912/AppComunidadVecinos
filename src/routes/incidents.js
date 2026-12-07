import { Router } from "express";
import crypto from "node:crypto";
import path from "node:path";
import multer from "multer";
import { db, listUsers } from "../db.js";
import { recordAudit } from "../audit.js";
import { allowed, policyData } from "../security.js";
import { detectContentType } from "../document-policy.js";
import { calculateIncidentMetrics } from "../incident-metrics.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 10 * 1024 * 1024, fields: 0 },
}).single("photo");

const CATEGORIES = new Set([
  "fontaneria",
  "electricidad",
  "limpieza",
  "ruido",
  "ascensor",
  "zonas_comunes",
  "otro",
]);
const PRIORITIES = new Set(["low", "normal", "high", "urgent"]);
const STATES = new Set([
  "new",
  "in_review",
  "assigned",
  "in_progress",
  "resolved",
  "closed",
  "rejected",
]);
const TRANSITIONS = {
  new: new Set(["in_review", "rejected"]),
  in_review: new Set(["assigned", "in_progress", "rejected"]),
  assigned: new Set(["in_review", "in_progress", "rejected"]),
  in_progress: new Set(["assigned", "resolved", "rejected"]),
  resolved: new Set(["in_progress", "closed"]),
  closed: new Set(),
  rejected: new Set(),
};
const text = (value, limit) => (typeof value === "string" ? value.trim().slice(0, limit) : "");
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
function transaction(callback) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
const now = () => new Date().toISOString();

function communityReadable(user, communityId, policy) {
  return (
    allowed(user, "community:read", communityId, policy) ||
    allowed(user, "community:manage", communityId, policy)
  );
}

function canManage(user, communityId, policy) {
  return allowed(user, "community:manage", communityId, policy);
}

function incidentById(id) {
  return db.prepare("SELECT * FROM community_incidents WHERE id=?").get(id);
}

function canReadIncident(user, incident, policy) {
  if (!incident) return false;
  if (canManage(user, incident.communityId, policy)) return true;
  return (
    incident.reporterId === user.id ||
    (!!incident.propertyId && allowed(user, "property:read", incident.propertyId, policy))
  );
}

function requireIncident(req, manage = false) {
  const policy = policyData();
  const incident = incidentById(req.params.id);
  if (!incident) throw problem("Incidencia no encontrada.", 404);
  if (
    !(manage
      ? canManage(req.user, incident.communityId, policy)
      : canReadIncident(req.user, incident, policy))
  )
    throw problem("No tienes acceso a esta incidencia.", 403);
  return { incident, policy };
}

function managerIds(communityId, policy) {
  return listUsers()
    .filter((user) => user.activo && canManage(user, communityId, policy))
    .map((user) => user.id);
}

function notify(incidentId, recipients, message) {
  const insert = db.prepare(
    "INSERT INTO community_incident_notifications (id,incidentId,userId,message,createdAt) VALUES (?,?,?,?,?)",
  );
  const createdAt = now();
  for (const userId of new Set(recipients.filter(Boolean)))
    insert.run(crypto.randomUUID(), incidentId, userId, message, createdAt);
}

function addEvent(incidentId, actorId, action, details = {}) {
  db.prepare(
    "INSERT INTO community_incident_events (id,incidentId,actorId,action,details,createdAt) VALUES (?,?,?,?,?,?)",
  ).run(crypto.randomUUID(), incidentId, actorId, action, JSON.stringify(details), now());
}

function serializeIncident(incident) {
  const comments = db
    .prepare(
      "SELECT id,authorId,body,createdAt FROM community_incident_comments WHERE incidentId=? ORDER BY createdAt,id",
    )
    .all(incident.id);
  const events = db
    .prepare(
      "SELECT id,actorId,action,details,createdAt FROM community_incident_events WHERE incidentId=? ORDER BY createdAt,id",
    )
    .all(incident.id)
    .map((event) => ({ ...event, details: JSON.parse(event.details || "{}") }));
  const attachments = db
    .prepare(
      "SELECT id,name,mime,createdAt FROM community_incident_attachments WHERE incidentId=? ORDER BY createdAt,id",
    )
    .all(incident.id);
  return { ...incident, comments, events, attachments };
}

function metricsScope(req, { forExport = false } = {}) {
  const communityId = text(req.query.communityId, 80);
  if (!communityId) throw problem("Indicá una comunidad para consultar sus métricas.");
  const policy = policyData();
  if (!policy.communities.some((community) => community.id === communityId))
    throw problem("Comunidad no encontrada.", 404);
  if (!canManage(req.user, communityId, policy))
    throw problem("No tienes permiso para consultar las métricas de esta comunidad.", 403);
  if (!allowed(req.user, "reports:read", communityId, policy))
    throw problem("No tienes permiso para consultar informes de esta comunidad.", 403);
  if (
    forExport &&
    (!allowed(req.user, "export:read", "", policy) ||
      !allowed(req.user, "reports:export", communityId, policy))
  )
    throw problem("No tienes permiso para exportar métricas de esta comunidad.", 403);
  const from = text(req.query.from, 10);
  const to = text(req.query.to, 10);
  const validDate = (value) => {
    if (!value) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!validDate(from) || !validDate(to) || (from && to && from > to))
    throw problem("El periodo indicado no es válido.");
  return { communityId, from, to };
}

function csvCell(value) {
  let content = String(value ?? "");
  if (/^[=+\-@]/.test(content)) content = `'${content}`;
  return `"${content.replace(/"/g, '""')}"`;
}

function metricsCsv(metrics) {
  const rows = [["indicador", "categoria", "valor", "muestra"]];
  rows.push(["volumen", "incidencias", metrics.totals.incidents, ""]);
  rows.push(["volumen", "abiertas", metrics.totals.open, ""]);
  rows.push(["plazo", "fuera_de_plazo", metrics.totals.overdue, ""]);
  for (const [type, values, field] of [
    ["comunidad", metrics.byCommunity, "communityId"],
    ["categoria", metrics.byCategory, "category"],
    ["estado", metrics.byState, "state"],
    ["prioridad", metrics.byPriority, "priority"],
  ])
    for (const item of values) rows.push([type, item[field], item.count, ""]);
  for (const [key, label] of [
    ["firstResponse", "primera_respuesta_horas"],
    ["assignment", "asignacion_horas"],
    ["resolution", "resolucion_horas"],
  ]) {
    const metric = metrics.timingsHours[key];
    rows.push(["tiempo_medio", label, metric.average ?? "", metric.count]);
  }
  for (const item of metrics.recurrence)
    rows.push(["reincidencia", `${item.locationId}:${item.category}`, item.count, ""]);
  for (const item of metrics.openByAssignee)
    rows.push(["carga_abierta", item.name, item.count, item.userId]);
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

router.get("/metrics", (req, res, next) => {
  try {
    res.json(calculateIncidentMetrics(metricsScope(req)));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/metrics/export", (req, res, next) => {
  try {
    const filters = metricsScope(req, { forExport: true });
    const metrics = calculateIncidentMetrics(filters);
    recordAudit({
      actor: req.user,
      action: "incident-metrics-exported",
      resourceType: "community-incident",
      resourceId: filters.communityId,
      req,
      details: { ...filters, incidentCount: metrics.totals.incidents },
    });
    res
      .set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="incidencias-${filters.communityId}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      })
      .send(metricsCsv(metrics));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/notifications", (req, res) => {
  const policy = policyData();
  const rows = db
    .prepare(
      `SELECT n.* FROM community_incident_notifications n
     JOIN community_incidents i ON i.id=n.incidentId
     WHERE n.userId=? AND n.readAt='' ORDER BY n.createdAt DESC LIMIT 100`,
    )
    .all(req.user.id);
  res.json(rows.filter((row) => canReadIncident(req.user, incidentById(row.incidentId), policy)));
});

router.patch("/notifications/:notificationId", (req, res) => {
  const result = db
    .prepare("UPDATE community_incident_notifications SET readAt=? WHERE id=? AND userId=?")
    .run(now(), req.params.notificationId, req.user.id);
  if (!result.changes) return res.status(404).json({ error: "Aviso no encontrado." });
  res.json({ ok: true });
});

router.get("/", (req, res) => {
  const policy = policyData();
  const rows = db
    .prepare("SELECT * FROM community_incidents ORDER BY createdAt DESC LIMIT 500")
    .all();
  res.json(
    rows.filter((incident) => canReadIncident(req.user, incident, policy)).map(serializeIncident),
  );
});

router.post("/", (req, res, next) => {
  try {
    const body = req.body || {};
    const communityId = text(body.communityId, 80);
    const propertyId = text(body.propertyId, 80);
    const category = text(body.category, 40);
    const title = text(body.title, 120);
    const description = text(body.description, 4000);
    const proposedPriority = PRIORITIES.has(body.priority) ? body.priority : "normal";
    const policy = policyData();
    const community = policy.communities.find((item) => item.id === communityId);
    if (!community || !communityReadable(req.user, communityId, policy))
      throw problem("No tienes acceso a la comunidad indicada.", 403);
    if (propertyId) {
      const property = policy.properties.find((item) => item.id === propertyId);
      if (
        !property ||
        property.communityId !== communityId ||
        !allowed(req.user, "property:read", propertyId, policy)
      )
        throw problem("No tienes acceso al inmueble indicado.", 403);
    }
    if (!CATEGORIES.has(category) || title.length < 3 || description.length < 5)
      throw problem("Completa una categoría, un título y una descripción válidos.");

    const id = crypto.randomUUID();
    const createdAt = now();
    transaction(() => {
      db.prepare(
        `INSERT INTO community_incidents
         (id,communityId,propertyId,reporterId,category,title,description,proposedPriority,priority,state,createdAt,updatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,'new',?,?)`,
      ).run(
        id,
        communityId,
        propertyId,
        req.user.id,
        category,
        title,
        description,
        proposedPriority,
        proposedPriority,
        createdAt,
        createdAt,
      );
      addEvent(id, req.user.id, "created", { category, priority: proposedPriority });
      notify(
        id,
        managerIds(communityId, policy).filter((userId) => userId !== req.user.id),
        `Nueva incidencia: ${title}`,
      );
      recordAudit({
        actor: req.user,
        action: "incident-created",
        resourceType: "community-incident",
        resourceId: id,
        req,
        details: { communityId, category, state: "new" },
      });
    });
    res.status(201).json(serializeIncident(incidentById(id)));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/:id", (req, res, next) => {
  try {
    const { incident } = requireIncident(req);
    res.json(serializeIncident(incident));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/assignees/:communityId", (req, res) => {
  const policy = policyData();
  if (!canManage(req.user, req.params.communityId, policy))
    return res
      .status(403)
      .json({ error: "No tienes permiso para asignar incidencias en esta comunidad." });
  res.json(
    listUsers()
      .filter((user) => user.activo && canManage(user, req.params.communityId, policy))
      .map(({ id, nombre, apellido, usuario }) => ({
        id,
        name: `${nombre || ""} ${apellido || ""}`.trim() || usuario,
      })),
  );
});

router.patch("/:id", (req, res, next) => {
  try {
    const { incident, policy } = requireIncident(req);
    const body = req.body || {};
    const manager = canManage(req.user, incident.communityId, policy);
    const reporterCanClose = incident.reporterId === req.user.id && incident.state === "resolved";
    const changes = {};
    const timestamp = now();

    if (Object.hasOwn(body, "state")) {
      if (!STATES.has(body.state) || (!manager && !(body.state === "closed" && reporterCanClose)))
        throw problem("No tienes permiso para cambiar el estado.", 403);
      if (!TRANSITIONS[incident.state].has(body.state))
        throw problem("La transición de estado no está permitida.", 409);
      if (body.state === "rejected" && text(body.reason, 500).length < 5)
        throw problem("Indica el motivo del rechazo (mínimo 5 caracteres).");
      changes.state = body.state;
      if (!incident.firstResponseAt && body.state !== "new") changes.firstResponseAt = timestamp;
      if (body.state === "resolved") changes.resolvedAt = timestamp;
      if (body.state === "closed") changes.closedAt = timestamp;
      if (body.state === "rejected") changes.rejectionReason = text(body.reason, 500);
    }

    if ("priority" in body) {
      if (!manager || !PRIORITIES.has(body.priority))
        throw problem("Prioridad no válida o sin permiso.", 403);
      changes.priority = body.priority;
    }
    if ("assignedTo" in body) {
      if (!manager) throw problem("No tienes permiso para asignar incidencias.", 403);
      const assignedTo = text(body.assignedTo, 80);
      if (assignedTo) {
        const assignee = listUsers().find((user) => user.id === assignedTo && user.activo);
        if (!assignee || !canManage(assignee, incident.communityId, policy))
          throw problem("La persona asignada no administra esta comunidad.");
      }
      changes.assignedTo = assignedTo;
      if (assignedTo && !incident.assignedAt) changes.assignedAt = timestamp;
    }
    if ("dueAt" in body) {
      if (!manager) throw problem("No tienes permiso para cambiar la fecha objetivo.", 403);
      const dueAt = text(body.dueAt, 10);
      if (
        dueAt &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(dueAt) || Number.isNaN(Date.parse(`${dueAt}T00:00:00Z`)))
      )
        throw problem("La fecha objetivo no es válida.");
      changes.dueAt = dueAt;
    }
    if (!Object.keys(changes).length) throw problem("No hay cambios válidos.");
    changes.updatedAt = timestamp;
    const columns = Object.keys(changes);
    const values = columns.map((key) => changes[key]);
    transaction(() => {
      db.prepare(
        `UPDATE community_incidents SET ${columns.map((key) => `${key}=?`).join(",")} WHERE id=?`,
      ).run(...values, incident.id);
      if (body.state && body.state !== incident.state) {
        addEvent(incident.id, req.user.id, "state-changed", {
          from: incident.state,
          to: body.state,
          reason: body.state === "rejected" ? changes.rejectionReason : "",
        });
        const message = `La incidencia «${incident.title}» cambió a ${body.state}.`;
        notify(
          incident.id,
          [incident.reporterId, incident.assignedTo].filter((id) => id !== req.user.id),
          message,
        );
      }
      if (body.priority && body.priority !== incident.priority)
        addEvent(incident.id, req.user.id, "priority-changed", {
          from: incident.priority,
          to: body.priority,
        });
      if ("assignedTo" in body && body.assignedTo !== incident.assignedTo) {
        addEvent(incident.id, req.user.id, "assigned", { userId: changes.assignedTo });
        notify(
          incident.id,
          [changes.assignedTo],
          `Te han asignado la incidencia «${incident.title}».`,
        );
      }
      if ("dueAt" in body && body.dueAt !== incident.dueAt)
        addEvent(incident.id, req.user.id, "due-date-changed", { dueAt: changes.dueAt });
      recordAudit({
        actor: req.user,
        action: "incident-updated",
        resourceType: "community-incident",
        resourceId: incident.id,
        req,
        details: { communityId: incident.communityId, fields: columns },
      });
    });
    res.json(serializeIncident(incidentById(incident.id)));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/:id/comments", (req, res, next) => {
  try {
    const { incident } = requireIncident(req);
    if (["closed", "rejected"].includes(incident.state))
      throw problem("Esta incidencia ya no admite comentarios.", 409);
    const body = text(req.body?.body, 2000);
    if (body.length < 2) throw problem("El comentario debe tener al menos 2 caracteres.");
    const id = crypto.randomUUID();
    const createdAt = now();
    transaction(() => {
      db.prepare(
        "INSERT INTO community_incident_comments (id,incidentId,authorId,body,createdAt) VALUES (?,?,?,?,?)",
      ).run(id, incident.id, req.user.id, body, createdAt);
      if (canManage(req.user, incident.communityId, policyData()) && !incident.firstResponseAt) {
        db.prepare("UPDATE community_incidents SET firstResponseAt=?,updatedAt=? WHERE id=?").run(
          createdAt,
          createdAt,
          incident.id,
        );
        addEvent(incident.id, req.user.id, "first-response", { commentId: id });
      }
      addEvent(incident.id, req.user.id, "comment-added", { commentId: id });
      const policy = policyData();
      const recipients =
        req.user.id === incident.reporterId
          ? managerIds(incident.communityId, policy).filter((userId) => userId !== req.user.id)
          : [incident.reporterId, incident.assignedTo].filter((userId) => userId !== req.user.id);
      notify(incident.id, recipients, `Nuevo comentario en «${incident.title}».`);
      recordAudit({
        actor: req.user,
        action: "incident-commented",
        resourceType: "community-incident",
        resourceId: incident.id,
        req,
        details: { communityId: incident.communityId },
      });
    });
    res.status(201).json({ id, incidentId: incident.id, authorId: req.user.id, body, createdAt });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post(
  "/:id/attachments",
  (req, res, next) => {
    try {
      requireIncident(req);
      upload(req, res, (error) => {
        if (error) return res.status(400).json({ error: "Adjunta una imagen de hasta 10 MB." });
        next();
      });
    } catch (error) {
      res
        .status(error.status || 500)
        .json({ error: error.status ? error.message : "No se pudo comprobar el acceso." });
    }
  },
  (req, res, next) => {
    try {
      const { incident } = requireIncident(req);
      const file = req.file;
      const extension = file ? path.extname(file.originalname).toLowerCase() : "";
      const mime =
        file && [".jpg", ".jpeg", ".png", ".webp"].includes(extension)
          ? detectContentType(file.buffer, extension)
          : "";
      if (!file || !mime || file.size > 10 * 1024 * 1024)
        throw problem("Adjunta una imagen JPEG, PNG o WebP de hasta 10 MB.");
      if (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM community_incident_attachments WHERE incidentId=?",
          )
          .get(incident.id).count >= 5
      )
        throw problem("Se admiten hasta 5 imágenes por incidencia.");
      const id = crypto.randomUUID();
      const name = file.originalname.replace(/[\x00-\x1f/\\]/g, "_").slice(0, 180);
      const createdAt = now();
      transaction(() => {
        db.prepare(
          "INSERT INTO community_incident_attachments (id,incidentId,name,mime,content,createdAt,createdBy) VALUES (?,?,?,?,?,?,?)",
        ).run(id, incident.id, name, mime, file.buffer, createdAt, req.user.id);
        addEvent(incident.id, req.user.id, "attachment-added", { attachmentId: id });
        recordAudit({
          actor: req.user,
          action: "incident-attachment-added",
          resourceType: "community-incident",
          resourceId: incident.id,
          req,
          details: { communityId: incident.communityId, attachmentId: id },
        });
      });
      res.status(201).json({ id, name, mime, createdAt });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  },
);

router.get("/:id/attachments/:attachmentId", (req, res, next) => {
  try {
    const { incident } = requireIncident(req);
    const file = db
      .prepare("SELECT * FROM community_incident_attachments WHERE id=? AND incidentId=?")
      .get(req.params.attachmentId, incident.id);
    if (!file) throw problem("Imagen no encontrada.", 404);
    res
      .set({
        "Content-Type": file.mime,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, "%27")}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      })
      .send(Buffer.from(file.content));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

export default router;
