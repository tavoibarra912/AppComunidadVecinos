import { prepareOwnerPropertyShares } from "../owner-property-shares.js";
import { allowed, policyData } from "../security.js";
import { versionedUpdate } from "../entity-version.js";
import { Router } from "express";
import crypto from "node:crypto";
import {
  db,
  listDocumentFolders,
  listDocuments,
  listRoles,
  ownerFromRow,
} from "../db.js";
import { uniqueValue } from "../identity.js";
import { missingRequiredDocuments } from "../document-requirements.js";
import {
  applyOwnerPropertyLink,
  syncOwnerProperties,
  rebuildOwnersPropertyIds,
} from "../domain.js";
import {
  contactError,
  bankAccountError,
  identityDocumentError,
  normalizeIdentityDocument,
} from "../validation.js";
import { entityRequiredError, trimEntityFields } from "../entity-validation.js";
import { avisarCambioOwner } from "../avisos-cambios.js";
import { normalizeNotificationPreference } from "../../public/js/notification-channels.js";
import { registerCascadeRoutes } from "../cascade-delete.js";
import { removeEntityFiles } from "./documents.js";
import { listOwnerMemberships, prepareOwnerMemberships } from "../owner-memberships.js";

const router = Router();
registerCascadeRoutes(router, "owners");
function memberCommunityFor(data) {
  if (!data.isMember) return { id: "", name: "" };
  const id = String(data.communityId || "").trim();
  if (!id) return { id: "", name: "" };
  return db.prepare("SELECT id, name FROM communities WHERE id = ?").get(id) || null;
}

/** En una ficha no socia, communityId es el dato denormalizado del inmueble. */
function ownerCommunityFor(data, existing) {
  if (data.isMember) return memberCommunityFor(data) || { id: "", name: "" };
  return {
    id: existing?.communityId || "",
    name: existing?.communityName || "",
  };
}

function validateOwnerData(data) {
  const error = contactError(data) || bankAccountError(data);
  if (error) return error;
  if (data.isMember && !String(data.communityId || "").trim())
    return "La comunidad es obligatoria para los asociados.";
  if (data.isMember && String(data.communityId || "").trim() && !memberCommunityFor(data))
    return "La comunidad del socio no existe.";
  if (data.documentType !== undefined) {
    data.documentType = String(data.documentType || "DNI")
      .trim()
      .toUpperCase();
  }
  if (data.dni !== undefined) {
    data.dni = normalizeIdentityDocument(data.dni);
    const documentError = identityDocumentError(data.dni, data.documentType || "DNI");
    if (documentError) return documentError;
  }
  return null;
}

function findOwner(id) {
  const row = db.prepare("SELECT * FROM owners WHERE id = ?").get(id);
  return row ? { ...ownerFromRow(row), memberships: listOwnerMemberships(id) } : null;
}

/** Campos LPH que no dependen del inmueble: se normalizan antes de guardar. */
function ownerLphFields(data, existing = {}) {
  const votingRights = data.votingRights ?? existing.votingRights ?? "active";
  const notificationPreference = normalizeNotificationPreference(
    data.notificationPreference ?? existing.notificationPreference ?? "email",
    {
      emailVerified: data.emailVerified ?? existing.emailVerified ?? false,
      phoneVerified: data.phoneVerified ?? existing.phoneVerified ?? false,
      fallback: existing.notificationPreference || "email",
    },
  );
  return {
    votingRights: votingRights === "suspended" ? "suspended" : "active",
    legalRepresentative: String(data.legalRepresentative ?? existing.legalRepresentative ?? "")
      .trim()
      .slice(0, 100),
    notificationPreference,
  };
}

router.get("/", (req, res) => {
  res.json(
    db
      .prepare("SELECT * FROM owners ORDER BY surname, name")
      .all()
      .map((row) => ({ ...ownerFromRow(row), memberships: listOwnerMemberships(row.id) })),
  );
});

router.get("/:id", (req, res) => {
  const owner = findOwner(req.params.id);
  if (!owner) return res.status(404).json({ error: "Propietario no encontrado." });
  res.json(owner);
});

