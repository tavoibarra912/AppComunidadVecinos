import { randomUUID } from "node:crypto";
import { Router } from "express";
import { db } from "../db.js";
import { recordAudit } from "../audit.js";
import { allowed, policyData } from "../security.js";
import { exportDataset, getExportableInventory, previewDataset } from "../export-service.js";

const router = Router();
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const problem = (message, status = 400) => Object.assign(new Error(message), { status });

function requireBuilderPermission(user) {
  if (!allowed(user, "reports:read", "", policyData()))
    throw problem("No tienes permiso para usar informes personalizables.", 403);
}

function catalogFor(user) {
  return getExportableInventory(user).filter((entry) => entry.id.startsWith("report_"));
}

function validateDefinition(user, input) {
  if (!isObject(input) || typeof input.tableId !== "string")
    throw problem("La definición del informe no es válida.");
  const dataset = catalogFor(user).find((entry) => entry.id === input.tableId);
  if (!dataset) throw problem("El conjunto de datos no está disponible para tu usuario.", 403);
  if (!Array.isArray(input.columns) || !input.columns.length)
    throw problem("Selecciona al menos una métrica o dimensión.");
  const filters = input.filters ?? {};
  if (!isObject(filters)) throw problem("Los filtros del informe no son válidos.");
  const config = {
    tableId: input.tableId,
    columns: input.columns,
    filters,
    sort: input.sort ?? null,
    groupBy: input.groupBy ?? null,
  };
  previewDataset({ user, ...config, limit: 1 });
  return config;
}

function normalizeText(value, label, max, required = false) {
  if (typeof value !== "string") throw problem(`${label} no es válido.`);
  const result = value.trim();
  if ((required && !result) || result.length > max)
    throw problem(
      `${label} ${required ? "es obligatorio" : `no puede superar ${max} caracteres`}.`,
    );
  return result;
}

function readSaved(row) {
  let config;
  try {
    config = JSON.parse(row.config);
  } catch {
    throw new Error("La definición guardada del informe está dañada.");
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    config,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

function ownedReport(user, id) {
  const row = db.prepare("SELECT * FROM custom_reports WHERE id=? AND ownerId=?").get(id, user.id);
  if (!row) throw problem("Informe no encontrado.", 404);
  return readSaved(row);
}

function audit(user, req, action, report, config = report?.config) {
  recordAudit({
    actor: user,
    req,
    action,
    resourceType: "custom-report",
    resourceId: report?.id || config?.tableId || "",
    details: {
      reportName: report?.name || "",
      tableId: config?.tableId || "",
      columnCount: config?.columns?.length || 0,
      version: report?.version || 0,
    },
  });
}

function saveReport({ user, req, id, name, description, config, existing }) {
  const reportName = normalizeText(name, "El nombre", 80, true);
  const reportDescription = normalizeText(description ?? "", "La descripción", 500);
  const validatedConfig = validateDefinition(user, config);
  const now = new Date().toISOString();
  if (existing) {
    db.prepare(
      `UPDATE custom_reports
       SET name=?,description=?,config=?,updatedAt=?,version=version+1
       WHERE id=? AND ownerId=?`,
    ).run(
      reportName,
      reportDescription,
      JSON.stringify(validatedConfig),
      now,
      existing.id,
      user.id,
    );
    const updated = ownedReport(user, existing.id);
    audit(user, req, "custom-report-updated", updated);
    return updated;
  }
  const reportId = id || randomUUID();
  db.prepare(
    `INSERT INTO custom_reports(id,ownerId,name,description,config,createdAt,updatedAt)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(
    reportId,
    user.id,
    reportName,
    reportDescription,
    JSON.stringify(validatedConfig),
    now,
    now,
  );
  const created = ownedReport(user, reportId);
  audit(user, req, "custom-report-created", created);
  return created;
}

function preview(user, req, report) {
  const config = validateDefinition(user, report.config);
  const result = previewDataset({ user, ...config, limit: 500 });
  audit(user, req, "custom-report-executed", report, config);
  return result;
}

router.get("/catalog", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    res.json(
      catalogFor(req.user).map((entry) => ({
        id: entry.id,
        title: entry.title,
        formulas: entry.formulas,
        units: entry.units,
        source: entry.source,
        scope: entry.scope,
        filters: entry.filters,
        columns: entry.columns,
      })),
    );
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const rows = db
      .prepare("SELECT * FROM custom_reports WHERE ownerId=? ORDER BY updatedAt DESC,id")
      .all(req.user.id)
      .map(readSaved);
    res.json({ items: rows });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/preview", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const config = validateDefinition(req.user, req.body?.config);
    const result = previewDataset({ user: req.user, ...config, limit: 500 });
    audit(req.user, req, "custom-report-previewed", null, config);
    res.json(result);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const report = saveReport({
      user: req.user,
      req,
      name: req.body?.name,
      description: req.body?.description,
      config: req.body?.config,
    });
    res.status(201).json(report);
  } catch (error) {
    if (String(error.code || "").includes("CONSTRAINT"))
      return res.status(409).json({ error: "Ya existe un informe con ese nombre." });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.get("/:id", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    res.json(ownedReport(req.user, req.params.id));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.put("/:id", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const existing = ownedReport(req.user, req.params.id);
    const report = saveReport({
      user: req.user,
      req,
      name: req.body?.name,
      description: req.body?.description,
      config: req.body?.config,
      existing,
    });
    res.json(report);
  } catch (error) {
    if (String(error.code || "").includes("CONSTRAINT"))
      return res.status(409).json({ error: "Ya existe un informe con ese nombre." });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/:id/duplicate", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const original = ownedReport(req.user, req.params.id);
    const report = saveReport({
      user: req.user,
      req,
      name: req.body?.name || `${original.name} (copia)`,
      description: req.body?.description ?? original.description,
      config: original.config,
    });
    res.status(201).json(report);
  } catch (error) {
    if (String(error.code || "").includes("CONSTRAINT"))
      return res.status(409).json({ error: "Ya existe un informe con ese nombre." });
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.delete("/:id", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const report = ownedReport(req.user, req.params.id);
    db.prepare("DELETE FROM custom_reports WHERE id=? AND ownerId=?").run(report.id, req.user.id);
    audit(req.user, req, "custom-report-deleted", report);
    res.json({ ok: true });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/:id/preview", (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    res.json(preview(req.user, req, ownedReport(req.user, req.params.id)));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/export", async (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const config = validateDefinition(req.user, req.body?.config);
    const result = await exportDataset({
      user: req.user,
      req,
      ...config,
      format: req.body?.format || "csv",
      itemIds: req.body?.itemIds ?? null,
    });
    audit(req.user, req, "custom-report-exported", null, config);
    res.set({
      "Content-Type": result.contentType,
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(result.buffer);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

router.post("/:id/export", async (req, res, next) => {
  try {
    requireBuilderPermission(req.user);
    const report = ownedReport(req.user, req.params.id);
    const config = validateDefinition(req.user, report.config);
    const result = await exportDataset({
      user: req.user,
      req,
      ...config,
      format: req.body?.format || "csv",
      itemIds: req.body?.itemIds ?? null,
    });
    audit(req.user, req, "custom-report-exported", report, config);
    res.set({
      "Content-Type": result.contentType,
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(result.buffer);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

export default router;
