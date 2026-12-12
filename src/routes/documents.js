import { Router } from "express";
import multer from "multer";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { db, documentFromRow, documentFolderFromRow, UPLOADS_DIR, listDocuments } from "../db.js";
import { allowed } from "../security.js";
import { allowedDocumentLabels, detectContentType, documentLimits } from "../document-policy.js";
import {
  DOCUMENT_ENTITY_TABLES,
  createFolder,
  deleteFolderCascade,
  entityExists,
  findNameConflict,
  folderDescendantIds,
  getFolderRow,
  listFolders,
  moveDocumentToFolder,
  normalizeCategory,
  normalizeEntityType,
  normalizeNameKey,
  renameDocument,
  updateFolder,
  uploaderFromUser,
} from "../document-library.js";

const router = Router();
const tables = DOCUMENT_ENTITY_TABLES;
const storage = multer.diskStorage({
  destination: UPLOADS_DIR,
  filename: (_req, file, cb) =>
    cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
});
const maxBytes = () => documentLimits().maxBytes;
const maxFiles = () => documentLimits().maxFiles;
const allowedExtensions = () => documentLimits().allowed;
const allowedLabels = () => allowedDocumentLabels();
const upload = (req, res, done) =>
  multer({
    storage,
    limits: {
      fileSize: maxBytes(),
      files: maxFiles(),
      fields: 6,
      fieldSize: 2048,
    },
    fileFilter: (_req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const ok = allowedExtensions().has(extension);
      cb(
        ok
          ? null
          : new Error(
              `Formato no permitido. Usa ${allowedLabels() || "PDF, JPG, JPEG, PNG, WebP, DOC o DOCX"}.`,
            ),
        ok,
      );
    },
  }).array("files", maxFiles())(req, res, done);
const uploadSingle = (req, res, done) =>
  multer({
    storage,
    limits: { fileSize: maxBytes(), files: 1, fields: 4, fieldSize: 2048 },
    fileFilter: (_req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      const ok = allowedExtensions().has(extension);
      cb(
        ok
          ? null
          : new Error(
              `Formato no permitido. Usá ${allowedLabels() || "PDF, JPG, JPEG, PNG, WebP, DOC o DOCX"}.`,
            ),
        ok,
      );
    },
  }).single("file")(req, res, done);