router.post("/", (req, res) => {
  const data = req.body || {};
  trimEntityFields("owner", data);
  const errorObligatorio = entityRequiredError("owner", data) || validateOwnerData(data);
  if (errorObligatorio) return res.status(400).json({ error: errorObligatorio });
  const missingDocs = missingRequiredDocuments(
    req.user,
    "owner",
    data.documents,
    [],
    [],
    listRoles(),
  );
  if (missingDocs.length)
    return res
      .status(400)
      .json({ error: `Faltan documentos obligatorios: ${missingDocs.join(", ")}.` });
  if (
    uniqueValue("dni") &&
    db.prepare("SELECT id FROM owners WHERE UPPER(dni) = UPPER(?)").get(String(data.dni))
  ) {
    return res
      .status(409)
      .json({ error: "Ya existe otro propietario registrado con ese documento." });
  }
  const id = data.id || crypto.randomUUID();
  const lph = ownerLphFields(data);
  const membership = memberCommunityFor(data) || { id: "", name: "" };

  db.exec("BEGIN");
  try {
    const saveMemberships = prepareOwnerMemberships(data, id, req.user);
    const saveShares = prepareOwnerPropertyShares(data, id, req.user);
    db.prepare(
      `INSERT INTO owners (id, name, surname, documentType, dni, isMember, communityId, communityName,
         phone, otherPhone, email, phoneVerified, phoneVerifiedAt, emailVerified, emailVerifiedAt,
         address, province, city, postalCode, iban, currency, votingRights, legalRepresentative,
         notificationPreference, notes, documents, userId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      data.name,
      data.surname,
      data.documentType || "DNI",
      String(data.dni).toUpperCase(),
      data.isMember ? 1 : 0,
      membership.id,
      membership.name,
      data.phone || "",
      data.otherPhone || "",
      data.email || "",
      data.phoneVerified ? 1 : 0,
      data.phoneVerifiedAt || "",
      data.emailVerified ? 1 : 0,
      data.emailVerifiedAt || "",
      data.address || "",
      data.province || "",
      data.city || "",
      data.postalCode || "",
      data.iban || "",
      data.currency || "EUR",
      lph.votingRights,
      lph.legalRepresentative,
      lph.notificationPreference,
      data.notes || "",
      JSON.stringify(data.documents || {}),
      data.userId || "",
    );
    const propertyIds = Array.isArray(data.propertyIds)
      ? data.propertyIds
      : data.propertyId
        ? [data.propertyId]
        : [];
    propertyIds.forEach((propertyId) => applyOwnerPropertyLink(id, propertyId));
    saveMemberships();
    saveShares();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    if (error.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }

  res.status(201).json(findOwner(id));
});

router.put(
  "/:id",
  versionedUpdate("owners", (req, res) => {
    const existing = findOwner(req.params.id);
    if (!existing) return res.status(404).json({ error: "Propietario no encontrado." });
    const data = { ...existing, ...req.body };
    if (req.body.propertyId && req.body.propertyIds === undefined)
      data.propertyIds = [req.body.propertyId];
    trimEntityFields("owner", data);
    const errorObligatorio = entityRequiredError("owner", data) || validateOwnerData(data);
    if (errorObligatorio) return res.status(400).json({ error: errorObligatorio });
    const missingDocs = missingRequiredDocuments(
      req.user,
      "owner",
      data.documents,
      listDocuments("owner", existing.id),
      listDocumentFolders("owner", existing.id),
      listRoles(),
    );
    if (missingDocs.length)
      return res
        .status(400)
        .json({ error: `Faltan documentos obligatorios: ${missingDocs.join(", ")}.` });
    const dniOwner = uniqueValue("dni")
      ? db
          .prepare("SELECT id FROM owners WHERE UPPER(dni) = UPPER(?) AND id <> ?")
          .get(String(data.dni), existing.id)
      : null;
    if (dniOwner) {
      return res
        .status(409)
        .json({ error: "Ya existe otro propietario registrado con ese documento." });
    }

    const lph = ownerLphFields(data, existing);
    const membership = ownerCommunityFor(data, existing);
    db.exec("SAVEPOINT entity_update");
    try {
      const saveMemberships = prepareOwnerMemberships(data, existing.id, req.user);
      const saveShares = prepareOwnerPropertyShares(data, existing.id, req.user);
      db.prepare(
        `UPDATE owners SET name = ?, surname = ?, documentType = ?, dni = ?, isMember = ?,
         communityId = ?, communityName = ?, phone = ?, otherPhone = ?, email = ?,
         phoneVerified = ?, phoneVerifiedAt = ?, emailVerified = ?, emailVerifiedAt = ?, address = ?,
         province = ?, city = ?, postalCode = ?, iban = ?, currency = ?, votingRights = ?,
         legalRepresentative = ?, notificationPreference = ?, notes = ?, documents = ?, userId = ?
       WHERE id = ?`,
      ).run(
        data.name,
        data.surname,
        data.documentType || "DNI",
        String(data.dni).toUpperCase(),
        data.isMember ? 1 : 0,
        membership.id,
        membership.name,
        data.phone || "",
        data.otherPhone || "",
        data.email || "",
        data.phoneVerified ? 1 : 0,
        data.phoneVerifiedAt || "",
        data.emailVerified ? 1 : 0,
        data.emailVerifiedAt || "",
        data.address || "",
        data.province || "",
        data.city || "",
        data.postalCode || "",
        data.iban || "",
        data.currency || "EUR",
        lph.votingRights,
        lph.legalRepresentative,
        lph.notificationPreference,
        data.notes || "",
        JSON.stringify(data.documents || existing.documents),
        data.userId !== undefined ? data.userId : existing.userId || "",
        existing.id,
      );
      const propertyIds = Array.isArray(req.body.propertyIds)
        ? req.body.propertyIds
        : req.body.propertyId
          ? [req.body.propertyId]
          : null;
      if (propertyIds) {
        syncOwnerProperties(existing.id, propertyIds);
      }
      saveMemberships();
      saveShares();
      db.exec("RELEASE entity_update");
    } catch (error) {
      db.exec("ROLLBACK TO entity_update");
      throw error;
    }

    const actualizado = findOwner(existing.id);
    // Aviso por email de los cambios (configurable; no bloquea el guardado).
    res.once("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300)
        avisarCambioOwner(existing, actualizado, req.user).catch((error) =>
          console.error("[avisos] error notificando cambios de propietario:", error.message),
        );
    });

    res.json(actualizado);
  }),
);

router.delete("/:id", deleteOwnerNormal);

function deleteOwnerNormal(req, res) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = findOwner(req.params.id);
    if (!existing) throw Object.assign(new Error("Propietario no encontrado."), { status: 404 });
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='fee_receipts'").get() &&
      (db
        .prepare("SELECT snapshot FROM fee_receipts")
        .all()
        .some((r) => JSON.parse(r.snapshot).owners.some((o) => o.id === req.params.id)) ||
        db.prepare("SELECT 1 FROM fee_payments WHERE ownerId=?").get(req.params.id))
    )
      throw Object.assign(
        new Error("No se puede eliminar un propietario con historial de cuotas o cobros."),
        { status: 409 },
      );
    // Inmuebles del propietario que tienen inquilino asociado: no se puede eliminar.
    const conInquilino = db
      .prepare(
        `SELECT p.plot FROM properties p
       WHERE p.ownerIds LIKE ?
         AND EXISTS (SELECT 1 FROM tenants t WHERE t.propertyId = p.id)`,
      )
      .all(`%"${existing.id}"%`);
    if (conInquilino.length > 0) {
      throw Object.assign(
        new Error(
          `No se puede eliminar el propietario: el inmueble «${conInquilino[0].plot}» tiene un inquilino asociado. Desvincula primero al inquilino.`,
        ),
        { status: 409 },
      );
    }
    // Inmuebles sin inquilino: se desvincula al propietario (no se borran los inmuebles).
    const vinculados = db
      .prepare(
        "SELECT id, ownerIds, ownerPercentages, communityId FROM properties WHERE ownerIds LIKE ?",
      )
      .all(`%"${existing.id}"%`);
    const policy = policyData();
    const affectedTenants = db
      .prepare("SELECT id, propertyId FROM tenants WHERE ownerId=?")
      .all(existing.id);
    const communities = new Set(vinculados.map((property) => property.communityId).filter(Boolean));
    if (existing.isMember && existing.communityId) communities.add(existing.communityId);
    if (
      [...communities].some((id) => !allowed(req.user, "owner:delete", id, policy)) ||
      vinculados.some((property) => !allowed(req.user, "property:manage", property.id, policy)) ||
      affectedTenants.some((tenant) => !allowed(req.user, "tenant:manage", tenant.id, policy))
    )
      throw Object.assign(
        new Error(
          "No tienes permiso para modificar todas las comunidades, inmuebles o contratos afectados por el borrado.",
        ),
        { status: 403 },
      );
    // Referencias antiguas: si un inquilino sigue apuntando a este propietario
    // pero ya no está en un inmueble suyo, se reasigna a otro copropietario o
    // se deja sin titular. Así una desvinculación previa no bloquea el borrado.
    const updateTenantOwner = db.prepare("UPDATE tenants SET ownerId = ? WHERE id = ?");
    for (const tenant of affectedTenants) {
      const property = db
        .prepare("SELECT ownerIds FROM properties WHERE id = ?")
        .get(tenant.propertyId);
      const restantes = property
        ? JSON.parse(property.ownerIds || "[]").filter((id) => id !== existing.id)
        : [];
      updateTenantOwner.run(restantes[0] || "", tenant.id);
    }
    const update = db.prepare(
      "UPDATE properties SET ownerIds = ?, ownerPercentages = ? WHERE id = ?",
    );
    for (const p of vinculados) {
      const restantes = JSON.parse(p.ownerIds || "[]").filter((id) => id !== existing.id);
      const percentages = JSON.parse(p.ownerPercentages || "{}");
      delete percentages[existing.id];
      update.run(JSON.stringify(restantes), JSON.stringify(percentages), p.id);
    }
    rebuildOwnersPropertyIds();
    db.prepare("DELETE FROM owner_notifications WHERE ownerId = ?").run(existing.id);
    db.prepare("DELETE FROM admin_emails WHERE ownerId = ?").run(existing.id);
    removeEntityFiles("owner", existing.id);
    db.prepare("DELETE FROM owner_memberships WHERE ownerId = ?").run(existing.id);
    db.prepare("DELETE FROM owners WHERE id = ?").run(existing.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    if (error.status) return res.status(error.status).json({ error: error.message });
    throw error;
  }
  res.json({ ok: true });
}

export default router;
