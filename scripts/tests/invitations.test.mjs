import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-invitations-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
process.env.APP_PUBLIC_URL = "http://localhost:3000";
process.env.APP_INVITATIONS_MAIL_MANUAL = "1";
const { db, getSettings } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { DDL_APP } = await import("../../src/ddl.js");
const { saveProviders, unseal } = await import("../../src/delivery-providers.js");
const { verifyPassword, passwordRecord } = await import("../../src/auth.js");
const { allowed } = await import("../../src/security.js");
const {
  createInvitation,
  listInvitations,
  resendInvitation,
  revokeInvitation,
  revokeInvitationsForUser,
  deleteInvitation,
  publicInvitationInfo,
  sendInvitationCode,
  confirmInvitationCode,
  activateInvitation,
  canInvite,
  suggestUsername,
  processInvitationMail,
  availableChannels,
  INVITATION_GENERIC_ERROR,
} = await import("../../src/invitations.js");
const { createImportPreview, confirmImport, importReport } =
  await import("../../src/invitation-import.js");

// Se construye en tiempo de ejecución para no dejar un SID con formato real en el repositorio.
const TEST_ACCOUNT_SID = `AC${"0123456789abcdef".repeat(2)}`;

function configureProviders({ sms = false, whatsapp = false } = {}) {
  saveProviders({
    smtp: {
      enabled: true,
      host: "127.0.0.1",
      port: 2525,
      secure: false,
      user: "usuario",
      password: "clave",
      from: "no-reply@example.test",
      fromName: "Vecinos",
    },
    sms: {
      enabled: sms,
      provider: "twilio",
      accountSid: TEST_ACCOUNT_SID,
      token: "token",
      from: "+34600000000",
    },
    whatsapp: {
      enabled: whatsapp,
      provider: "twilio",
      accountSid: TEST_ACCOUNT_SID,
      token: "token",
      from: "+34600000000",
      contentSid: whatsapp ? "HX123" : "",
    },
  });
}
configureProviders();

const LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";
let sequence = 0;
function nextDni() {
  sequence += 1;
  const number = String(10000000 + sequence).padStart(8, "0");
  return `${number}${LETTERS[Number(number) % 23]}`;
}
function person(overrides = {}) {
  sequence += 1;
  return {
    nombre: `Persona${sequence}`,
    apellido: "Prueba",
    documento: nextDni(),
    email: `invitacion-${Date.now()}-${sequence}@example.test`,
    telefono: `6${String(sequence).padStart(8, "0")}`,
    direccion: `Calle ${sequence}`,
    localidad: "Madrid",
    provincia: "Madrid",
    codigoPostal: "28001",
    ...overrides,
  };
}

const superAdmin = db.prepare("SELECT * FROM users WHERE rol='super_admin' LIMIT 1").get();
const properties = db.prepare("SELECT * FROM properties ORDER BY createdAt, id").all();
const communityIds = [...new Set(properties.map((property) => property.communityId))];
const propertyA = properties.find((property) => property.communityId === communityIds[0]);
const propertyB = properties.find((property) => property.communityId === communityIds[1]);
const communityA = db.prepare("SELECT * FROM communities WHERE id=?").get(propertyA.communityId);
const communityB = db.prepare("SELECT * FROM communities WHERE id=?").get(propertyB.communityId);
const ca1 = db.prepare("SELECT * FROM users WHERE usuario='ca1'").get();
db.prepare("UPDATE communities SET adminUserId=? WHERE id=?").run(ca1.id, communityA.id);
db.prepare("UPDATE communities SET adminUserId='' WHERE id=?").run(communityB.id);
const roleCommunity = db.prepare("SELECT * FROM roles WHERE nombre='community_admin'").get();
const communityPermissions = new Set(JSON.parse(roleCommunity.permisos || "[]"));
communityPermissions.add("user:invite");
db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
  JSON.stringify([...communityPermissions]),
  roleCommunity.id,
);

function invite({
  actor = superAdmin,
  profile = "propietario",
  property = propertyA,
  data = {},
} = {}) {
  return createInvitation({
    actor,
    data: {
      perfil: profile,
      propertyIds: [property.id],
      persona: person(),
      canales: ["email"],
      ...data,
    },
  });
}

function latestInvitation(userId) {
  return db
    .prepare(
      "SELECT * FROM user_invitations WHERE userId=? ORDER BY createdAt DESC, id DESC LIMIT 1",
    )
    .get(userId);
}

function tokenFor(invitation) {
  const mail = db
    .prepare("SELECT * FROM user_invitation_mail WHERE invitationId=?")
    .get(invitation.id);
  assert.ok(mail, "la invitación debe tener un envío en cola");
  const payload = JSON.parse(unseal(mail.payload));
  const match = /#activar=([a-f0-9]{64})/.exec(payload.url || "");
  assert.ok(match, "el enlace sellado debe contener el token");
  return match[1];
}

function userByEmail(email) {
  return db.prepare("SELECT * FROM users WHERE LOWER(email)=?").get(email.toLowerCase());
}

function setSettings(patch) {
  db.prepare(
    "INSERT INTO settings (id,data) VALUES ('general',?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(JSON.stringify({ ...getSettings(), ...patch }));
}

async function sendEmailCode(token) {
  let message = "";
  await sendInvitationCode({
    token,
    tipo: "email",
    send: async (_channel, _to, body) => {
      message = body;
      return "ok";
    },
  });
  const code = /(\d{6})/.exec(message)?.[1];
  assert.ok(code, "el código debe estar en el mensaje");
  return code;
}

async function emailCode(token) {
  const code = await sendEmailCode(token);
  confirmInvitationCode({ token, tipo: "email", code });
}

function activationData(persona, extra = {}) {
  return {
    nombre: persona.nombre,
    apellido: persona.apellido,
    documento: persona.documento,
    email: persona.email,
    direccion: persona.direccion || "Calle 1",
    localidad: persona.localidad || "Madrid",
    provincia: persona.provincia || "Madrid",
    codigoPostal: persona.codigoPostal || "28001",
    password: "clave-segura-123",
    aceptaPrivacidad: true,
    ...extra,
  };
}

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("migración aditiva: crea las tablas y columnas de invitaciones sin tocar usuarios", () => {
  const columns = db
    .prepare("PRAGMA table_info(user_invitations)")
    .all()
    .map((column) => column.name);
  for (const name of [
    "id",
    "userId",
    "tokenHash",
    "expiresAt",
    "createdAt",
    "usedAt",
    "revokedAt",
    "createdBy",
    "channels",
    "state",
  ])
    assert.ok(columns.includes(name), `falta la columna ${name}`);
  const challengeColumns = db
    .prepare("PRAGMA table_info(contact_verification_challenges)")
    .all()
    .map((column) => column.name);
  for (const name of ["userId", "confirmedAt", "consumedAt", "invitationId"])
    assert.ok(challengeColumns.includes(name), `falta la columna ${name}`);
  const digestColumn = db
    .prepare("PRAGMA table_info(user_invitations)")
    .all()
    .find((column) => column.name === "tokenHash");
  assert.equal(digestColumn.type, "TEXT");
  const before = db.prepare("SELECT COUNT(*) AS total FROM users").get().total;
  db.exec(DDL_APP);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM users").get().total, before);
});

test("alta individual: crea ficha y cuenta sin contraseña, sin exponer el token", async () => {
  const persona = person();
  const result = invite({ data: { persona } });
  assert.equal(result.invitation.state, "pending");
  assert.equal("enlace" in result, false, "la API no debe devolver el token");
  assert.equal("token" in result.invitation, false);
  const user = userByEmail(persona.email);
  assert.ok(user);
  assert.equal(user.passwordHash, "");
  assert.equal(user.rol, "user");
  const owner = db.prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)").get(persona.documento);
  assert.equal(owner.userId, user.id);
  const token = tokenFor(latestInvitation(user.id));
  const info = publicInvitationInfo(token);
  // Antes de verificar el email solo se muestran los datos mínimos para elegir
  // el canal; la ficha completa se entrega tras el OTP.
  assert.equal("usuario" in info, false);
  assert.equal("nombrePila" in info, false);
  assert.equal("nombre" in info, false);
  assert.equal("direccion" in info, false);
  assert.equal("documento" in info, false, "la inspección no expone el documento");
  assert.match(info.email, /\*/);
  assert.equal(info.perfil, "propietario");
  await emailCode(token);
  const fullInfo = publicInvitationInfo(token, { full: true });
  assert.equal(fullInfo.usuario, user.usuario);
  assert.equal("documento" in fullInfo, false, "la inspección no expone el documento");
  assert.match(fullInfo.email, /\*/);
  assert.equal(fullInfo.perfil, "propietario");
  assert.equal(fullInfo.nombrePila, persona.nombre);
  assert.equal(fullInfo.apellido, persona.apellido);
  assert.equal(fullInfo.nombre, `${persona.nombre} ${persona.apellido}`);
  assert.equal(fullInfo.direccion, persona.direccion);
  assert.equal(fullInfo.localidad, persona.localidad);
  assert.equal(fullInfo.provincia, persona.provincia);
  assert.equal(fullInfo.codigoPostal, persona.codigoPostal);
});

