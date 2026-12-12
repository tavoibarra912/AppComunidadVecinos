import { Router } from "express";
import crypto from "node:crypto";
import { db, listUsers, listRoles, getSettings, DOCUMENT_TYPES, UNIQUE_FIELDS } from "../db.js";
import { uniqueValue } from "../identity.js";
import { publicUser } from "../security.js";
import { passwordRecord, setPassword } from "../auth.js";
import { passwordError, validEmail } from "../validation.js";
import { PERMISSIONS } from "../../public/js/permissions.js";
import { validateBrand } from "../branding.js";
import { validateFeeDefaults } from "../fees.js";
import {
  deleteAccount,
  listDeletionRequests,
  approveDeletionRequest,
  rejectDeletionRequest,
} from "../account-deletion.js";
export const PERMISOS_VALIDOS = PERMISSIONS;
import { avisarCambioPerfil } from "../avisos-cambios.js";
import { revokeInvitationsForUser } from "../invitations.js";
import { acceptanceSummary, publishNotice } from "../privacy-notice.js";
import {
  extendPrivacyRightsRequest,
  listAllPrivacyRightsRequests,
  resolvePrivacyRightsRequest,
} from "../privacy-rights.js";

const router = Router();
const roleFor = (value) =>
  db.prepare("SELECT * FROM roles WHERE id = ? OR nombre = ?").get(value, value);
