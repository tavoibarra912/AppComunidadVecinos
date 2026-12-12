import crypto from "node:crypto";
import { db, getSettings } from "./db.js";
import { passwordRecord } from "./auth.js";
import { seal, unseal, providers, smtpTransport } from "./delivery-providers.js";
import { textosDe, aplicarPlantilla } from "./textos-envio.js";
import { brandOf } from "./branding.js";
import { publicAppUrl } from "./public-url.js";
import { recordAudit } from "./audit.js";
import { acceptNotice } from "./privacy-notice.js";
import { uniqueValue } from "./identity.js";

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const VERIFY_HOURS = 24;
export const SIGNUP_MESSAGE =
  "Si los datos son válidos, recibirás un correo para verificar tu cuenta. Revisa también la carpeta de correo no deseado.";
export const VERIFY_GENERIC_ERROR =
  "El enlace de verificación no es válido o ha caducado. Solicita uno nuevo.";

function signupUrl(token) {
  const url = publicAppUrl();
  url.hash = `verificar=${token}`;
  return url.href;
}

function queueVerification(user, address) {
  const token = crypto.randomBytes(32).toString("hex");
  const now = Date.now();
  const expiresAt = now + VERIFY_HOURS * 3600000;
  const payload = seal(
    JSON.stringify({
      to: address,
      url: signupUrl(token),
      nombre: user.nombre || "",
      usuario: user.usuario || "",
    }),
  );
  db.prepare(
    "UPDATE signup_verifications SET state='expired' WHERE userId=? AND state='pending'",
  ).run(user.id);
  db.prepare(
    `INSERT INTO signup_verifications
       (id,userId,tokenHash,email,state,mailState,payload,expiresAt,createdAt)
     VALUES (?,?,?,?,'pending','pending',?,?,?)`,
  ).run(crypto.randomUUID(), user.id, digest(token), address, payload, expiresAt, now);
}

/**
 * Alta abierta: crea una cuenta inactiva y encola el correo de verificación.
 * La respuesta es siempre la misma para no revelar si el usuario o el email ya
 * existen. Una cuenta pendiente solo se reenvía a su propio email.
 */