test("onboarding completo: OTP, contraseña propia, privacidad y sesión", async () => {
  const persona = person();
  const result = invite({ data: { persona } });
  const invitation = latestInvitation(result.invitation.userId);
  const token = tokenFor(invitation);
  await emailCode(token);
  const { user } = activateInvitation({
    token,
    data: activationData(persona),
    req: {},
  });
  assert.equal(user.rol, "user");
  assert.equal(verifyPassword("clave-segura-123", user.passwordHash), true);
  assert.equal(user.email, persona.email);
  const owner = db.prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)").get(persona.documento);
  assert.equal(owner.userId, user.id);
  assert.equal(owner.emailVerified, 1);
  const notice = db
    .prepare("SELECT origin FROM privacy_notice_acceptances WHERE userId=?")
    .get(user.id);
  assert.equal(notice.origin, "primer-acceso");
  assert.equal(
    db.prepare("SELECT state FROM user_invitations WHERE id=?").get(invitation.id).state,
    "used",
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM sessions WHERE userId=?").get(user.id).total,
    0,
  );
  assert.throws(
    () => activateInvitation({ token, data: activationData(persona), req: {} }),
    (error) => error.status === 410 && error.message === INVITATION_GENERIC_ERROR,
  );
});

test("requisitos por invitación: documento, dirección, localidad y aviso de privacidad son opcionales si se desmarcan", async () => {
  const persona = person();
  const created = invite({
    data: {
      persona,
      requisitos: { documento: false, direccion: false, localidad: false, privacidad: false },
    },
  });
  const token = tokenFor(latestInvitation(created.invitation.userId));
  const info = publicInvitationInfo(token);
  assert.equal(info.requiereDocumento, false);
  assert.equal(info.requiereDireccion, false);
  assert.equal(info.requiereLocalidad, false);
  assert.equal(info.requierePrivacidad, false);
  await emailCode(token);
  const { user } = activateInvitation({
    token,
    data: activationData(persona, {
      documento: "",
      direccion: "",
      localidad: "",
      aceptaPrivacidad: false,
    }),
    req: {},
  });
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS total FROM privacy_notice_acceptances WHERE userId=?")
      .get(user.id).total,
    0,
  );

  // Sin requisitos explícitos se conserva lo exigido hasta ahora.
  const strictPersona = person();
  const strict = invite({ data: { persona: strictPersona } });
  const strictToken = tokenFor(latestInvitation(strict.invitation.userId));
  await emailCode(strictToken);
  assert.equal(publicInvitationInfo(strictToken).requiereDocumento, true);
  const strictData = (extra) => activationData(strictPersona, extra);
  assert.throws(
    () => activateInvitation({ token: strictToken, data: strictData({ documento: "" }), req: {} }),
    /documento/,
  );
  assert.throws(
    () => activateInvitation({ token: strictToken, data: strictData({ direccion: "" }), req: {} }),
    /dirección/,
  );
  assert.throws(
    () => activateInvitation({ token: strictToken, data: strictData({ localidad: "" }), req: {} }),
    /localidad/,
  );
  assert.throws(
    () =>
      activateInvitation({
        token: strictToken,
        data: strictData({ aceptaPrivacidad: false }),
        req: {},
      }),
    /privacidad/,
  );
});

test("requisitos activos: la invitación se crea sin documento, teléfono ni dirección y la ficha se completa al activar", async () => {
  const base = person();
  const created = invite({
    data: {
      persona: { ...base, documento: "", telefono: "", direccion: "", localidad: "" },
      requisitos: { documento: true, telefono: true, direccion: true, localidad: true },
    },
  });
  const invited = userByEmail(base.email);
  const pendingOwner = db.prepare("SELECT * FROM owners WHERE userId=?").get(invited.id);
  assert.deepEqual(
    {
      dni: pendingOwner.dni,
      phone: pendingOwner.phone,
      address: pendingOwner.address,
      city: pendingOwner.city,
    },
    { dni: "", phone: "", address: "", city: "" },
  );
  const token = tokenFor(latestInvitation(created.invitation.userId));
  await emailCode(token);
  const documento = nextDni();
  const { user } = activateInvitation({
    token,
    data: activationData(base, { documento, telefono: "612345678" }),
    req: {},
  });
  const owner = db.prepare("SELECT * FROM owners WHERE userId=?").get(user.id);
  assert.equal(owner.dni, documento);
  assert.equal(owner.phone, "612345678");
  assert.equal(owner.address, base.direccion);
  assert.equal(owner.city, base.localidad);
});

test("requisitos desmarcados: el que invita debe completar esos datos", () => {
  const base = person();
  assert.throws(
    () =>
      invite({ data: { persona: { ...base, direccion: "" }, requisitos: { direccion: false } } }),
    /dirección/,
  );
  assert.throws(
    () =>
      invite({
        data: { persona: { ...base, documento: "" }, requisitos: { documento: false } },
      }),
    /documento de identidad/i,
  );
  assert.throws(
    () => invite({ data: { persona: { ...base, telefono: "" }, requisitos: { telefono: false } } }),
    /teléfono/,
  );
});

test("documento: el tipo DNI, NIE o CIF usa la misma validación que propietarios e inquilinos", () => {
  assert.ok(
    invite({
      data: { persona: person({ documento: "X0000000T", documentType: "NIE" }) },
    }).invitation.id,
  );
  assert.ok(
    invite({
      data: { persona: person({ documento: "B12345674", documentType: "CIF" }) },
    }).invitation.id,
  );
  assert.throws(
    () =>
      invite({
        data: { persona: person({ documento: "X0000000T", documentType: "DNI" }) },
      }),
    /DNI/,
  );
});

test("token caducado y revocado devuelven el mismo 410", () => {
  const expired = invite();
  db.prepare("UPDATE user_invitations SET expiresAt=? WHERE id=?").run(
    Date.now() - 1000,
    expired.invitation.id,
  );
  assert.throws(
    () => publicInvitationInfo(tokenFor(expired.invitation)),
    (error) => error.status === 410 && error.message === INVITATION_GENERIC_ERROR,
  );
  const revoked = invite();
  const token = tokenFor(revoked.invitation);
  revokeInvitation({ actor: superAdmin, id: revoked.invitation.id, req: {} });
  assert.throws(
    () => publicInvitationInfo(token),
    (error) => error.status === 410 && error.message === INVITATION_GENERIC_ERROR,
  );
});