function removeFiles(files) {
  for (const file of files || [])
    try {
      fs.unlinkSync(file.path);
    } catch {}
}
function removeStoredFiles(storedNames) {
  for (const storedName of storedNames || []) {
    try {
      fs.unlinkSync(documentPath({ storedName }));
    } catch {}
  }
}
function contentType(file) {
  const fd = fs.openSync(file.path, "r");
  const head = Buffer.alloc(65536);
  let length = 0;
  try {
    length = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return (
    detectContentType(head.subarray(0, length), path.extname(file.originalname).toLowerCase()) ||
    null
  );
}
export function documentPath(row) {
  if (!row.storedName || path.basename(row.storedName) !== row.storedName)
    throw new Error("Ruta de documento no válida.");
  return path.join(UPLOADS_DIR, row.storedName);
}
export function removeEntityFiles(entityType, entityId) {
  for (const row of db
    .prepare("SELECT * FROM documents WHERE entityType=? AND entityId=?")
    .all(entityType, entityId)) {
    try {
      fs.unlinkSync(documentPath(row));
    } catch {}
  }
  db.prepare("DELETE FROM documents WHERE entityType=? AND entityId=?").run(entityType, entityId);
  db.prepare("DELETE FROM document_folders WHERE entityType=? AND entityId=?").run(
    entityType,
    entityId,
  );
}
function canRead(user, entityType, entityId) {
  return (
    !!tables[entityType] &&
    allowed(user, `${entityType}:read`, entityId) &&
    allowed(user, "document:read", entityId)
  );
}
const TAX_PERMISSIONS = [
  "property:tax:ibi",
  "property:tax:plusvalia",
  "property:tax:basura",
  "property:tax:otros",
];
const TAX_FOLDER_PERMISSIONS = new Map(
  [
    ["IBI", "property:tax:ibi"],
    ["Plusvalía", "property:tax:plusvalia"],
    ["Tasa de basura", "property:tax:basura"],
    ["Otros impuestos", "property:tax:otros"],
  ].map(([name, permission]) => [
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase(),
    permission,
  ]),
);
function taxPermissionForFolderName(name) {
  const key = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  return TAX_FOLDER_PERMISSIONS.get(key) || "";
}
/** Permiso de impuesto concedido para el destino; vacío si no corresponde o no lo tiene. */
function taxWritePermission(
  user,
  entityType,
  entityId,
  { folderId, folderName, category, allowYearAny = false } = {},
) {
  if (entityType !== "property" || category !== "tax") return "";
  const folder = folderId ? getFolderRow(entityType, entityId, folderId) : null;
  if (folderId && (!folder || (folder.category || "document") !== "tax")) return "";
  const name = String(folderName ?? folder?.name ?? "").trim();
  const permission = taxPermissionForFolderName(name);
  if (permission) return allowed(user, permission, entityId) ? permission : "";
  // Solo al crear la carpeta del ejercicio cualquier permiso de impuesto sirve
  // para la estructura compartida. Para subir o borrar en la raíz hace falta
  // gestionar el inmueble; un nombre desconocido nunca salta el tipo concreto.
  if (allowYearAny && (!name || /^\d{4}$/.test(name)))
    return TAX_PERMISSIONS.find((item) => allowed(user, item, entityId)) || "";
  return "";
}
function canWrite(user, entityType, entityId, options = {}) {
  if (!tables[entityType]) return false;
  if (allowed(user, `${entityType}:manage`, entityId)) return true;
  // Un permiso de impuesto alcanza por sí solo para cargar/eliminar ese recibo.
  if (taxWritePermission(user, entityType, entityId, options)) return true;
  // El propietario puede adjuntar archivos a su propio expediente.
  return entityType === "owner" && allowed(user, "owner:documents:submit", entityId);
}
function permissionFor(action) {
  return action === "delete" ? "document:delete" : "document:upload";
}
function deny(res, message = "No tienes permiso para esta operación.") {
  return res.status(403).json({ error: message });
}
function sendServiceError(res, error) {
  if (error?.status) return res.status(error.status).json({ error: error.message });
  throw error;
}
function targetFromBody(body) {
  const entityType = normalizeEntityType(body?.entityType);
  const entityId = String(body?.entityId || "");
  const category = normalizeCategory(body?.category);
  const folderId = String(body?.folderId || "");
  return { entityType, entityId, category, folderId };
}
function validateTarget(res, { entityType, entityId, category, folderId }) {
  if (!entityType || !entityId)
    return res.status(400).json({ error: "La entidad indicada no es válida." });
  if (!category) return res.status(400).json({ error: "La categoría documental no es válida." });
  if (category === "statutes" && entityType !== "community")
    return res
      .status(400)
      .json({ error: "Los estatutos solo están disponibles para comunidades." });
  if (category === "tax" && entityType !== "property")
    return res
      .status(400)
      .json({ error: "Los impuestos solo están disponibles para inmuebles." });
  if (!entityExists(entityType, entityId))
    return res.status(400).json({ error: "La entidad indicada no existe." });
  if (folderId) {
    const folder = getFolderRow(entityType, entityId, folderId);
    if (!folder || (folder.category || "document") !== category)
      return res.status(400).json({ error: "La carpeta de destino no existe." });
  }
  return null;
}
function validateFiles(res, files) {
  if (
    !files.length ||
    files.some((f) => f.size > maxBytes()) ||
    files.reduce((n, f) => n + f.size, 0) > 50 * 1024 * 1024
  ) {
    removeFiles(files);
    res.status(400).json({
      error: `Adjuntá archivos de hasta ${maxBytes() / 1024 / 1024} MB y un máximo total de 50 MB.`,
    });
    return false;
  }
  return true;
}
function uploadRecord({ entityType, entityId, category, folderId, file, fileType, user }) {
  const uploader = uploaderFromUser(user);
  const row = {
    id: crypto.randomUUID(),
    entityType,
    entityId,
    folderId,
    category,
    fileName: file.originalname,
    fileType,
    fileSize: file.size,
    uploadedAt: new Date().toISOString(),
    uploadedBy: uploader.id,
    uploadedByName: uploader.name,
    storedName: file.filename,
  };
  db.prepare(
    "INSERT INTO documents (id,entityType,entityId,folderId,category,fileName,fileType,fileSize,uploadedAt,uploadedBy,uploadedByName,storedName) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    row.id,
    row.entityType,
    row.entityId,
    row.folderId,
    row.category,
    row.fileName,
    row.fileType,
    row.fileSize,
    row.uploadedAt,
    row.uploadedBy,
    row.uploadedByName,
    row.storedName,
  );
  return documentFromRow(row);
}

router.get("/", (req, res) => {
  const target = targetFromBody(req.query);
  const error = validateTarget(res, { ...target, folderId: "" });
  if (error) return error;
  if (!canRead(req.user, target.entityType, target.entityId))
    return deny(res, "No tienes acceso a la documentación de este registro.");
  res.json({
    documents: listDocuments(target.entityType, target.entityId, target.category),
    folders: listFolders(target.entityType, target.entityId, target.category),
  });
});

router.post("/", (req, res, next) =>
  upload(req, res, (error) => {
    const files = req.files || [];
    if (error) {
      removeFiles(files);
      return res.status(400).json({
        error:
          error instanceof multer.MulterError
            ? "La subida supera los límites permitidos."
            : error.message,
      });
    }
    try {
      const target = targetFromBody(req.body);
      const validation = validateTarget(res, target);
      if (validation) {
        removeFiles(files);
        return validation;
      }
      const taxPermission = taxWritePermission(req.user, target.entityType, target.entityId, {
        folderId: target.folderId,
        category: target.category,
      });
      if (!canWrite(req.user, target.entityType, target.entityId, { ...target })) {
        removeFiles(files);
        return deny(res, "No tienes permiso para adjuntar documentos a este registro.");
      }
      if (!taxPermission && !allowed(req.user, permissionFor("upload"), target.entityId)) {
        removeFiles(files);
        return deny(res, "No tienes permiso para subir documentos.");
      }
      if (!validateFiles(res, files)) return;
      const types = files.map(contentType);
      if (types.some((type) => !type)) {
        removeFiles(files);
        return res.status(400).json({
          error:
            "El contenido de un archivo no coincide con un PDF, una imagen o un documento de Word admitido.",
        });
      }
      const nameKeys = new Set();
      for (const file of files) {
        const nameKey = normalizeNameKey(file.originalname);
        if (nameKeys.has(nameKey)) {
          removeFiles(files);
          return res.status(409).json({
            error: "Hay dos archivos con el mismo nombre en la subida.",
          });
        }
        nameKeys.add(nameKey);
        const conflict = findNameConflict({
          entityType: target.entityType,
          entityId: target.entityId,
          folderId: target.folderId,
          nameKey,
          category: target.category,
        });
        if (conflict) {
          removeFiles(files);
          return res.status(409).json({ error: conflict });
        }
      }
      const records = [];
      db.exec("BEGIN");
      try {
        files.forEach((file, i) => {
          records.push(
            uploadRecord({
              ...target,
              file,
              fileType: types[i],
              user: req.user,
            }),
          );
        });
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      res.status(201).json(records);
    } catch (e) {
      removeFiles(files);
      next(e);
    }
  }),
);

router.post("/folders", (req, res, next) => {
  try {
    const target = targetFromBody(req.body);
    const validation = validateTarget(res, { ...target, folderId: "" });
    if (validation) return validation;
    const taxPermission = taxWritePermission(req.user, target.entityType, target.entityId, {
      category: target.category,
      folderName: req.body?.name,
      allowYearAny: true,
    });
    if (
      !canWrite(req.user, target.entityType, target.entityId, {
        category: target.category,
        folderName: req.body?.name,
        allowYearAny: true,
      })
    )
      return deny(res, "No tienes permiso para crear carpetas en este registro.");
    if (!taxPermission && !allowed(req.user, permissionFor("upload"), target.entityId))
      return deny(res, "No tienes permiso para gestionar documentos.");
    const parentId = String(req.body?.parentId || "");
    if (parentId) {
      const parent = getFolderRow(target.entityType, target.entityId, parentId);
      if (!parent || (parent.category || "document") !== target.category)
        return res.status(400).json({ error: "La carpeta de destino no existe." });
    }
    const folder = createFolder({
      entityType: target.entityType,
      entityId: target.entityId,
      parentId,
      name: req.body?.name,
      icon: req.body?.icon,
      color: req.body?.color,
      category: target.category,
      user: req.user,
    });
    res.status(201).json(folder);
  } catch (error) {
    sendServiceError(res, error);
  }
});

router.patch("/folders/:id", (req, res, next) => {
  try {
    const row = db.prepare("SELECT * FROM document_folders WHERE id=?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Carpeta no encontrada." });
    const taxPermission = taxWritePermission(req.user, row.entityType, row.entityId, {
      folderId: row.id,
      category: row.category,
      folderName: req.body?.name,
    });
    if (
      !canWrite(req.user, row.entityType, row.entityId, {
        folderId: row.id,
        category: row.category,
        folderName: req.body?.name,
      })
    )
      return deny(res, "No tienes permiso para editar carpetas en este registro.");
    if (!taxPermission && !allowed(req.user, permissionFor("upload"), row.entityId))
      return deny(res, "No tienes permiso para gestionar documentos.");
    if (
      req.body?.name === undefined &&
      req.body?.parentId === undefined &&
      req.body?.icon === undefined &&
      req.body?.color === undefined
    )
      return res
        .status(400)
        .json({ error: "Indica el nuevo nombre, icono, color o carpeta de destino." });
    const folder = updateFolder({
      entityType: row.entityType,
      entityId: row.entityId,
      folderId: row.id,
      name: req.body?.name,
      parentId: req.body?.parentId === undefined ? undefined : String(req.body.parentId || ""),
      icon: req.body?.icon,
      color: req.body?.color,
      category: row.category || "document",
      user: req.user,
    });
    res.json(folder);
  } catch (error) {
    sendServiceError(res, error);
  }
});

router.delete("/folders/:id", (req, res, next) => {
  try {
    const row = db.prepare("SELECT * FROM document_folders WHERE id=?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Carpeta no encontrada." });
    const taxPermission = taxWritePermission(req.user, row.entityType, row.entityId, {
      folderId: row.id,
      category: row.category,
    });
    if (
      !canWrite(req.user, row.entityType, row.entityId, {
        folderId: row.id,
        category: row.category,
      })
    )
      return deny(res, "No tienes permiso para eliminar carpetas en este registro.");
    if (!taxPermission && !allowed(req.user, permissionFor("delete"), row.entityId))
      return deny(res, "No tienes permiso para eliminar documentos.");
    const folderIds = [row.id, ...folderDescendantIds(row.entityType, row.entityId, row.id)];
    const placeholders = folderIds.map(() => "?").join(",");
    const documentCount = db
      .prepare(
        `SELECT COUNT(*) AS total FROM documents WHERE entityType=? AND entityId=? AND folderId IN (${placeholders})`,
      )
      .get(row.entityType, row.entityId, ...folderIds).total;
    const confirmed = req.query.confirm === "1" || req.body?.confirm === true;
    const hasNestedFolders = folderIds.length > 1;
    if (!confirmed && (documentCount > 0 || hasNestedFolders))
      return res.status(409).json({
        error:
          hasNestedFolders && documentCount === 0
            ? "La carpeta contiene subcarpetas. Confirma el borrado en cascada."
            : "La carpeta contiene elementos. Confirma el borrado en cascada.",
        requiresConfirmation: true,
        counts: { folders: folderIds.length, documents: documentCount },
      });
    const result = deleteFolderCascade({
      entityType: row.entityType,
      entityId: row.entityId,
      folderId: row.id,
    });
    removeStoredFiles(result.storedNames);
    res.json({
      ok: true,
      deletedFolders: result.deletedFolders,
      deletedDocuments: result.deletedDocuments,
    });
  } catch (error) {
    sendServiceError(res, error);
  }
});

