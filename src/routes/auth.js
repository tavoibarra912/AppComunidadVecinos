import { createAuthRateLimit } from "../auth-rate-limit.js";
import { Router } from "express";
import { db, getSettings } from "../db.js";
import { verifyPassword, setPassword } from "../auth.js";
import { createSession, publicUser, requireSession, endSession } from "../security.js";
import { validEmail, passwordError } from "../validation.js";
import { requestRecovery, resetRecoveredPassword } from "../password-recovery.js";
import {
  requestSignupVerification,
  resendSignupVerification,
  verifySignup,
} from "../signup-verification.js";
import {
  publicInvitationInfo,
  sendInvitationCode,
  confirmInvitationCode,
  activateInvitation,
} from "../invitations.js";
import {
  latestDeletionRequest,
  requestAccountDeletion,
  cancelAccountDeletion,
} from "../account-deletion.js";
import { exportPersonalData } from "../my-data.js";
import { recordAudit } from "../audit.js";
import {
  createPrivacyRightsRequest,
  listPrivacyRightsRequests,
  cancelPrivacyRightsRequest,
  updateOwnContact,
} from "../privacy-rights.js";

const router = Router();
router.use("/change-password", requireSession);
// La baja se limita por cuenta, así que la sesión debe resolverse antes del
// limitador (que si no vería un usuario anónimo).
router.use("/deletion-request", requireSession);
router.use(createAuthRateLimit());
router.get("/me", requireSession, (req, res) => res.json(publicUser(req.user)));
// Acceso y portabilidad (RGPD, arts. 15 y 20): el titular descarga sus datos
// sin depender de un permiso de gestión. Solo incluye lo suyo.
router.get("/my-data", requireSession, (req, res) => {
  const data = exportPersonalData(req.user);
  recordAudit({
    actor: req.user,
    action: "users.data-exported",
    resourceType: "user",
    resourceId: req.user.id,
    req,
    details: { formato: "json", origen: "autoservicio" },
  });
  res.set("Content-Disposition", 'attachment; filename="mis-datos.json"');
  res.json(data);
});
router.get("/rights-requests", requireSession, (req, res) => {
  res.json({ requests: listPrivacyRightsRequests(req.user.id) });
});
router.post("/rights-requests", requireSession, (req, res, next) => {
  try {
    res.status(201).json({
      request: createPrivacyRightsRequest({
        user: req.user,
        type: req.body?.type,
        details: req.body?.details,
        password: req.body?.password,
        req,
      }),
    });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.delete("/rights-requests/:id", requireSession, (req, res, next) => {
  try {
    res.json({
      request: cancelPrivacyRightsRequest({
        user: req.user,
        requestId: req.params.id,
        req,
      }),
    });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.put("/account-contact", requireSession, (req, res, next) => {
  try {
    res.json(updateOwnContact({ user: req.user, data: req.body || {}, req }));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
// Baja de cuenta (RGPD): el titular pide la supresión y la administración la
// revisa. La última solicitud queda consultable para mostrar el estado en la app.
router.get("/deletion-request", (req, res) =>
  res.json({ request: latestDeletionRequest(req.user.id) }),
);
router.post("/deletion-request", (req, res, next) => {
  const { password, reason } = req.body || {};
  // La sesión sola no basta: se confirma con la contraseña actual, igual que
  // en el cambio de contraseña.
  if (
    typeof password !== "string" ||
    password.length > 128 ||
    !verifyPassword(password, req.user.passwordHash)
  )
    return res.status(401).json({ error: "La contraseña actual es incorrecta." });
  if (reason !== undefined && (typeof reason !== "string" || reason.length > 500))
    return res.status(400).json({ error: "El motivo no puede superar los 500 caracteres." });
  try {
    res.status(201).json({ request: requestAccountDeletion({ user: req.user, reason }) });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.delete("/deletion-request", (req, res, next) => {
  try {
    res.json({ request: cancelAccountDeletion({ user: req.user }) });
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/logout", requireSession, (req, res) => {
  endSession(req, res);
  res.json({ ok: true });
});
router.post("/signup", (req, res, next) => {
  if (!getSettings().permitirRegistro)
    return res.status(403).json({ error: "El registro de nuevas cuentas está deshabilitado." });
  const { nombre = "", apellido = "", usuario, email, password, aceptaPrivacidad } = req.body || {};
  if (
    typeof usuario !== "string" ||
    !/^[\p{L}\p{N}._-]{2,60}$/u.test(usuario.trim()) ||
    !validEmail(email) ||
    typeof nombre !== "string" ||
    typeof apellido !== "string"
  ) {
    return res.status(400).json({
      error: "Indica un usuario válido y una dirección de email válida.",
    });
  }
  const error = passwordError(password);
  if (error) return res.status(400).json({ error });
  // El alta recoge la aceptación inicial del aviso vigente (RGPD, art. 7).
  if (aceptaPrivacidad !== true)
    return res
      .status(400)
      .json({ error: "Debes aceptar el aviso de privacidad para crear la cuenta." });
  try {
    res
      .status(202)
      .json(requestSignupVerification({ nombre, apellido, usuario, email, password, req }));
  } catch (failure) {
    if (failure.status) res.status(failure.status).json({ error: failure.message });
    else next(failure);
  }
});
router.post("/signup/verify", (req, res, next) => {
  try {
    res.json(verifySignup({ token: req.body?.token, req }));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/signup/resend", (req, res, next) => {
  try {
    res.json(resendSignupVerification({ email: req.body?.email, req }));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/signin", (req, res) => {
  const { usuario, password } = req.body || {};
  if (typeof usuario !== "string" || typeof password !== "string" || password.length > 128)
    return res.status(400).json({ error: "Indica usuario y contraseña." });
  // Con identificadores repetidos (ajuste de unicidad desactivado), la
  // contraseña decide qué cuenta inicia sesión. Nunca se elige a ciegas.
  const candidates = db
    .prepare("SELECT * FROM users WHERE LOWER(usuario) = LOWER(?) OR LOWER(email) = LOWER(?)")
    .all(usuario.trim(), usuario.trim());
  const user = candidates.find(
    (candidate) => candidate.activo && verifyPassword(password, candidate.passwordHash),
  );
  req.auditTarget = user?.id || "";
  if (!user) return res.status(401).json({ error: "Credenciales incorrectas." });
  if (!user.passwordHash.startsWith("scrypt:")) setPassword(user.id, password);
  createSession(user, res);
  req.user = user;
  res.json(publicUser(user));
});
router.post("/sso", (_req, res) =>
  res.status(503).json({
    error: "El acceso con proveedores externos no está configurado. Usa usuario y contraseña.",
  }),
);
// Activación de una invitación: rutas públicas, protegidas por el token de un
// solo uso (64 hex) enviado en el cuerpo. El token nunca viaja en la URL, así
// no queda en logs de acceso ni en el Referer.
const activation = (handler) => (req, res, next) =>
  Promise.resolve()
    .then(() => handler(req.body || {}, req))
    .then((data) => res.json(data))
    .catch((error) =>
      error.status ? res.status(error.status).json({ error: error.message }) : next(error),
    );
router.post(
  "/activation/inspect",
  activation((body) => publicInvitationInfo(body.token)),
);
router.post(
  "/activation/otp/send",
  activation((body, req) =>
    sendInvitationCode({ token: body.token, tipo: body.tipo, email: body.email, req }),
  ),
);
router.post(
  "/activation/otp/confirm",
  activation((body) =>
    confirmInvitationCode({ token: body.token, tipo: body.tipo, code: body.code }),
  ),
);
router.post("/activation/complete", (req, res, next) => {
  try {
    const { user } = activateInvitation({ token: req.body?.token, data: req.body || {}, req });
    createSession(user, res);
    res.json(publicUser(user));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/forgot-password", (req, res, next) => {
  if (!getSettings().permitirRecuperacion)
    return res.status(403).json({ error: "La recuperación de contraseña está deshabilitada." });
  try {
    res.json(requestRecovery(req.body?.email, req));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/reset-password", (req, res, next) => {
  if (!getSettings().permitirRecuperacion)
    return res.status(403).json({ error: "La recuperación de contraseña está deshabilitada." });
  try {
    res.json(resetRecoveredPassword(req.body?.token, req.body?.password, req));
  } catch (error) {
    if (error.status) res.status(error.status).json({ error: error.message });
    else next(error);
  }
});
router.post("/change-password", requireSession, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (
    typeof currentPassword !== "string" ||
    currentPassword.length > 128 ||
    !verifyPassword(currentPassword, req.user.passwordHash)
  )
    return res.status(401).json({ error: "La contraseña actual es incorrecta." });
  const error = passwordError(newPassword);
  if (error) return res.status(400).json({ error });
  setPassword(req.user.id, newPassword);
  endSession(req, res);
  res.json({ ok: true });
});
export default router;