test("eliminar: borra la invitación, su cola de envío y sus códigos de verificación", () => {
  const created = invite();
  const id = created.invitation.id;
  db.prepare(
    "INSERT INTO user_invitation_mail(id,invitationId,payload,state,createdAt) VALUES ('mail-x',?,'{}','pending',?)",
  ).run(id, Date.now());
  db.prepare(
    "INSERT INTO contact_verification_challenges(id,tipo,destino,codigo,createdAt,expiresAt,invitationId) VALUES ('code-x','email','a@example.test','123456',?,?,?)",
  ).run(Date.now(), Date.now() + 60000, id);
  assert.deepEqual(deleteInvitation({ actor: superAdmin, id, req: {} }), { deleted: true });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM user_invitations WHERE id=?").get(id).total,
    0,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM user_invitation_mail WHERE invitationId=?").get(id)
      .total,
    0,
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS total FROM contact_verification_challenges WHERE invitationId=?")
      .get(id).total,
    0,
  );
  assert.throws(
    () => deleteInvitation({ actor: superAdmin, id, req: {} }),
    (error) => error.status === 404,
  );
});

test("el token es de un solo uso: el segundo consumo se rechaza", async () => {
  const persona = person();
  const created = invite({ data: { persona } });
  const token = tokenFor(latestInvitation(created.invitation.userId));
  await emailCode(token);
  activateInvitation({ token, data: activationData(persona), req: {} });
  assert.throws(
    () => activateInvitation({ token, data: activationData(persona), req: {} }),
    (error) => error.status === 410,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM users WHERE LOWER(email)=?").get(persona.email).total,
    1,
  );
});

test("canal deshabilitado: bloquea el alta y no hace fallback silencioso", () => {
  assert.throws(() => invite({ data: { canales: ["sms"] } }), /no está habilitado/);
  assert.throws(() => invite({ data: { canales: [] } }), /al menos un canal/);
});

test("canales: un proveedor habilitado sin configuración completa no se ofrece", () => {
  const row = db.prepare("SELECT data FROM communication_providers WHERE id='global'").get();
  const original = row.data;
  const broken = JSON.parse(original);
  broken.sms.enabled = true;
  broken.sms.token = "";
  broken.whatsapp.enabled = true;
  broken.whatsapp.contentSid = "";
  db.prepare("UPDATE communication_providers SET data=? WHERE id='global'").run(
    JSON.stringify(broken),
  );
  try {
    assert.deepEqual(availableChannels(), { email: true, sms: false, whatsapp: false });
  } finally {
    db.prepare("UPDATE communication_providers SET data=? WHERE id='global'").run(original);
  }
});

test("permisos y ámbito: user:invite con comunidad, admin:users global y user sin acceso", () => {
  assert.equal(allowed(ca1, "user:invite", propertyA.id), true);
  assert.equal(allowed(ca1, "user:invite", propertyB.id), false);
  assert.equal(canInvite(ca1), true);
  invite({ actor: ca1, property: propertyA });
  assert.throws(
    () => invite({ actor: ca1, property: propertyB }),
    (error) => error.status === 403,
  );

  const adminRoleId = "rol-invitador-test";
  db.prepare(
    "INSERT OR REPLACE INTO roles(id,nombre,descripcion,permisos,sistema) VALUES (?,?,?,?,0)",
  ).run(
    adminRoleId,
    "invitador_test",
    "Rol de prueba con gestión de cuentas",
    JSON.stringify(["admin:users", "owner:read", "property:read", "owner:create"]),
  );
  const adminUserId = "user-invitador-test";
  db.prepare(
    "INSERT OR REPLACE INTO users(id,nombre,apellido,usuario,email,rol,activo,passwordHash) VALUES (?,?,?,?,?,?,1,?)",
  ).run(
    adminUserId,
    "Invitador",
    "Test",
    "invitador_test",
    "invitador-test@example.test",
    "invitador_test",
    "scrypt:00000000000000000000000000000000:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
  );
  const adminActor = db.prepare("SELECT * FROM users WHERE id=?").get(adminUserId);
  assert.equal(canInvite(adminActor), true);
  invite({ actor: adminActor, property: propertyB });

  const roleUser = db.prepare("SELECT * FROM roles WHERE nombre='user'").get();
  const userPermissions = new Set(JSON.parse(roleUser.permisos || "[]"));
  userPermissions.add("user:invite");
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify([...userPermissions]),
    roleUser.id,
  );
  const vecino = db.prepare("SELECT * FROM users WHERE usuario='urucp1'").get();
  assert.equal(canInvite(vecino), false);

  const refreshedRole = db.prepare("SELECT * FROM roles WHERE id=?").get(roleCommunity.id);
  const communityWithAdminUsers = new Set(JSON.parse(refreshedRole.permisos || "[]"));
  communityWithAdminUsers.add("admin:users");
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify([...communityWithAdminUsers]),
    roleCommunity.id,
  );
  assert.equal(allowed(ca1, "admin:users"), false, "community_admin no puede usar admin:*");
  assert.equal(canInvite(ca1), true, "conserva user:invite con ámbito");
});

test("reinvitar actualiza la ficha y la cuenta existentes", () => {
  const persona = person();
  invite({ data: { persona } });
  const user = userByEmail(persona.email);
  const updated = { ...persona, nombre: "Nombre Corregido", telefono: "699998888" };
  const second = invite({ data: { persona: updated, propertyIds: [propertyB.id] } });
  const owners = db
    .prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)")
    .all(persona.documento);
  assert.equal(owners.length, 1, "un propietario es una sola ficha");
  assert.equal(owners[0].name, "Nombre Corregido");
  assert.equal(owners[0].phone, "699998888");
  assert.ok(JSON.parse(owners[0].propertyIds).includes(propertyB.id));
  assert.equal(second.invitation.userId, user.id);
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS total FROM user_invitations WHERE userId=? AND state IN ('pending','sending','sent')",
      )
      .get(user.id).total,
    1,
    "solo queda una invitación vigente por cuenta",
  );

  const otherDocument = person({ email: persona.email });
  assert.throws(() => invite({ data: { persona: otherDocument } }), /otro documento/);
  assert.notEqual(suggestUsername({ email: "urucp1@example.test" }), "urucp1");
});