router.patch("/:id", (req, res, next) => {
  try {
    const row = db.prepare("SELECT * FROM documents WHERE id=?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Documento no encontrado." });
    const taxPermission = taxWritePermission(req.user, row.entityType, row.entityId, {
      folderId: row.folderId,
      category: row.category,
    });
    if (
      !canWrite(req.user, row.entityType, row.entityId, {
        folderId: row.folderId,
        category: row.category,
      })
    )
      return deny(res, "No tienes permiso para editar documentos de este registro.");
    if (!taxPermission && !allowed(req.user, permissionFor("upload"), row.entityId))
      return deny(res, "No tienes permiso para gestionar documentos.");
    if (row.category === "tax" && req.body?.folderId !== undefined) {
      const destination = taxWritePermission(req.user, row.entityType, row.entityId, {
        folderId: String(req.body.folderId || ""),
        category: row.category,
      });
      if (!destination)
        return deny(res, "No tienes permiso para mover el documento a esa carpeta de impuestos.");
    }
    if (req.body?.name === undefined && req.body?.folderId === undefined)
      return res.status(400).json({ error: "Indica el nuevo nombre o la carpeta de destino." });
    let document = documentFromRow(row);
    if (req.body?.name !== undefined)
      document = renameDocument({
        entityType: row.entityType,
        entityId: row.entityId,
        documentId: row.id,
        name: req.body.name,
      });
    if (req.body?.folderId !== undefined)
      document = moveDocumentToFolder({
        entityType: row.entityType,
        entityId: row.entityId,
        documentId: row.id,
        folderId: String(req.body.folderId || ""),
      });
    res.json(document);
  } catch (error) {
    sendServiceError(res, error);
  }
});