// La jerarquía es explícita: administrar roles y tocar cuentas de
// superadministrador queda reservado a ese rol. Tener `admin:roles` o
// `admin:users` no basta, porque los roles personalizados pueden incluirlos.
const isSuperAdmin = (user) => user?.rol === "super_admin";
const SUPER_ONLY = "Solo el superadministrador puede realizar esta operación.";
function denyUnlessSuperAdmin(req, res) {
  if (isSuperAdmin(req.user)) return false;
  res.status(403).json({ error: SUPER_ONLY });
  return true;
}
const ROLE_LABELS = {
  super_admin: "superadministrador",
  administrator: "administrador general",
};
/** ¿La operación dejaría la plataforma sin ningún usuario activo del rol protegido? */
function lastAdmin(user, nextRole, active) {
  if (!user.activo || !ROLE_LABELS[user.rol]) return false;
  if (nextRole === user.rol && active) return false;
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE rol = ? AND activo = 1 AND id <> ?")
      .get(user.rol, user.id).n === 0
  );
}
function lastAdminMessage(role) {
  return `Debe quedar al menos un ${ROLE_LABELS[role] || "administrador"} activo.`;
}
function userError(data, id) {
  if (typeof data.usuario !== "string" || !/^[\p{L}\p{N}._-]{2,60}$/u.test(data.usuario.trim()))
    return "El usuario debe tener entre 2 y 60 letras, números, puntos, guiones o guiones bajos.";
  if (data.email && !validEmail(data.email)) return "El email no es válido.";
  if (
    [data.nombre, data.apellido, data.email].some((v) => v !== undefined && typeof v !== "string")
  )
    return "Los datos de usuario deben ser texto.";
  if (
    uniqueValue("usuario") &&
    db
      .prepare("SELECT id FROM users WHERE LOWER(usuario) = LOWER(?) AND id <> ?")
      .get(data.usuario.trim(), id || "")
  )
    return "Ya existe otro usuario con ese nombre.";
  if (
    uniqueValue("email") &&
    data.email &&
    db
      .prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?")
      .get(data.email.trim(), id || "")
  )
    return "Ya existe otro usuario con ese email.";
  return null;
}
router.get("/users", (_req, res) => res.json(listUsers()));
router.post("/users", (req, res) => {
  const data = req.body || {};
  const error = userError(data) || passwordError(data.password);
  const role = roleFor(data.rol || "user");
  if (error || !role) return res.status(400).json({ error: error || "El rol indicado no existe." });
  if (role.nombre === "super_admin" && denyUnlessSuperAdmin(req, res)) return;
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO users (id,nombre,apellido,usuario,email,rol,activo,passwordHash) VALUES (?,?,?,?,?,?,?,?)",
  ).run(
    id,
    (data.nombre || "").trim(),
    (data.apellido || "").trim(),
    data.usuario.trim(),
    (data.email || "").trim().toLowerCase(),
    role.nombre,
    data.activo === false ? 0 : 1,
    passwordRecord(data.password),
  );
  res.status(201).json(publicUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id)));
});
router.put("/users/:id", (req, res) => {
  const existing = db.prepare("SELECT * FROM users WHERE id=?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "Usuario no encontrado." });
  const data = { ...existing, ...req.body };
  const role = roleFor(data.rol);
  const error =
    userError(data, existing.id) || (req.body.password ? passwordError(req.body.password) : null);
  if (error || !role) return res.status(400).json({ error: error || "El rol indicado no existe." });
  if (!isSuperAdmin(req.user) && existing.rol === "super_admin")
    return res.status(403).json({
      error: "Solo el superadministrador puede modificar una cuenta de superadministrador.",
    });
  if (role.nombre === "super_admin" && denyUnlessSuperAdmin(req, res)) return;
  if (lastAdmin(existing, role.nombre, !!data.activo))
    return res.status(409).json({ error: lastAdminMessage(existing.rol) });
  db.prepare(
    "UPDATE users SET nombre=?,apellido=?,usuario=?,email=?,rol=?,activo=? WHERE id=?",
  ).run(
    (data.nombre || "").trim(),
    (data.apellido || "").trim(),
    data.usuario.trim(),
    (data.email || "").trim().toLowerCase(),
    role.nombre,
    data.activo ? 1 : 0,
    existing.id,
  );
  if (req.body.password) setPassword(existing.id, req.body.password);
  if (
    !data.activo ||
    (data.email || "").trim().toLowerCase() !== (existing.email || "").toLowerCase()
  ) {
    db.prepare("UPDATE users SET resetToken='',resetTokenExpira='' WHERE id=?").run(existing.id);
    db.prepare("DELETE FROM password_recovery_mail WHERE userId=?").run(existing.id);
  }
  if (!data.activo) db.prepare("DELETE FROM sessions WHERE userId=?").run(existing.id);
  if (
    !data.activo ||
    req.body.password ||
    (data.email !== undefined &&
      String(data.email || "").trim().toLowerCase() !==
        String(existing.email || "").toLowerCase())
  )
    revokeInvitationsForUser(
      existing.id,
      req.body.password
        ? "La cuenta ya tiene contraseña."
        : !data.activo
          ? "La cuenta fue desactivada."
          : "El email de la cuenta cambió.",
    );
  const updatedRow = db.prepare("SELECT * FROM users WHERE id=?").get(existing.id);
  res.once("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    avisarCambioPerfil({
      tipo: "user",
      antes: existing,
      despues: updatedRow,
      actor: req.user,
      contexto: {
        ownerName:
          `${updatedRow.nombre || ""} ${updatedRow.apellido || ""}`.trim() || updatedRow.usuario,
        ownerDni: updatedRow.email || updatedRow.usuario || "",
      },
    }).catch((error) => console.error("[avisos] cambio de cuenta:", error.message));
  });
  res.json(publicUser(updatedRow));
});
router.delete("/users/:id", async (req, res, next) => {
  try {
    const existing = db.prepare("SELECT id, rol FROM users WHERE id=?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Usuario no encontrado." });
    if (existing.rol === "super_admin" && denyUnlessSuperAdmin(req, res)) return;
    await deleteAccount(req.params.id, { actor: req.user });
    res.json({ ok: true });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
// Solicitudes de baja (RGPD). Comparten el permiso admin:users de la sección.
router.get("/users/deletion-requests", (_req, res) =>
  res.json({ requests: listDeletionRequests() }),
);
router.post("/users/deletion-requests/:id/approve", async (req, res, next) => {
  const resolutionNote = req.body?.resolutionNote;
  if (
    typeof resolutionNote !== "string" ||
    !resolutionNote.trim() ||
    resolutionNote.length > 500
  )
    return res.status(400).json({ error: "Indica una constancia de aprobación de hasta 500 caracteres." });
  try {
    res.json(
      await approveDeletionRequest(req.params.id, req.user, {
        resolutionNote: resolutionNote.trim(),
      }),
    );
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/users/deletion-requests/:id/reject", (req, res, next) => {
  const note = req.body?.note;
  if (note !== undefined && (typeof note !== "string" || note.length > 500))
    return res.status(400).json({ error: "La nota no puede superar los 500 caracteres." });
  try {
    res.json({ request: rejectDeletionRequest(req.params.id, req.user, note) });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.get("/users/privacy-rights-requests", (_req, res) =>
  res.json({ requests: listAllPrivacyRightsRequests() }),
);
router.post("/users/privacy-rights-requests/:id/extend", (req, res, next) => {
  try {
    res.json({
      request: extendPrivacyRightsRequest({
        requestId: req.params.id,
        months: req.body?.months,
        basis: req.body?.basis,
        reason: req.body?.reason,
        actor: req.user,
        req,
      }),
    });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/users/privacy-rights-requests/:id/resolve", async (req, res, next) => {
  try {
    res.json({
      request: await resolvePrivacyRightsRequest({
        requestId: req.params.id,
        state: req.body?.state,
        resolutionNote: req.body?.resolutionNote,
        actor: req.user,
        req,
      }),
    });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
// Aviso de privacidad: estado agregado y por cuenta (solo admin:users) y
// publicación de una versión nueva, que nunca modifica las anteriores.
router.get("/users/privacy-acceptances", (_req, res) => res.json(acceptanceSummary()));
router.post("/users/privacy-notices", (req, res, next) => {
  try {
    res.status(201).json(
      publishNotice({
        summary: req.body?.summary,
        text: req.body?.text,
        baseVersion: req.body?.baseVersion,
        actor: req.user,
        req,
      }),
    );
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
for (const [kind, table] of [
  ["owner", "owners"],
  ["tenant", "tenants"],
]) {
  router.put(`/users/:id/link-${kind}`, (req, res) => {
    const usuarioVinculo = db
      .prepare("SELECT id, usuario, rol FROM users WHERE id=?")
      .get(req.params.id);
    if (!usuarioVinculo) return res.status(404).json({ error: "Usuario no encontrado." });
    // Los roles de administración de la plataforma no llevan perfiles:
    // administran todo sin ser vecinos de ninguna comunidad. Sí se permite
    // desvincular (entityId vacío) para poder limpiar vínculos heredados.
    const entityId = req.body?.[`${kind}Id`] || "";
    if (entityId && ["super_admin", "administrator"].includes(usuarioVinculo.rol))
      return res.status(409).json({
        error:
          "Los roles de administración de la plataforma (super_admin, administrator) no se vinculan a perfiles de propietario o inquilino.",
      });
    if (typeof entityId !== "string")
      return res.status(400).json({ error: "Identificador no válido." });
    const row = entityId
      ? db.prepare(`SELECT id,userId FROM ${table} WHERE id=?`).get(entityId)
      : null;
    if (entityId && !row) return res.status(404).json({ error: "Perfil no encontrado." });
    if (row?.userId && row.userId !== req.params.id)
      return res.status(409).json({ error: "Ese perfil ya está vinculado a otro usuario." });
    db.exec("BEGIN");
    try {
      db.prepare(`UPDATE ${table} SET userId='' WHERE userId=?`).run(req.params.id);
      if (row) db.prepare(`UPDATE ${table} SET userId=? WHERE id=?`).run(req.params.id, row.id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    res.json({ ok: true, [`${kind}Id`]: entityId });
  });
}
router.get("/roles", (_req, res) => res.json(listRoles()));
function roleError(data, id) {
  if (typeof data.nombre !== "string" || !data.nombre.trim() || data.nombre.length > 80)
    return "El nombre del rol es obligatorio (máximo 80 caracteres).";
  if (!Array.isArray(data.permisos) || data.permisos.some((p) => !PERMISSIONS.includes(p)))
    return "Los permisos contienen valores no válidos.";
  if (
    db
      .prepare("SELECT id FROM roles WHERE LOWER(nombre)=LOWER(?) AND id<>?")
      .get(data.nombre.trim(), id || "")
  )
    return "Ya existe un rol con ese nombre.";
  return null;
}
router.post("/roles", (req, res) => {
  if (denyUnlessSuperAdmin(req, res)) return;
  const data = { permisos: [], ...req.body };
  const error = roleError(data);
  if (error) return res.status(400).json({ error });
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO roles (id,nombre,descripcion,permisos,sistema) VALUES (?,?,?,?,0)").run(
    id,
    data.nombre.trim(),
    String(data.descripcion || ""),
    JSON.stringify([...new Set(data.permisos)]),
  );
  res.status(201).json(listRoles().find((r) => r.id === id));
});
router.put("/roles/:id", (req, res) => {
  if (denyUnlessSuperAdmin(req, res)) return;
  const existing = listRoles().find((r) => r.id === req.params.id);
  if (!existing) return res.status(404).json({ error: "Rol no encontrado." });
  const data = { ...existing, ...req.body };
  const error = roleError(data, existing.id);
  if (error) return res.status(400).json({ error });
  if (existing.sistema && data.nombre !== existing.nombre)
    return res.status(409).json({ error: "No se puede cambiar el nombre de un rol del sistema." });
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE roles SET nombre=?,descripcion=?,permisos=? WHERE id=?").run(
      data.nombre.trim(),
      String(data.descripcion || ""),
      JSON.stringify([...new Set(data.permisos)]),
      existing.id,
    );
    db.prepare("UPDATE users SET rol=? WHERE rol=? OR rol=?").run(
      data.nombre.trim(),
      existing.nombre,
      existing.id,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  res.json(listRoles().find((r) => r.id === existing.id));
});
router.delete("/roles/:id", (req, res) => {
  if (denyUnlessSuperAdmin(req, res)) return;
  const role = db.prepare("SELECT * FROM roles WHERE id=?").get(req.params.id);
  if (!role) return res.status(404).json({ error: "Rol no encontrado." });
  if (role.sistema)
    return res.status(409).json({ error: "Los roles del sistema no se pueden eliminar." });
  if (
    db.prepare("SELECT COUNT(*) AS n FROM users WHERE rol=? OR rol=?").get(role.nombre, role.id).n
  )
    return res.status(409).json({ error: "El rol tiene usuarios asignados. Reasignalos primero." });
  db.prepare("DELETE FROM roles WHERE id=?").run(role.id);
  res.json({ ok: true });
});
router.get("/settings", (_req, res) => res.json(getSettings()));
router.put("/settings", (req, res) => {
  const data = req.body || {};
  if (data.emailContacto && !validEmail(data.emailContacto))
    return res.status(400).json({ error: "El email de contacto no es válido." });
  if (
    data.nombreAsociacion !== undefined &&
    (typeof data.nombreAsociacion !== "string" ||
      !data.nombreAsociacion.trim() ||
      data.nombreAsociacion.trim().length > 120)
  )
    return res
      .status(400)
      .json({ error: "El nombre de la asociación debe tener entre 1 y 120 caracteres." });
  for (const [key, min, max, message] of [
    ["documentosMaxSizeMb", 1, 50, "El límite de archivos debe estar entre 1 y 50 MB."],
    ["documentosMaxArchivos", 1, 50, "El máximo de archivos por envío debe estar entre 1 y 50."],
    ["duracionSesionHoras", 1, 720, "La duración de la sesión debe estar entre 1 y 720 horas."],
    ["otpExpiraMinutos", 1, 60, "La expiración del código OTP debe estar entre 1 y 60 minutos."],
    [
      "invitacionExpiraHoras",
      1,
      720,
      "La caducidad de la invitación debe estar entre 1 y 720 horas.",
    ],
    [
      "otpReenvioSegundos",
      10,
      600,
      "El reenvío del código OTP debe estar entre 10 y 600 segundos.",
    ],
    [
      "diasAvisoVencimientoContrato",
      0,
      365,
      "El aviso de vencimiento debe estar entre 0 y 365 días.",
    ],
    ["filasPorPagina", 5, 50, "Las filas por página deben estar entre 5 y 50."],
    [
      "retencionArchivosBorradoMeses",
      12,
      120,
      "La retención de archivos de borrado debe estar entre 12 y 120 meses.",
    ],
  ])
    if (
      data[key] !== undefined &&
      (!Number.isFinite(Number(data[key])) || Number(data[key]) < min || Number(data[key]) > max)
    )
      return res.status(400).json({ error: message });
  if (data.filasPorPagina !== undefined && ![5, 10, 25, 50].includes(Number(data.filasPorPagina)))
    return res.status(400).json({ error: "Las filas por página deben ser 5, 10, 25 o 50." });
  for (const key of [
    "permitirRegistro",
    "permitirRecuperacion",
    "notificacionesEmail",
    "mantenimiento",
    "avisosCambiosPropietarios",
    "avisosCambiosInquilinos",
    "avisosCambiosCuentas",
    "avisosCambiosComunidades",
    "avisosCambiosConfiguracion",
  ])
    if (data[key] !== undefined && typeof data[key] !== "boolean")
      return res.status(400).json({ error: "La configuración booleana no es válida." });
  if (data.valoresUnicos !== undefined) {
    if (!Array.isArray(data.valoresUnicos))
      return res.status(400).json({ error: "Los valores únicos no son válidos." });
    const valores = [
      ...new Set(data.valoresUnicos.map((value) => String(value).trim().toLowerCase())),
    ];
    if (valores.some((value) => !UNIQUE_FIELDS.includes(value)))
      return res.status(400).json({
        error: "Los valores únicos deben ser email, DNI/NIE/CIF o nombre de usuario.",
      });
    data.valoresUnicos = valores;
  }
  if (data.documentosTiposPermitidos !== undefined) {
    if (!Array.isArray(data.documentosTiposPermitidos))
      return res.status(400).json({ error: "Los tipos de archivo permitidos no son válidos." });
    const tipos = [
      ...new Set(
        data.documentosTiposPermitidos.map((value) =>
          String(value).trim().toLowerCase().replace(/^\./, ""),
        ),
      ),
    ];
    if (!tipos.length || tipos.some((tipo) => !DOCUMENT_TYPES.includes(tipo)))
      return res.status(400).json({
        error:
          "Elige al menos un tipo de archivo permitido (PDF, JPG, JPEG, PNG, WebP, DOC o DOCX).",
      });
    data.documentosTiposPermitidos = tipos;
  }
  if (
    data.mensajeMantenimiento !== undefined &&
    (typeof data.mensajeMantenimiento !== "string" || data.mensajeMantenimiento.length > 300)
  )
    return res
      .status(400)
      .json({ error: "El mensaje de mantenimiento no puede superar los 300 caracteres." });
  const brandError = validateBrand(data.marca);
  if (brandError) return res.status(400).json({ error: brandError });
  if (data.tenantAuthorizations !== undefined) {
    if (
      !data.tenantAuthorizations ||
      typeof data.tenantAuthorizations !== "object" ||
      Array.isArray(data.tenantAuthorizations)
    )
      return res.status(400).json({ error: "Las autorizaciones de inquilinos no son válidas." });
    const normalized = {};
    for (const [communityId, list] of Object.entries(data.tenantAuthorizations)) {
      if (!Array.isArray(list) || !list.length)
        return res.status(400).json({
          error: "Cada comunidad debe tener al menos una autorización.",
        });
      if (list.length > 50)
        return res.status(400).json({
          error: "Una comunidad no puede tener más de 50 autorizaciones.",
        });
      const ids = new Set();
      normalized[communityId] = [];
      for (const item of list) {
        const id = typeof item?.id === "string" ? item.id.trim() : "";
        const label = typeof item?.label === "string" ? item.label.trim() : "";
        const description = typeof item?.description === "string" ? item.description.trim() : "";
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id))
          return res.status(400).json({
            error: "El identificador de una autorización no es válido.",
          });
        if (ids.has(id))
          return res.status(400).json({
            error: "Hay autorizaciones duplicadas en una comunidad.",
          });
        if (!label || label.length > 80)
          return res.status(400).json({
            error: "Cada autorización debe tener un nombre de hasta 80 caracteres.",
          });
        if (description.length > 200)
          return res.status(400).json({
            error: "Cada autorización puede tener una descripción de hasta 200 caracteres.",
          });
        ids.add(id);
        normalized[communityId].push({
          id,
          label,
          ...(description ? { description } : {}),
        });
      }
    }
    data.tenantAuthorizations = normalized;
  }
  const current = getSettings();
  try {
    validateFeeDefaults(data);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  const next = { ...current, ...data };
  if (data.marca) next.marca = { ...current.marca, ...data.marca };
  db.prepare(
    "INSERT INTO settings (id,data) VALUES ('general',?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(JSON.stringify(next));
  const guardado = getSettings();
  res.once("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    avisarCambioPerfil({
      tipo: "settings",
      antes: current,
      despues: guardado,
      actor: req.user,
    }).catch((error) => console.error("[avisos] cambio de configuración:", error.message));
  });
  res.json(guardado);
});
export default router;