test("cuenta activa: la invitación actualiza sus datos sin crear un enlace", () => {
  const email = `activa-${Date.now()}@example.test`;
  const userId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users (id,nombre,apellido,usuario,email,phone,rol,activo,passwordHash)
     VALUES (?,?,?,?,?,?,'user',1,?)`,
  ).run(
    userId,
    "Cuenta",
    "Activa",
    `activa_${Date.now()}`,
    email,
    "600111222",
    passwordRecord("clave-segura-123"),
  );
  const persona = person({ email, nombre: "Nombre Nuevo" });
  const result = invite({ data: { persona } });
  assert.equal(result.actualizado, true);
  assert.equal(result.invitation, null);
  const cuenta = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(cuenta.nombre, "Nombre Nuevo");
  assert.equal(cuenta.phone, persona.telefono);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM user_invitations WHERE userId=?").get(userId).total,
    0,
    "una cuenta activa no recibe otra invitación",
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(userId).total,
    1,
    "la ficha nueva queda vinculada a la cuenta existente",
  );
});

test("apropiación de cuenta: user:invite no cambia el email ni el usuario de una cuenta activa", async () => {
  const persona = person();
  const created = invite({ actor: ca1, property: propertyA, data: { persona } });
  const userId = created.invitation.userId;
  const original = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  const token = tokenFor(latestInvitation(userId));
  await emailCode(token);
  activateInvitation({ token, data: activationData(persona), req: {} });

  // El administrador de comunidad solo tiene user:invite. Aunque conozca el
  // documento y el email de la cuenta, la invitación no puede tocar la cuenta.
  const attackerEmail = `intento-apropiacion-${Date.now()}@example.test`;
  const changed = invite({
    actor: ca1,
    property: propertyA,
    data: {
      persona: { ...persona, nombre: "Nombre de la ficha", email: attackerEmail },
    },
  });
  assert.equal(changed.actualizado, true);
  assert.equal(changed.cuentaActualizada, false);
  assert.equal(changed.invitation, null);
  const account = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(account.email, persona.email, "el email de la cuenta no cambia");
  assert.equal(account.usuario, original.usuario, "el usuario de la cuenta no cambia");
  assert.equal(account.nombre, original.nombre, "el nombre de la cuenta no cambia");
  assert.equal(account.phone, original.phone, "el teléfono de la cuenta no cambia");
  const owner = db.prepare("SELECT * FROM owners WHERE id=?").get(created.invitation.ownerId);
  assert.equal(owner.email, attackerEmail, "la ficha sí se actualiza");
  assert.equal(owner.name, "Nombre de la ficha");
  assert.equal(owner.userId, userId);

  // Con admin:users la misma invitación sí puede corregir los datos de la cuenta.
  const adminEmail = `cuenta-corregida-${Date.now()}@example.test`;
  const byAdmin = invite({
    actor: superAdmin,
    data: { persona: { ...persona, nombre: "Nombre de la cuenta", email: adminEmail } },
  });
  assert.equal(byAdmin.cuentaActualizada, true);
  const corrected = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(corrected.email, adminEmail);
  assert.equal(corrected.nombre, "Nombre de la cuenta");
});

test("flujos completos: alta nueva con perfil propietario, inquilino y ambos", async (t) => {
  for (const profile of ["propietario", "inquilino", "ambos"]) {
    await t.test(`perfil ${profile}`, async () => {
      const persona = person();
      const created = invite({ profile, property: propertyA, data: { persona } });
      const user = userByEmail(persona.email);
      assert.ok(user, "la invitación crea la cuenta");
      assert.equal(user.passwordHash, "", "la cuenta nace sin contraseña");
      assert.equal(created.invitation.perfil, profile);
      assert.equal(created.invitation.state, "pending");

      const ownerCount = () =>
        db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(user.id).total;
      const tenantCount = () =>
        db.prepare("SELECT COUNT(*) AS total FROM tenants WHERE userId=?").get(user.id).total;
      assert.equal(ownerCount(), profile === "inquilino" ? 0 : 1);
      assert.equal(tenantCount(), profile === "propietario" ? 0 : 1);

      const token = tokenFor(latestInvitation(user.id));
      await emailCode(token);
      const { user: activated } = activateInvitation({
        token,
        data: activationData(persona),
        req: {},
      });
      assert.equal(activated.id, user.id);
      assert.equal(verifyPassword("clave-segura-123", activated.passwordHash), true);
      assert.equal(
        db.prepare("SELECT state FROM user_invitations WHERE id=?").get(created.invitation.id)
          .state,
        "used",
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) AS total FROM users WHERE LOWER(email)=?").get(persona.email)
          .total,
        1,
        "una sola cuenta por email",
      );
      assert.equal(ownerCount(), profile === "inquilino" ? 0 : 1);
      assert.equal(tenantCount(), profile === "propietario" ? 0 : 1);
      assert.equal(
        db
          .prepare("SELECT COUNT(*) AS total FROM owners WHERE UPPER(dni)=UPPER(?)")
          .get(persona.documento).total,
        profile === "inquilino" ? 0 : 1,
        "una sola ficha de propietario por documento",
      );
      assert.equal(
        db
          .prepare("SELECT COUNT(*) AS total FROM tenants WHERE UPPER(documentId)=UPPER(?)")
          .get(persona.documento).total,
        profile === "propietario" ? 0 : 1,
        "una sola ficha de inquilino por documento",
      );
      for (const row of db.prepare("SELECT userId FROM owners WHERE userId=?").all(user.id))
        assert.equal(row.userId, user.id);
      for (const row of db.prepare("SELECT userId FROM tenants WHERE userId=?").all(user.id))
        assert.equal(row.userId, user.id);
    });
  }
});

test("un usuario no puede quedar vinculado a dos inquilinos", () => {
  const persona = person();
  const first = invite({ profile: "inquilino", property: propertyA, data: { persona } });
  revokeInvitation({ actor: superAdmin, id: first.invitation.id, req: {} });
  assert.throws(
    () => invite({ profile: "inquilino", property: propertyB, data: { persona } }),
    /dos inmuebles|otro inmueble/,
  );
});

test("sin documento: reinvitar reutiliza la ficha de la cuenta en propietarios e inquilinos", () => {
  const requisitos = { documento: true, telefono: true, direccion: true, localidad: true };
  const sinDocumento = (persona) => ({
    ...persona,
    documento: "",
    telefono: "",
    direccion: "",
    localidad: "",
  });
  const ownerPersona = person();
  const ownerData = { persona: sinDocumento(ownerPersona), requisitos };
  const firstOwner = invite({ data: ownerData });
  const ownerUser = userByEmail(ownerPersona.email);
  revokeInvitation({ actor: superAdmin, id: firstOwner.invitation.id, req: {} });
  invite({ data: ownerData });
  const pendingOwner = db
    .prepare("SELECT * FROM user_invitations WHERE userId=? ORDER BY createdAt DESC LIMIT 1")
    .get(ownerUser.id);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(ownerUser.id).total,
    1,
  );
  // Una invitación posterior con documento completa la misma ficha.
  revokeInvitation({ actor: superAdmin, id: pendingOwner.id, req: {} });
  const documento = nextDni();
  invite({ data: { persona: { ...sinDocumento(ownerPersona), documento }, requisitos } });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(ownerUser.id).total,
    1,
  );
  assert.equal(
    db.prepare("SELECT dni FROM owners WHERE userId=?").get(ownerUser.id).dni,
    documento,
  );

  const tenantPersona = person();
  const tenantData = { persona: sinDocumento(tenantPersona), requisitos };
  const firstTenant = invite({ profile: "inquilino", property: propertyA, data: tenantData });
  const tenantUser = userByEmail(tenantPersona.email);
  revokeInvitation({ actor: superAdmin, id: firstTenant.invitation.id, req: {} });
  invite({ profile: "inquilino", property: propertyA, data: tenantData });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM tenants WHERE userId=?").get(tenantUser.id).total,
    1,
  );
});

test("inquilino: un propietario inexistente en el inmueble no rompe la invitación", () => {
  const original = db
    .prepare("SELECT ownerIds FROM properties WHERE id=?")
    .get(propertyA.id).ownerIds;
  db.prepare("UPDATE properties SET ownerIds=? WHERE id=?").run(
    JSON.stringify(["owner-borrado", ...JSON.parse(original || "[]")]),
    propertyA.id,
  );
  try {
    const created = invite({ profile: "inquilino", property: propertyA });
    const tenant = db.prepare("SELECT * FROM tenants WHERE id=?").get(created.invitation.tenantId);
    assert.ok(
      db.prepare("SELECT id FROM owners WHERE id=?").get(tenant.ownerId),
      "el inquilino debe quedar con un propietario que existe",
    );
  } finally {
    db.prepare("UPDATE properties SET ownerIds=? WHERE id=?").run(original, propertyA.id);
  }
});

test("inquilino: inmueble sin propietario válido da un error claro y el perfil ambos usa el dueño nuevo", () => {
  const original = db
    .prepare("SELECT ownerIds FROM properties WHERE id=?")
    .get(propertyA.id).ownerIds;
  db.prepare("UPDATE properties SET ownerIds=? WHERE id=?").run(
    JSON.stringify(["owner-borrado"]),
    propertyA.id,
  );
  try {
    assert.throws(
      () => invite({ profile: "inquilino", property: propertyA }),
      /propietario titular/,
    );
    const created = invite({ profile: "ambos", property: propertyA });
    const tenant = db.prepare("SELECT * FROM tenants WHERE id=?").get(created.invitation.tenantId);
    assert.ok(
      db.prepare("SELECT id FROM owners WHERE id=?").get(tenant.ownerId),
      "el perfil ambos debe usar el propietario que se acaba de crear",
    );
  } finally {
    db.prepare("UPDATE properties SET ownerIds=? WHERE id=?").run(original, propertyA.id);
  }
});

test("propietario multi-comunidad: una ficha con inmuebles de varias comunidades", () => {
  const persona = person();
  invite({ data: { persona, propertyIds: [propertyA.id, propertyB.id] } });
  const owner = db.prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)").get(persona.documento);
  const linked = JSON.parse(owner.propertyIds || "[]");
  assert.ok(linked.includes(propertyA.id) && linked.includes(propertyB.id));
  const user = userByEmail(persona.email);
  assert.ok(user);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(user.id).total,
    1,
  );
});

test("perfil ambos: un propietario y un inquilino comparten una sola cuenta", () => {
  const persona = person();
  const created = invite({ profile: "ambos", data: { persona } });
  const user = userByEmail(persona.email);
  assert.ok(user);
  const owner = db.prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)").get(persona.documento);
  const tenant = db
    .prepare("SELECT * FROM tenants WHERE propertyId=? AND UPPER(documentId)=UPPER(?)")
    .get(propertyA.id, persona.documento);
  assert.equal(owner.userId, user.id);
  assert.equal(tenant.userId, user.id);
  assert.equal(created.invitation.ownerId, owner.id);
  assert.equal(created.invitation.tenantId, tenant.id);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM users WHERE LOWER(email)=?").get(persona.email).total,
    1,
  );
});

test("ficha existente: invitar por ownerId sin duplicar la ficha", () => {
  const persona = person();
  const ownerId = `owner-existente-${Date.now()}`;
  db.prepare(
    `INSERT INTO owners (id,name,surname,documentType,dni,propertyIds,email,phone,address,city,province,postalCode)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    ownerId,
    persona.nombre,
    persona.apellido,
    "DNI",
    persona.documento,
    JSON.stringify([propertyA.id]),
    persona.email,
    persona.telefono,
    persona.direccion,
    persona.localidad,
    persona.provincia,
    persona.codigoPostal,
  );
  const created = createInvitation({
    actor: superAdmin,
    data: {
      ownerId,
      persona: { email: persona.email },
      canales: ["email"],
    },
  });
  assert.equal(created.invitation.ownerId, ownerId);
  const owners = db
    .prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)")
    .all(persona.documento);
  assert.equal(owners.length, 1);
  assert.equal(owners[0].userId, created.invitation.userId);
  assert.ok(userByEmail(persona.email));
});