router.post("/:id/replace", (req, res, next) =>
  uploadSingle(req, res, (error) => {
    const file = req.file ? [req.file] : [];
    if (error) {
      removeFiles(file);
      return res.status(400).json({
        error:
          error instanceof multer.MulterError
            ? "La subida supera los límites permitidos."
            : error.message,
      });
    }
    try {
      const row = db.prepare("SELECT * FROM documents WHERE id=?").get(req.params.id);
      if (!row) {
        removeFiles(file);
        return res.status(404).json({ error: "Documento no encontrado." });
      }
      const taxPermission = taxWritePermission(req.user, row.entityType, row.entityId, {
        folderId: row.folderId,
        category: row.category,
      });
      if (
        !canWrite(req.user, row.entityType, row.entityId, {
          folderId: row.folderId,
          category: row.category,
        })
      ) {
        removeFiles(file);
        return deny(res, "No tienes permiso para reemplazar documentos de este registro.");
      }
      if (!taxPermission && !allowed(req.user, permissionFor("upload"), row.entityId)) {
        removeFiles(file);
        return deny(res, "No tienes permiso para reemplazar documentos.");
      }
      if (!file.length || !validateFiles(res, file)) return;
      const fileType = contentType(file[0]);
      if (!fileType) {
        removeFiles(file);
        return res.status(400).json({
          error:
            "El contenido del archivo no coincide con un PDF, una imagen o un documento de Word admitido.",
        });
      }
      const conflict = findNameConflict({
        entityType: row.entityType,
        entityId: row.entityId,
        folderId: row.folderId || "",
        nameKey: normalizeNameKey(file[0].originalname),
        category: row.category || "document",
        excludeDocumentId: row.id,
      });
      if (conflict) {
        removeFiles(file);
        return res.status(409).json({ error: conflict });
      }
      const uploader = uploaderFromUser(req.user);
      db.prepare(
        "UPDATE documents SET fileName=?, fileType=?, fileSize=?, uploadedAt=?, uploadedBy=?, uploadedByName=?, storedName=? WHERE id=?",
      ).run(
        file[0].originalname,
        fileType,
        file[0].size,
        new Date().toISOString(),
        uploader.id,
        uploader.name,
        file[0].filename,
        row.id,
      );
      if (row.storedName && row.storedName !== file[0].filename)
        removeStoredFiles([row.storedName]);
      res.json(documentFromRow(db.prepare("SELECT * FROM documents WHERE id=?").get(row.id)));
    } catch (e) {
      removeFiles(file);
      next(e);
    }
  }),
);

