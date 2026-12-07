import { Router } from "express";
import { exportDataset, getExportableInventory, previewDataset } from "../export-service.js";
import { buildExportPackage } from "../export-package.js";

const router = Router();

/**
 * Devuelve el inventario de tablas e informes disponibles para exportar según los permisos del usuario activo.
 */
router.get("/inventory", (req, res, next) => {
  try {
    const list = getExportableInventory(req.user);
    res.json(list);
  } catch (error) {
    next(error);
  }
});

/**
 * Genera el paquete completo de una comunidad o de la plataforma. El ZIP se
 * construye en memoria y respeta los permisos de cada bloque.
 */
router.post("/package", async (req, res, next) => {
  try {
    const result = await buildExportPackage({
      user: req.user,
      scope: req.body?.scope,
      communityId: req.body?.communityId,
      req,
    });
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(result.buffer);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

/**
 * Previsualización JSON de un dataset sin generar archivo (para la UI de Informes).
 * GET /api/export/:tableId/preview?communityId=...&query=...&limit=200
 */
router.get("/:tableId/preview", (req, res, next) => {
  try {
    const { tableId } = req.params;
    const { limit, sortKey, sortDir } = req.query;
    const filters = Object.fromEntries(
      [
        "communityId",
        "query",
        "view",
        "entityType",
        "entityId",
        "category",
        "folderId",
        "period",
        "status",
        "action",
        "ownerId",
        "propertyId",
        "assessmentId",
        "serviceBillId",
        "kind",
        "creditOnly",
      ]
        .filter((key) => typeof req.query[key] === "string")
        .map((key) => [key, req.query[key]]),
    );
    const sort = sortKey ? { key: sortKey, dir: sortDir || "asc" } : null;
    const parsedLimit = limit === undefined ? 200 : Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 500) {
      return res.status(400).json({ error: "El límite de la vista no es válido." });
    }
    const result = previewDataset({
      user: req.user,
      tableId,
      filters,
      sort,
      limit: parsedLimit,
    });
    res.json(result);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ error: error.message });
    }
    next(error);
  }
});

/**
 * Genera y descarga el archivo exportado (CSV, XLSX o PDF) con control de permisos, filtros y límites.
 */
router.post("/:tableId", async (req, res, next) => {
  try {
    const { tableId } = req.params;
    const {
      format = "csv",
      filters = {},
      sort = null,
      columns = null,
      itemIds = null,
      groupBy = null,
    } = req.body || {};

    const result = await exportDataset({
      user: req.user,
      tableId,
      format,
      filters,
      sort,
      columns,
      itemIds,
      groupBy,
      req,
    });

    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(result.buffer);
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ error: error.message });
    }
    next(error);
  }
});

export default router;