test("previsualización sin escrituras y confirmación con resultado por fila", async () => {
  const valid = person();
  const invalid = person({ documento: "12345678A" });
  const csv = [
    "perfil;nombre;apellido;documento;email;telefono;direccion;localidad;provincia;codigo_postal;comunidad;inmueble;canal",
    [
      "propietario",
      valid.nombre,
      valid.apellido,
      valid.documento,
      valid.email,
      valid.telefono,
      valid.direccion,
      valid.localidad,
      valid.provincia,
      valid.codigoPostal,
      communityA.name,
      propertyA.id,
      "email",
    ].join(";"),
    [
      "propietario",
      invalid.nombre,
      invalid.apellido,
      invalid.documento,
      invalid.email,
      invalid.telefono,
      invalid.direccion,
      invalid.localidad,
      invalid.provincia,
      invalid.codigoPostal,
      communityA.name,
      propertyA.id,
      "email",
    ].join(";"),
  ].join("\r\n");
  const counts = () => ({
    owners: db.prepare("SELECT COUNT(*) AS total FROM owners").get().total,
    users: db.prepare("SELECT COUNT(*) AS total FROM users").get().total,
    invitations: db.prepare("SELECT COUNT(*) AS total FROM user_invitations").get().total,
  });
  const before = counts();
  const preview = await createImportPreview({
    actor: superAdmin,
    buffer: Buffer.from(csv, "utf8"),
    filename: "invitaciones.csv",
    req: {},
  });
  assert.equal(preview.summary.total, 2);
  assert.equal(preview.summary.validas, 1);
  assert.equal(preview.summary.conErrores, 1);
  assert.equal(preview.rows.find((row) => row.accion === "crear").email, valid.email);
  assert.equal(preview.rows.find((row) => row.accion === "error").email, invalid.email);
  assert.deepEqual(counts(), before, "la vista previa no escribe fichas ni cuentas");
  const committed = await confirmImport({ actor: superAdmin, batchId: preview.batchId, req: {} });
  assert.equal(committed.summary.creadas, 1);
  assert.equal(committed.summary.fallidas, 1);
  assert.ok(userByEmail(valid.email));
  assert.equal(userByEmail(invalid.email), undefined, "la fila con error no crea cuenta");
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS total FROM user_invitations WHERE LOWER(email)=?")
      .get(invalid.email).total,
    0,
    "la fila con error no crea invitación",
  );
  const report = importReport({ actor: superAdmin, batchId: preview.batchId });
  assert.match(report.csv, /creada/);
  assert.match(report.csv, /error/);
  assert.equal(report.csv.includes(valid.email), true);
  assert.throws(
    () => importReport({ actor: ca1, batchId: preview.batchId }),
    (error) => error.status === 404,
  );
});

test("editar canales: el reenvío usa email/SMS y revoca el enlace anterior", () => {
  configureProviders({ sms: true });
  try {
    const persona = person();
    const created = invite({ data: { persona } });
    const userId = created.invitation.userId;
    const firstToken = tokenFor(latestInvitation(userId));
    db.prepare("UPDATE user_invitations SET createdAt=? WHERE id=?").run(
      new Date(Date.now() - 120000).toISOString(),
      latestInvitation(userId).id,
    );
    const resent = resendInvitation({
      actor: superAdmin,
      id: created.invitation.id,
      data: { canales: ["email", "sms"] },
      req: {},
    });
    assert.deepEqual([...resent.invitation.channels].sort(), ["email", "sms"]);
    assert.throws(
      () => publicInvitationInfo(firstToken),
      (error) => error.status === 410,
    );
    const current = latestInvitation(userId);
    assert.equal(current.phoneRequired, 1);
    assert.deepEqual(JSON.parse(current.channels).sort(), ["email", "sms"]);
  } finally {
    configureProviders();
  }
});