router.delete("/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM documents WHERE id=?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Documento no encontrado." });
  const taxPermission = taxWritePermission(req.user, row.entityType, row.entityId, {
    folderId: row.folderId,
    category: row.category,
  });
  if (
    !canWrite(req.user, row.entityType, row.entityId, {
      folderId: row.folderId,
      category: row.category,
    })
  )
    return deny(res, "No tienes permiso para eliminar documentos de este registro.");
  if (!taxPermission && !allowed(req.user, permissionFor("delete"), row.entityId))
    return deny(res, "No tienes permiso para eliminar documentos.");
  db.prepare("DELETE FROM documents WHERE id=?").run(row.id);
  removeStoredFiles([row.storedName]);
  res.json({ ok: true });
});

router.get("/:id/download", (req, res) => {
  const row = db.prepare("SELECT * FROM documents WHERE id=?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Documento no encontrado." });
  if (!canRead(req.user, row.entityType, row.entityId))
    return deny(res, "No tienes acceso a este documento.");
  if (!fs.existsSync(documentPath(row)))
    return res.status(404).json({ error: "El archivo no está disponible." });
  res.download(documentPath(row), row.fileName);
});

router.get("/:id/preview", (req, res) => {
  const row = db.prepare("SELECT * FROM documents WHERE id=?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Documento no encontrado." });
  if (!canRead(req.user, row.entityType, row.entityId))
    return deny(res, "No tienes acceso a este documento.");
  if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(row.fileType))
    return res
      .status(415)
      .json({ error: "Este formato no admite vista previa. Descargalo para abrirlo." });
  if (!fs.existsSync(documentPath(row)))
    return res.status(404).json({ error: "El archivo no está disponible." });
  res.setHeader("Content-Type", row.fileType);
  res.setHeader(
    "Content-Disposition",
    `inline; filename*=UTF-8''${encodeURIComponent(row.fileName)}`,
  );
  // La vista previa se muestra dentro de un iframe del mismo origen: la CSP
  // global (frame-ancestors 'none') impediría el encuadre. Se relaja solo para
  // esta respuesta y solo para el propio origen.
  res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
  res.sendFile(documentPath(row));
});

export default router;