export function requestSignupVerification({ nombre, apellido, usuario, email, password, req }) {
  const address = email.trim().toLowerCase();
  const login = usuario.trim();
  // Solo se busca por los campos configurados como únicos: si el email puede
  // repetirse, otra persona puede registrarse con su propio usuario.
  const clauses = [];
  const values = [];
  if (uniqueValue("email")) {
    clauses.push("LOWER(email)=?");
    values.push(address);
  }
  if (uniqueValue("usuario")) {
    clauses.push("LOWER(usuario)=?");
    values.push(login);
  }
  const existing = clauses.length
    ? db
        .prepare(`SELECT * FROM users WHERE ${clauses.join(" OR ")} ORDER BY id LIMIT 1`)
        .get(...values)
    : null;
  if (existing) {
    const pending = db
      .prepare("SELECT id FROM signup_verifications WHERE userId=? AND state='pending'")
      .get(existing.id);
    if (
      pending &&
      !existing.emailVerified &&
      !existing.activo &&
      existing.email.toLowerCase() === address
    ) {
      queueVerification(existing, address);
      recordAudit({
        action: "signup.verification-resent",
        resourceType: "user",
        resourceId: existing.id,
        req,
      });
    }
    // Ni el alta ni el reenvío confirman que la cuenta exista.
    return { mensaje: SIGNUP_MESSAGE };
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO users
         (id,nombre,apellido,usuario,email,rol,activo,emailVerified,passwordHash)
       VALUES (?,?,?,?,?,'user',0,0,?)`,
    ).run(
      id,
      String(nombre || "")
        .trim()
        .slice(0, 60),
      String(apellido || "")
        .trim()
        .slice(0, 80),
      login,
      address,
      passwordRecord(password),
    );
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(id);
    queueVerification(user, address);
    db.exec("COMMIT");
    recordAudit({
      action: "signup.requested",
      resourceType: "user",
      resourceId: id,
      req,
    });
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { mensaje: SIGNUP_MESSAGE };
}

/** Reenvía el enlace solo si hay un alta pendiente; la respuesta no cambia. */
export function resendSignupVerification({ email, req }) {
  const address = String(email || "")
    .trim()
    .toLowerCase();
  if (!address) return { mensaje: SIGNUP_MESSAGE };
  const user = db
    .prepare(
      `SELECT u.* FROM users u
       JOIN signup_verifications v ON v.userId=u.id AND v.state='pending'
       WHERE LOWER(u.email)=? AND u.activo=0 AND u.emailVerified=0
       ORDER BY v.createdAt DESC LIMIT 1`,
    )
    .get(address);
  if (user) {
    queueVerification(user, address);
    recordAudit({
      action: "signup.verification-resent",
      resourceType: "user",
      resourceId: user.id,
      req,
    });
  }
  return { mensaje: SIGNUP_MESSAGE };
}

/**
 * Confirma el enlace y activa la cuenta. El token es de un solo uso y no
 * distingue entre inexistente, caducado o ya usado.
 */
export function verifySignup({ token, req }) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw fail(VERIFY_GENERIC_ERROR, 410);
  db.exec("BEGIN IMMEDIATE");
  try {
    const verification = db
      .prepare(
        "SELECT * FROM signup_verifications WHERE tokenHash=? AND state='pending' AND expiresAt>?",
      )
      .get(digest(token), Date.now());
    if (!verification) throw fail(VERIFY_GENERIC_ERROR, 410);
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(verification.userId);
    if (!user || user.email.toLowerCase() !== verification.email.toLowerCase())
      throw fail(VERIFY_GENERIC_ERROR, 410);
    const updated = db
      .prepare(
        `UPDATE users SET activo=1,emailVerified=1,emailVerifiedAt=?
         WHERE id=? AND emailVerified=0`,
      )
      .run(new Date().toISOString(), user.id);
    db.prepare("UPDATE signup_verifications SET state='used',usedAt=? WHERE id=?").run(
      new Date().toISOString(),
      verification.id,
    );
    db.prepare(
      "UPDATE signup_verifications SET state='expired' WHERE userId=? AND state='pending'",
    ).run(user.id);
    const activeUser = db.prepare("SELECT * FROM users WHERE id=?").get(user.id);
    if (updated.changes) acceptNotice({ user: activeUser, origin: "registro", req });
    recordAudit({
      actor: activeUser,
      action: updated.changes ? "signup.verified" : "signup.verified-already",
      resourceType: "user",
      resourceId: user.id,
      req,
    });
    db.exec("COMMIT");
    return { verified: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function signupVerificationMessage({ url, nombre = "", usuario = "" }) {
  const values = {
    plataforma: brandOf(getSettings()).nombre,
    enlace: url,
    nombre: nombre || "",
    usuario: usuario || "",
    horas: VERIFY_HOURS,
  };
  const textos = textosDe(getSettings());
  return {
    subject: aplicarPlantilla(textos.emailVerificacionAsunto, values),
    text: aplicarPlantilla(textos.emailVerificacionTexto, values),
  };
}

export async function sendSignupVerificationEmail({ to, url, nombre, usuario }) {
  const config = providers(false).smtp;
  if (!config.enabled) throw fail("SMTP desactivado.", 503);
  const transport = smtpTransport(config);
  try {
    const result = await transport.sendMail({
      from: { name: config.fromName, address: config.from },
      to,
      ...signupVerificationMessage({ url, nombre, usuario }),
    });
    if (!result.accepted?.length) throw fail("SMTP rechazó el destinatario.", 502);
  } finally {
    transport.close();
  }
}

let running = false;
export function recoverInterruptedSignupMail() {
  // Un envío interrumpido pudo haber llegado: no se reenvía solo. La persona
  // puede pedir un enlace nuevo desde el formulario de registro.
  db.prepare("UPDATE signup_verifications SET mailState='failed' WHERE mailState='sending'").run();
}
export async function processSignupMail(send = sendSignupVerificationEmail) {
  if (running) return;
  running = true;
  try {
    for (const mail of db
      .prepare(
        "SELECT * FROM signup_verifications WHERE mailState='pending' ORDER BY createdAt LIMIT 10",
      )
      .all()) {
      if (
        !db
          .prepare(
            "UPDATE signup_verifications SET mailState='sending' WHERE id=? AND mailState='pending'",
          )
          .run(mail.id).changes
      )
        continue;
      let outcome = "skipped";
      try {
        const payload = JSON.parse(unseal(mail.payload));
        if (mail.state === "pending" && Number(mail.expiresAt) > Date.now()) {
          await send(payload);
          outcome = "accepted";
        }
        db.prepare("UPDATE signup_verifications SET mailState='sent',sentAt=? WHERE id=?").run(
          new Date().toISOString(),
          mail.id,
        );
      } catch {
        outcome = "failed";
        db.prepare("UPDATE signup_verifications SET mailState='failed' WHERE id=?").run(mail.id);
      }
      recordAudit({
        action: "signup.mail",
        resourceType: "user",
        resourceId: mail.userId,
        outcome,
      });
    }
  } finally {
    running = false;
  }
}