test("API: canales sin credenciales, permiso dual y token solo en el cuerpo", async () => {
  const express = (await import("express")).default;
  const crypto = await import("node:crypto");
  const { default: router } = await import("../../src/routes/index.js");
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const cookieFor = (userId) => {
    const token = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions(tokenHash,userId,expiresAt) VALUES (?,?,?)").run(
      crypto.createHash("sha256").update(token).digest("hex"),
      userId,
      Date.now() + 600000,
    );
    return `penarrubia_session=${token}`;
  };
  const call = async (route, method = "GET", body, cookie = "") => {
    const response = await fetch(base + route, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const type = response.headers.get("content-type") || "";
    return {
      status: response.status,
      data: type.includes("json") ? await response.json() : await response.text(),
    };
  };
  try {
    const adminCookie = cookieFor(superAdmin.id);
    const communityCookie = cookieFor(ca1.id);
    const listed = await call("/invitations", "GET", undefined, communityCookie);
    assert.equal(listed.status, 200);
    assert.deepEqual(Object.keys(listed.data.canales).sort(), ["email", "sms", "whatsapp"]);
    for (const value of Object.values(listed.data.canales)) assert.equal(typeof value, "boolean");
    const vecino = db.prepare("SELECT * FROM users WHERE usuario='urucp1'").get();
    assert.equal((await call("/invitations", "GET", undefined, cookieFor(vecino.id))).status, 403);
    assert.equal(
      (await call("/invitations", "POST", { canales: ["email"] }, cookieFor(vecino.id))).status,
      403,
    );

    const persona = person();
    const created = await call(
      "/invitations",
      "POST",
      { perfil: "propietario", propertyIds: [propertyB.id], persona, canales: ["email"] },
      communityCookie,
    );
    assert.equal(created.status, 403, "community_admin no invita fuera de su comunidad");
    const own = await call(
      "/invitations",
      "POST",
      { perfil: "propietario", propertyIds: [propertyA.id], persona, canales: ["email"] },
      communityCookie,
    );
    assert.equal(own.status, 201, JSON.stringify(own.data));
    assert.equal("enlace" in own.data, false);

    const token = tokenFor(latestInvitation(own.data.invitation.userId));
    const inspected = await call("/auth/activation/inspect", "POST", { token });
    assert.equal(inspected.status, 200);
    assert.equal("usuario" in inspected.data, false);
    assert.equal("nombrePila" in inspected.data, false);
    assert.equal("direccion" in inspected.data, false);
    assert.match(inspected.data.email, /\*/);
    assert.equal("documento" in inspected.data, false);
    assert.equal(
      (await call(`/auth/invitation/${token}`, "GET", undefined, adminCookie)).status,
      404,
      "el token no viaja en la ruta",
    );

    const revoked = await call(
      `/invitations/${own.data.invitation.id}/revoke`,
      "POST",
      {},
      communityCookie,
    );
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.invitation.state, "revoked");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("lista, reenvío con cooldown y auditoría sin secretos", async () => {
  configureProviders();
  const persona = person();
  const created = invite({ data: { persona } });
  const userId = created.invitation.userId;
  const listed = listInvitations({ actor: superAdmin });
  const row = listed.invitations.find((item) => item.id === created.invitation.id);
  assert.equal(row.usuario, userByEmail(persona.email).usuario);
  assert.equal(row.state, "pending");
  assert.throws(
    () => resendInvitation({ actor: superAdmin, id: created.invitation.id, req: {} }),
    (error) => error.status === 429,
  );
  const firstToken = tokenFor(latestInvitation(userId));
  db.prepare("UPDATE user_invitations SET createdAt=? WHERE id=?").run(
    new Date(Date.now() - 120000).toISOString(),
    latestInvitation(userId).id,
  );
  const resent = resendInvitation({ actor: superAdmin, id: created.invitation.id, req: {} });
  assert.equal(resent.invitation.state, "pending");
  assert.equal("enlace" in resent, false);
  assert.throws(
    () => publicInvitationInfo(firstToken),
    (error) => error.status === 410,
  );
  const secondToken = tokenFor(latestInvitation(userId));
  assert.notEqual(firstToken, secondToken);

  let message = "";
  db.prepare("DELETE FROM user_invitation_mail WHERE invitationId<>?").run(
    latestInvitation(userId).id,
  );
  await processInvitationMail(async (_channel, _to, body) => {
    message = body;
    return "ok";
  });
  assert.match(message, /no contiene ninguna contraseña/);
  assert.match(message, /Soporte:/);
  assert.match(message, /#activar=/);
  const audit = db
    .prepare("SELECT action,details FROM access_audit WHERE resourceId IN (?,?)")
    .all(created.invitation.id, resent.invitation.id);
  assert.ok(audit.some((entry) => entry.action === "invitation.created"));
  assert.ok(audit.some((entry) => entry.action === "invitation.resent"));
  assert.ok(audit.some((entry) => entry.action === "invitation.sent"));
  for (const entry of audit) assert.equal(String(entry.details).includes(secondToken), false);
});

test("alta individual: reutiliza el DNI y rechaza el contacto de otra persona", () => {
  const persona = person();
  invite({ data: { persona } });

  // El mismo DNI ya no se rechaza: se actualiza la ficha existente.
  const again = invite({ data: { persona: { ...persona, telefono: "611000111" } } });
  assert.equal(again.invitation.userId, userByEmail(persona.email).id);
  assert.throws(
    () => invite({ data: { persona: person({ email: persona.email }) } }),
    /otro documento/,
  );
  assert.throws(
    () => invite({ data: { persona: person({ telefono: "611000111" }) } }),
    /teléfono móvil ya está asociado/,
  );
});

test("requisito de teléfono al activar: se pide el móvil sin depender de los canales", async () => {
  const persona = person();
  const created = invite({ data: { persona, requisitos: { telefono: true } } });
  const token = tokenFor(latestInvitation(created.invitation.userId));
  const info = publicInvitationInfo(token);
  assert.equal(info.requiereTelefono, true);
  assert.equal(info.requiereVerificacionTelefono, false);
  await emailCode(token);
  assert.throws(
    () => activateInvitation({ token, data: activationData(persona, { telefono: "" }), req: {} }),
    /teléfono móvil/,
  );
  const { user } = activateInvitation({
    token,
    data: activationData(persona, { telefono: "655443322" }),
    req: {},
  });
  assert.equal(user.phone, "655443322");
});

test("requisito de verificación por SMS: exige el móvil aunque el canal sea email", () => {
  const noPhone = person({ telefono: "" });
  assert.throws(
    () => invite({ data: { persona: noPhone, requisitos: { verificacionTelefono: true } } }),
    /verificación por SMS/,
  );
  const persona = person();
  const created = invite({ data: { persona, requisitos: { verificacionTelefono: true } } });
  const row = latestInvitation(created.invitation.userId);
  assert.equal(row.phoneRequired, 1);
  assert.equal(JSON.parse(row.channels).includes("sms"), false);
  const info = publicInvitationInfo(tokenFor(row));
  assert.equal(info.requiereVerificacionTelefono, true);
  assert.equal(info.requiereTelefono, true);
});

test("valores únicos configurables: email y usuario se pueden repetir", () => {
  const previous = getSettings().valoresUnicos;
  try {
    setSettings({ valoresUnicos: ["dni"] });
    const sharedEmail = `compartido-${Date.now()}@example.test`;
    invite({ data: { persona: person({ email: sharedEmail }) } });
    invite({ data: { persona: person({ email: sharedEmail }) } });
    assert.equal(
      db.prepare("SELECT COUNT(*) AS total FROM users WHERE LOWER(email)=?").get(sharedEmail).total,
      2,
      "con el email no único se crean dos cuentas",
    );

    setSettings({ valoresUnicos: ["email", "dni"] });
    const repeatedUsername = `repetido_${Date.now()}`;
    invite({ data: { persona: person({ usuario: repeatedUsername }) } });
    invite({ data: { persona: person({ usuario: repeatedUsername }) } });
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS total FROM users WHERE LOWER(usuario)=LOWER(?)")
        .get(repeatedUsername).total,
      2,
      "con el usuario no único se aceptan dos cuentas",
    );
  } finally {
    setSettings({ valoresUnicos: previous });
  }
});

test("cuentas no invitables: desactivada, acceso externo y administración", () => {
  const insertUser = (id, persona, extra) =>
    db
      .prepare(
        `INSERT INTO users (id,nombre,apellido,usuario,email,rol,activo,passwordHash,ssoProvider)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        persona.nombre,
        persona.apellido,
        `noinv_${id}`,
        persona.email,
        extra.rol || "user",
        extra.activo,
        extra.passwordHash || "",
        extra.ssoProvider || "",
      );

  const inactivePersona = person();
  insertUser(crypto.randomUUID(), inactivePersona, { activo: 0 });
  assert.throws(
    () => invite({ data: { persona: inactivePersona } }),
    (error) => error.status === 409 && /desactivada/.test(error.message),
  );

  const ssoPersona = person();
  insertUser(crypto.randomUUID(), ssoPersona, { activo: 1, ssoProvider: "google" });
  assert.throws(
    () => invite({ data: { persona: ssoPersona } }),
    (error) => error.status === 409 && /acceso externo/.test(error.message),
  );

  const adminPersona = person();
  insertUser(crypto.randomUUID(), adminPersona, {
    activo: 1,
    rol: "administrator",
    passwordHash: passwordRecord("clave-segura-123"),
  });
  assert.throws(
    () => invite({ data: { persona: adminPersona } }),
    (error) => error.status === 409 && /administración/.test(error.message),
  );
});

test("importación: la vista previa rechaza fichas vinculadas a cuentas no invitables", async () => {
  const persona = person();
  const created = invite({ actor: ca1, property: propertyA, data: { persona } });
  const userId = created.invitation.userId;
  const header =
    "perfil;nombre;apellido;documento;email;telefono;direccion;localidad;provincia;codigo_postal;comunidad;inmueble;canal";
  const csv = [
    header,
    [
      "propietario",
      persona.nombre,
      persona.apellido,
      persona.documento,
      `otra-cuenta-${Date.now()}@example.test`,
      persona.telefono,
      persona.direccion,
      persona.localidad,
      persona.provincia,
      persona.codigoPostal,
      communityA.name,
      propertyA.id,
      "email",
    ].join(";"),
  ].join("\r\n");
  const preview = () =>
    createImportPreview({
      actor: ca1,
      buffer: Buffer.from(csv, "utf8"),
      filename: `no-invitable-${crypto.randomUUID()}.csv`,
      req: {},
    });

  db.prepare("UPDATE users SET activo=0 WHERE id=?").run(userId);
  const inactive = await preview();
  assert.equal(inactive.rows[0].accion, "error");
  assert.match(inactive.rows[0].detalle, /desactivada/);

  db.prepare("UPDATE users SET activo=1,ssoProvider='google' WHERE id=?").run(userId);
  const external = await preview();
  assert.equal(external.rows[0].accion, "error");
  assert.match(external.rows[0].detalle, /acceso externo/);

  db.prepare("UPDATE users SET ssoProvider='',rol='administrator' WHERE id=?").run(userId);
  const admin = await preview();
  assert.equal(admin.rows[0].accion, "error");
  assert.match(admin.rows[0].detalle, /administración/);
});

test("cuenta pendiente: user:invite puede corregir el email antes de activar", () => {
  const persona = person();
  const first = invite({ actor: ca1, property: propertyA, data: { persona } });
  const userId = first.invitation.userId;
  const firstToken = tokenFor(latestInvitation(userId));
  const correctedEmail = `corregido-${Date.now()}@example.test`;
  const second = invite({
    actor: ca1,
    property: propertyA,
    data: { persona: { ...persona, email: correctedEmail } },
  });
  assert.equal(second.invitation.userId, userId);
  const account = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(account.email, correctedEmail, "sin contraseña la cuenta aún se corrige");
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS total FROM user_invitations WHERE userId=? AND state IN ('pending','sending','sent')",
      )
      .get(userId).total,
    1,
  );
  assert.throws(
    () => publicInvitationInfo(firstToken),
    (error) => error.status === 410,
  );
});

test("OTP: espera de reenvío, bloqueo tras cinco intentos y caducidad", async () => {
  configureProviders();
  const first = invite();
  const token = tokenFor(latestInvitation(first.invitation.userId));
  const code = await sendEmailCode(token);
  await assert.rejects(
    sendInvitationCode({ token, tipo: "email", send: async () => "ok" }),
    (error) => error.status === 429 && /Espera/.test(error.message),
  );
  const wrong = code === "000000" ? "000001" : "000000";
  for (let attempt = 1; attempt <= 4; attempt += 1)
    assert.throws(
      () => confirmInvitationCode({ token, tipo: "email", code: wrong }),
      /no es correcto/,
    );
  assert.throws(
    () => confirmInvitationCode({ token, tipo: "email", code: wrong }),
    (error) => error.status === 410 && /Demasiados intentos/.test(error.message),
  );
  assert.throws(
    () => confirmInvitationCode({ token, tipo: "email", code }),
    (error) => error.status === 410 && /caducado/.test(error.message),
  );

  const second = invite();
  const secondToken = tokenFor(latestInvitation(second.invitation.userId));
  const secondCode = await sendEmailCode(secondToken);
  db.prepare("UPDATE contact_verification_challenges SET expiresAt=? WHERE invitationId=?").run(
    Date.now() - 1000,
    second.invitation.id,
  );
  assert.throws(
    () => confirmInvitationCode({ token: secondToken, tipo: "email", code: secondCode }),
    (error) => error.status === 410 && /caducado/.test(error.message),
  );
});

test("reenvío: límite diario por cuenta", (t) => {
  // Hora fija a media mañana UTC: el límite diario usa el día UTC y el cooldown
  // de 60 s. Sin reloj fijo, la prueba fallaría en los primeros segundos del día.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 15, 12, 0, 0) });
  try {
    configureProviders();
    const created = invite();
    const userId = created.invitation.userId;
    const recent = new Date(Date.now() - 120000).toISOString();
    db.prepare("UPDATE user_invitations SET createdAt=? WHERE id=?").run(
      recent,
      created.invitation.id,
    );
    const insert = db.prepare(
      `INSERT INTO user_invitations
        (id,userId,tokenHash,email,phone,channels,state,expiresAt,createdAt)
       VALUES (?,?,?,?,?,'[]','expired',?,?)`,
    );
    for (let index = 0; index < 10; index += 1)
      insert.run(
        crypto.randomUUID(),
        userId,
        crypto.randomBytes(32).toString("hex"),
        "",
        "",
        Date.now() + 3600000,
        recent,
      );
    assert.throws(
      () => resendInvitation({ actor: superAdmin, id: created.invitation.id, req: {} }),
      (error) => error.status === 429 && /máximo de invitaciones diarias/.test(error.message),
    );
  } finally {
    t.mock.timers.reset();
  }
});

test("revocar por cambio de cuenta invalida el token y borra la cola", () => {
  const created = invite();
  const userId = created.invitation.userId;
  const token = tokenFor(latestInvitation(userId));
  assert.equal(revokeInvitationsForUser(userId), 1);
  assert.equal(
    db.prepare("SELECT state FROM user_invitations WHERE userId=?").get(userId).state,
    "revoked",
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS total FROM user_invitation_mail WHERE invitationId=?")
      .get(created.invitation.id).total,
    0,
  );
  assert.throws(
    () => publicInvitationInfo(token),
    (error) => error.status === 410,
  );
});

test("una cuenta no puede tener dos invitaciones vigentes a la vez", () => {
  const created = invite();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO user_invitations
            (id,userId,tokenHash,email,channels,state,expiresAt,createdAt)
           VALUES (?,?,?,?,'[]','pending',?,?)`,
        )
        .run(
          crypto.randomUUID(),
          created.invitation.userId,
          crypto.randomBytes(32).toString("hex"),
          "otra@example.test",
          Date.now() + 3600000,
          new Date().toISOString(),
        ),
    /UNIQUE constraint failed/,
  );
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS total FROM user_invitations WHERE userId=? AND state IN ('pending','sending','sent')",
      )
      .get(created.invitation.userId).total,
    1,
  );
});

test("canales: WhatsApp exige una plantilla aprobada", () => {
  configureProviders();
  const row = db.prepare("SELECT data FROM communication_providers WHERE id='global'").get();
  const original = row.data;
  const broken = JSON.parse(original);
  // saveProviders rechaza guardar WhatsApp habilitado sin plantilla; el estado
  // intermedio se reproduce sobre la configuración ya sellada.
  broken.whatsapp.enabled = true;
  broken.whatsapp.contentSid = "";
  db.prepare("UPDATE communication_providers SET data=? WHERE id='global'").run(
    JSON.stringify(broken),
  );
  try {
    assert.throws(
      () => invite({ data: { canales: ["whatsapp"] } }),
      (error) => error.status === 400 && /plantilla/.test(error.message),
    );
  } finally {
    db.prepare("UPDATE communication_providers SET data=? WHERE id='global'").run(original);
  }
});

test("importación: fusiona propietario e inquilino del mismo documento y rechaza datos contradictorios", async () => {
  const header =
    "perfil;nombre;apellido;documento;email;telefono;direccion;localidad;provincia;codigo_postal;comunidad;inmueble;canal";
  const row = (perfil, p) =>
    [
      perfil,
      p.nombre,
      p.apellido,
      p.documento,
      p.email,
      p.telefono,
      p.direccion,
      p.localidad,
      p.provincia,
      p.codigoPostal,
      communityA.name,
      propertyA.id,
      "email",
    ].join(";");

  const merged = person();
  const csv = [header, row("propietario", merged), row("inquilino", merged)].join("\r\n");
  const preview = await createImportPreview({
    actor: superAdmin,
    buffer: Buffer.from(csv, "utf8"),
    filename: "duplicados.csv",
    req: {},
  });
  assert.equal(preview.summary.total, 1, "las dos filas son la misma persona");
  assert.equal(preview.summary.validas, 1);
  assert.equal(preview.rows[0].perfil, "ambos");
  const committed = await confirmImport({ actor: superAdmin, batchId: preview.batchId, req: {} });
  assert.equal(committed.summary.creadas, 1);
  const user = userByEmail(merged.email);
  assert.ok(user);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM owners WHERE userId=?").get(user.id).total,
    1,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM tenants WHERE userId=?").get(user.id).total,
    1,
  );

  const first = person();
  const second = person({ documento: first.documento });
  const conflict = [header, row("propietario", first), row("propietario", second)].join("\r\n");
  const conflictPreview = await createImportPreview({
    actor: superAdmin,
    buffer: Buffer.from(conflict, "utf8"),
    filename: "conflicto.csv",
    req: {},
  });
  assert.equal(conflictPreview.summary.total, 1);
  assert.equal(conflictPreview.summary.conErrores, 1);
  assert.match(JSON.stringify(conflictPreview.rows), /Datos contradictorios/);
  assert.equal(userByEmail(first.email), undefined, "la vista previa no escribe");
});

test("OTP: no se puede verificar el email de otra cuenta", async () => {
  const other = person();
  db.prepare(
    `INSERT INTO users (id,nombre,apellido,usuario,email,rol,activo,passwordHash)
     VALUES (?,?,?,?,?,'user',1,?)`,
  ).run(
    crypto.randomUUID(),
    other.nombre,
    other.apellido,
    `otro_${Date.now()}`,
    other.email,
    passwordRecord("clave-segura-123"),
  );
  const created = invite();
  const token = tokenFor(latestInvitation(created.invitation.userId));
  await assert.rejects(
    sendInvitationCode({
      token,
      tipo: "email",
      email: other.email,
      send: async () => "ok",
    }),
    (error) => error.status === 400 && /verificar ese email/.test(error.message),
  );
});

test("invitación por usuario: encuentra la cuenta y no cambia sus datos de acceso", () => {
  const username = `resuelto_${Date.now()}`;
  const email = `resuelto-${Date.now()}@example.test`;
  const userId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users (id,nombre,apellido,usuario,email,phone,rol,activo,passwordHash)
     VALUES (?,?,?,?,?,?,'user',1,?)`,
  ).run(
    userId,
    "Cuenta",
    "Existente",
    username,
    email,
    "600333444",
    passwordRecord("clave-segura-123"),
  );
  const persona = person({ usuario: username });
  const result = invite({ actor: ca1, property: propertyA, data: { persona } });
  assert.equal(result.userId, userId);
  assert.equal(result.cuentaActualizada, false);
  assert.equal(result.invitation, null);
  const account = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(account.email, email);
  assert.equal(account.usuario, username);
  assert.equal(account.nombre, "Cuenta");
  const owner = db.prepare("SELECT * FROM owners WHERE UPPER(dni)=UPPER(?)").get(persona.documento);
  assert.ok(owner);
  assert.equal(owner.userId, userId);
});

test("importación: user:invite no cambia la cuenta activa y la vista previa lo informa", async () => {
  const persona = person();
  const created = invite({ actor: ca1, property: propertyA, data: { persona } });
  const userId = created.invitation.userId;
  const token = tokenFor(latestInvitation(userId));
  await emailCode(token);
  activateInvitation({ token, data: activationData(persona), req: {} });
  const original = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  const header =
    "perfil;nombre;apellido;documento;email;telefono;direccion;localidad;provincia;codigo_postal;comunidad;inmueble;canal";
  const csvFor = (nombre, email) =>
    [
      header,
      [
        "propietario",
        nombre,
        persona.apellido,
        persona.documento,
        email,
        persona.telefono,
        persona.direccion,
        persona.localidad,
        persona.provincia,
        persona.codigoPostal,
        communityA.name,
        propertyA.id,
        "email",
      ].join(";"),
    ].join("\r\n");

  // La ficha está vinculada a una cuenta activa, pero la fila trae otro email:
  // la vista previa no puede prometer que se actualiza la cuenta.
  const fichaEmail = `importado-${Date.now()}@example.test`;
  const byFicha = await createImportPreview({
    actor: ca1,
    buffer: Buffer.from(csvFor(persona.nombre, fichaEmail), "utf8"),
    filename: "proteccion-ficha.csv",
    req: {},
  });
  assert.equal(byFicha.summary.validas, 1);
  assert.match(byFicha.rows[0].detalle, /solo sus fichas/);
  assert.match(byFicha.rows[0].detalle, /admin:users/);
  assert.doesNotMatch(byFicha.rows[0].detalle, /sus datos y sus fichas/);
  const committed = await confirmImport({ actor: ca1, batchId: byFicha.batchId, req: {} });
  assert.equal(committed.summary.actualizadas, 1);
  const account = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(account.email, original.email);
  assert.equal(account.usuario, original.usuario);
  assert.equal(account.nombre, original.nombre);
  const owner = db.prepare("SELECT * FROM owners WHERE id=?").get(created.invitation.ownerId);
  assert.equal(owner.email, fichaEmail);

  // Si la fila usa el email de la cuenta, la vista previa también avisa que
  // user:invite no toca la cuenta.
  const fichaName = "Nombre Solo Ficha";
  const direct = await createImportPreview({
    actor: ca1,
    buffer: Buffer.from(csvFor(fichaName, persona.email), "utf8"),
    filename: "proteccion-cuenta.csv",
    req: {},
  });
  assert.match(direct.rows[0].detalle, /solo sus fichas/);
  await confirmImport({ actor: ca1, batchId: direct.batchId, req: {} });
  const after = db.prepare("SELECT * FROM users WHERE id=?").get(userId);
  assert.equal(after.nombre, original.nombre);
  assert.equal(
    db.prepare("SELECT name FROM owners WHERE id=?").get(created.invitation.ownerId).name,
    fichaName,
  );

  // admin:users sí corrige la cuenta: la vista previa lo dice.
  const admin = await createImportPreview({
    actor: superAdmin,
    buffer: Buffer.from(csvFor("Nombre Admin", persona.email), "utf8"),
    filename: "proteccion-admin.csv",
    req: {},
  });
  assert.match(admin.rows[0].detalle, /sus datos y sus fichas/);
});
