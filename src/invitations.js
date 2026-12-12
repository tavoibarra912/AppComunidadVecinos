import crypto from "node:crypto";
import { db, getSettings, listRoles } from "./db.js";
import { allowed } from "./security.js";
import { missingRequiredDocuments } from "./document-requirements.js";
import { applyOwnerPropertyLink, upsertTenant } from "./domain.js";
import { entityRequiredError } from "./entity-validation.js";
import { uniqueValue } from "./identity.js";
import {
  identityDocumentError,
  normalizeIdentityDocument,
  passwordError,
  validEmail,
} from "./validation.js";
import { isTenantContractActive } from "../public/js/permissions.js";
import {
  providers,
  seal,
  unseal,
  sendMessage,
  emailAddress,
  phoneNumber,
} from "./delivery-providers.js";
import { recordAudit } from "./audit.js";
import { textosDe, aplicarPlantilla } from "./textos-envio.js";
import { brandOf } from "./branding.js";
import { publicAppUrl } from "./public-url.js";
import { acceptNotice } from "./privacy-notice.js";
import { passwordRecord } from "./auth.js";

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const nowIso = () => new Date().toISOString();
const text = (value, max = 200) =>
  String(value ?? "")
    .trim()
    .slice(0, max);
const normalizarEmail = (value) => text(value, 254).toLowerCase();

export const INVITATION_GENERIC_ERROR =
  "La invitación no es válida, ya se usó, fue revocada o caducó. Pedí una nueva.";
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const RESEND_DAILY_LIMIT = 10;

const CHANNELS = ["email", "sms", "whatsapp"];
const CHANNEL_LABELS = { email: "email", sms: "SMS", whatsapp: "WhatsApp" };
const PROFILE_LABELS = {
  propietario: "propietario",
  inquilino: "inquilino",
  ambos: "propietario e inquilino",
};
const ACTIVE_STATES = ["pending", "sending", "sent"];
const STATE_LIST = [...ACTIVE_STATES, "used", "expired", "revoked", "failed"];

// Requisitos elegidos al invitar. Lo ausente se lee como exigido para no
// cambiar el comportamiento de las invitaciones creadas antes de existir.
function invitationRequirements(value) {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = {};
    }
  }
  parsed = parsed && typeof parsed === "object" ? parsed : {};
  return {
    documento: parsed.documento !== false,
    // Pedir el teléfono al activar es opcional y no depende de los canales.
    telefono: parsed.telefono === true,
    verificacionTelefono: parsed.verificacionTelefono === true,
    direccion: parsed.direccion !== false,
    localidad: parsed.localidad !== false,
    privacidad: parsed.privacidad !== false,
  };
}

function invitationHours() {
  const value = Number(getSettings().invitacionExpiraHoras);
  return Number.isFinite(value) ? Math.min(720, Math.max(1, Math.round(value))) : 72;
}

/** El permiso propio o la gestión completa de cuentas habilitan invitaciones. */
export function canInvite(actor, resourceId = "") {
  if (!actor) return false;
  return allowed(actor, "user:invite", resourceId) || allowed(actor, "admin:users", resourceId);
}

function assertInvitePermission(actor, resourceId = "") {
  if (!canInvite(actor, resourceId))
    throw fail("No tienes permiso para invitar propietarios o inquilinos.", 403);
}

function canReadOwner(actor, ownerId) {
  return !!ownerId && allowed(actor, "owner:read", ownerId);
}

function canReadTenant(actor, tenantId) {
  return !!tenantId && allowed(actor, "tenant:read", tenantId);
}

function normalizeProfile(value) {
  const profile = text(value || "propietario", 30).toLowerCase();
  if (!Object.hasOwn(PROFILE_LABELS, profile))
    throw fail("Indicá un perfil válido: propietario, inquilino o ambos.");
  return profile;
}

function normalizeChannels(value) {
  const input = value === undefined ? [] : Array.isArray(value) ? value : [value];
  const channels = [
    ...new Set(input.map((channel) => text(channel, 20).toLowerCase()).filter(Boolean)),
  ];
  if (channels.some((channel) => !CHANNELS.includes(channel)))
    throw fail("Los canales de envío no son válidos.");
  return channels;
}

function providerFor(config, channel) {
  return channel === "email" ? config.smtp : config[channel];
}

function whatsappTemplate(config) {
  return text(config.whatsapp?.contentSid || config.whatsapp?.templateId, 80);
}

function assertEmailVerificationReady(config) {
  if (!config.smtp.enabled)
    throw fail(
      "Habilitá el envío de email en Proveedores de comunicación: la activación exige verificar el email.",
      503,
    );
}

function assertChannelsReady(channels, config, email = "") {
  if (!channels.length) throw fail("Seleccioná al menos un canal para enviar la invitación.");
  if (channels.includes("email") && !validEmail(normalizarEmail(email)))
    throw fail("Indicá un email válido para la invitación.");
  for (const channel of channels)
    if (!providerFor(config, channel)?.enabled)
      throw fail(
        `El canal ${CHANNEL_LABELS[channel]} no está habilitado. Configuralo en Proveedores de comunicación.`,
      );
  if (channels.includes("whatsapp") && !whatsappTemplate(config))
    throw fail("WhatsApp requiere una plantilla aprobada configurada en el proveedor.");
}

export function normalizePhoneDestination(value) {
  const raw = text(value, 30);
  if (/^\+\d{8,15}$/.test(raw)) return raw;
  const digits = raw.replace(/\D/g, "");
  if (/^34\d{9}$/.test(digits)) return `+${digits}`;
  if (/^[6-9]\d{8}$/.test(digits)) return `+34${digits}`;
  return "";
}

function maskEmail(value) {
  const [user = "", domain = ""] = text(value, 254).split("@");
  if (!domain) return "***";
  return `${user.slice(0, 2)}${"*".repeat(Math.max(1, user.length - 2))}@${domain}`;
}

function maskPhone(value) {
  const destination = normalizePhoneDestination(value);
  const digits = destination.replace(/\D/g, "");
  if (digits.length < 7) return "***";
  return `${destination.slice(0, 3)} *** ** ${digits.slice(-2)}`;
}

function supportLine(settings) {
  return [text(settings.emailContacto, 120), text(settings.telefonoContacto, 40)]
    .filter(Boolean)
    .join(" · ");
}

const USERNAME_PATTERN = /^[\p{L}\p{N}._-]{2,60}$/u;

function cleanUsernameBase(value) {
  return text(value, 80)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}._-]/gu, "")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 60);
}

function usernameTaken(name, exceptUserId = "") {
  const row = exceptUserId
    ? db
        .prepare("SELECT id FROM users WHERE LOWER(usuario)=LOWER(?) AND id<>?")
        .get(name, exceptUserId)
    : db.prepare("SELECT id FROM users WHERE LOWER(usuario)=LOWER(?)").get(name);
  return !!row;
}

export function suggestUsername({ email = "", nombre = "", apellido = "" } = {}) {
  const fromEmail = cleanUsernameBase(normalizarEmail(email).split("@")[0]);
  const fromName = cleanUsernameBase(`${text(nombre, 60)}.${text(apellido, 80)}`);
  let base = fromEmail.length >= 2 ? fromEmail : fromName;
  if (base.length < 2) base = "vecino";
  for (let index = 1; index <= 999; index += 1) {
    const candidate = (index === 1 ? base : `${base}-${index}`).slice(0, 60);
    if (!usernameTaken(candidate)) return candidate;
  }
  return `${base}-${crypto.randomInt(1000, 9999)}`.slice(0, 60);
}

function normalizeUsername(value) {
  const name = text(value, 60);
  if (!name) return "";
  if (!USERNAME_PATTERN.test(name))
    throw fail(
      "El nombre de usuario debe tener entre 2 y 60 caracteres: letras, números, punto, guion o guion bajo.",
    );
  if (uniqueValue("usuario") && usernameTaken(name))
    throw fail("Ese nombre de usuario ya existe. Elegí otro.");
  return name;
}

function normalizePerson(
  input = {},
  { requireAddress = true, requirePhone = true, requireDocument = true } = {},
) {
  const documentType = text(input.documentType || "DNI", 10).toUpperCase() || "DNI";
  const person = {
    nombre: text(input.nombre || input.name, 60),
    apellido: text(input.apellido || input.surname, 80),
    documentType,
    documento: normalizeIdentityDocument(input.documento || input.dni || input.documentId || ""),
    email: normalizarEmail(input.email),
    telefono: text(input.telefono || input.phone, 30),
    direccion: text(input.direccion || input.address, 200),
    localidad: text(input.localidad || input.city, 100),
    provincia: text(input.provincia || input.province, 100),
    codigoPostal: text(input.codigoPostal || input.postalCode, 5),
    usuario: text(input.usuario || input.username, 60),
  };
  if (!person.nombre || !person.apellido)
    throw fail("Indicá el nombre y los apellidos de la persona.");
  if (!validEmail(person.email)) throw fail("Indicá un email válido para la invitación.");
  let phoneDigits = person.telefono.replace(/\D/g, "");
  if (/^34\d{9}$/.test(phoneDigits)) phoneDigits = phoneDigits.slice(2);
  if (!/^[6-9]\d{8}$/.test(phoneDigits)) {
    if (requirePhone || phoneDigits)
      throw fail("El teléfono debe tener 9 dígitos y comenzar por 6, 7, 8 o 9.");
    phoneDigits = "";
  }
  person.telefono = phoneDigits;
  if (person.codigoPostal && !/^\d{5}$/.test(person.codigoPostal))
    throw fail("El código postal debe tener 5 dígitos.");
  // El documento puede quedar vacío si la invitación lo pide al activar.
  if (person.documento || requireDocument) {
    const documentError = identityDocumentError(person.documento, person.documentType);
    if (documentError) throw fail(documentError);
  }
  if (requireAddress && !person.direccion) throw fail("Indicá la dirección de la persona.");
  return person;
}

function parsePropertyIds(owner) {
  try {
    const parsed = JSON.parse(owner?.propertyIds || "[]");
    return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
  } catch {
    return [];
  }
}

function propertiesByIds(ids) {
  return [...new Set(ids)]
    .map((id) => db.prepare("SELECT * FROM properties WHERE id=?").get(id))
    .filter(Boolean);
}

function idList(value) {
  if (value === undefined || value === null || value === "") return [];
  return (Array.isArray(value) ? value : [value]).map((id) => text(id, 80)).filter(Boolean);
}

function propertyRowsFor(actor, data, profile) {
  const ids = [
    ...new Set([
      ...idList(data.propertyIds),
      ...idList(data.propertyId),
      ...idList(data.ownerPropertyIds),
      ...idList(data.tenantPropertyId),
    ]),
  ];
  if (!ids.length) throw fail("Seleccioná el inmueble al que pertenece la persona.");
  if (profile === "inquilino" && ids.length > 1)
    throw fail("Un inquilino vive en un solo inmueble. Elegí uno solo.");
  return ids.map((id) => {
    const property = db.prepare("SELECT * FROM properties WHERE id=?").get(id);
    if (!property) throw fail("El inmueble seleccionado no existe.", 404);
    if (!allowed(actor, "property:read", property.id))
      throw fail("No tienes permiso para ese inmueble.", 403);
    return property;
  });
}

// Devuelve el primer propietario del inmueble que exista de verdad: una ficha
// borrada puede seguir en ownerIds y romper el alta del inquilino.
function firstPropertyOwnerId(property) {
  let ids = [];
  try {
    const parsed = JSON.parse(property.ownerIds || "[]");
    ids = Array.isArray(parsed) ? parsed.filter(Boolean) : [];
  } catch {
    ids = [];
  }
  for (const id of ids) if (db.prepare("SELECT id FROM owners WHERE id=?").get(id)) return id;
  return "";
}

function assertFichaLinks(user, document) {
  const owners = db.prepare("SELECT id,dni FROM owners WHERE userId=?").all(user.id);
  const tenants = db.prepare("SELECT id,documentId FROM tenants WHERE userId=?").all(user.id);
  // Sin documento no hay nada que comparar: lo completa la persona al activar.
  if (document) {
    for (const owner of owners) {
      const saved = text(owner.dni, 20).toUpperCase();
      if (saved && saved !== document)
        throw fail(
          "La cuenta ya está vinculada a una ficha de propietario con otro documento.",
          409,
        );
    }
    for (const tenant of tenants) {
      const saved = text(tenant.documentId, 20).toUpperCase();
      if (saved && saved !== document)
        throw fail("La cuenta ya está vinculada a una ficha de inquilino con otro documento.", 409);
    }
  }
  return { ownerId: owners[0]?.id || "" };
}

// Campos que la persona completa al activar la cuenta: no se le exigen al que
// crea la invitación. Si el requisito está desmarcado, sí se exigen acá.
function deferredFichaFields(requirements = {}, entity = "owner") {
  const fields = [];
  if (requirements.documento) fields.push(entity === "tenant" ? "documentId" : "dni");
  if (requirements.telefono) fields.push("phone");
  if (requirements.direccion) fields.push("address");
  if (requirements.localidad) fields.push("city");
  return fields;
}

// La invitación reutiliza a la persona que ya existe: se busca la cuenta por
// los campos configurados como únicos y por la ficha vinculada al documento.
function linkedUserForDocument(document) {
  if (!document) return null;
  for (const [table, column] of [
    ["owners", "dni"],
    ["tenants", "documentId"],
  ]) {
    const row = db
      .prepare(`SELECT userId FROM ${table} WHERE UPPER(${column})=UPPER(?) AND userId<>''`)
      .get(document);
    if (!row) continue;
    const user = db.prepare("SELECT * FROM users WHERE id=?").get(row.userId);
    if (user) return user;
  }
  return null;
}

function findInvitedUser(person) {
  if (uniqueValue("email")) {
    const byEmail = db.prepare("SELECT * FROM users WHERE LOWER(email)=?").get(person.email);
    if (byEmail) return byEmail;
  }
  const byFicha = linkedUserForDocument(person.documento);
  if (byFicha) return byFicha;
  if (uniqueValue("usuario") && person.usuario)
    return db.prepare("SELECT * FROM users WHERE LOWER(usuario)=LOWER(?)").get(person.usuario);
  return null;
}

// El teléfono del mismo invitado no es un duplicado: se compara con la cuenta
// y las fichas que la invitación va a actualizar.
function assertContactNotTaken(person, existingUser = null) {
  const email = normalizarEmail(person.email);
  const document = text(person.documento, 20).toUpperCase();
  const phone = text(person.telefono, 30);
  if (!phone) return;
  const accountWithPhone = db.prepare("SELECT id,email FROM users WHERE phone=?").get(phone);
  const ownerWithPhone = db.prepare("SELECT id,dni,userId FROM owners WHERE phone=?").get(phone);
  const tenantWithPhone = db
    .prepare("SELECT id,documentId,userId FROM tenants WHERE phone=?")
    .get(phone);
  const otherAccount =
    accountWithPhone &&
    accountWithPhone.id !== existingUser?.id &&
    normalizarEmail(accountWithPhone.email) !== email;
  const otherOwner =
    ownerWithPhone &&
    ownerWithPhone.userId !== existingUser?.id &&
    text(ownerWithPhone.dni, 20).toUpperCase() !== document;
  const otherTenant =
    tenantWithPhone &&
    tenantWithPhone.userId !== existingUser?.id &&
    text(tenantWithPhone.documentId, 20).toUpperCase() !== document;
  if (otherAccount || otherOwner || otherTenant)
    throw fail("Ese teléfono móvil ya está asociado a otra persona.", 409);
}

// Una cuenta con contraseña ya es la identidad de la persona. Con user:invite
// solo se actualizan sus fichas: cambiar el email, el usuario u otro dato de la
// cuenta exige admin:users y evita que una invitación se apropie de otra cuenta.
function canUpdateAccount(actor, user) {
  return !user?.passwordHash || allowed(actor, "admin:users", user.id);
}

function updateInvitedUser(existing, person, actor = null) {
  if (!canUpdateAccount(actor, existing)) return existing;
  if (person.email && uniqueValue("email")) {
    const other = db
      .prepare("SELECT id FROM users WHERE LOWER(email)=? AND id<>?")
      .get(person.email, existing.id);
    if (other) throw fail("Ese email pertenece a otra cuenta. Elegí otro.", 409);
  }
  const nextUsuario = text(existing.usuario, 60)
    ? ""
    : normalizeUsername(person.usuario) || suggestUsername(person);
  db.prepare(
    `UPDATE users SET
       nombre = COALESCE(NULLIF(?, ''), nombre),
       apellido = COALESCE(NULLIF(?, ''), apellido),
       usuario = CASE WHEN TRIM(usuario)='' THEN ? ELSE usuario END,
       email = COALESCE(NULLIF(?, ''), email),
       phone = COALESCE(NULLIF(?, ''), phone),
       address = COALESCE(NULLIF(?, ''), address),
       province = COALESCE(NULLIF(?, ''), province),
       city = COALESCE(NULLIF(?, ''), city),
       postalCode = COALESCE(NULLIF(?, ''), postalCode)
     WHERE id=?`,
  ).run(
    person.nombre,
    person.apellido,
    nextUsuario,
    person.email,
    person.telefono,
    person.direccion,
    person.provincia,
    person.localidad,
    person.codigoPostal,
    existing.id,
  );
}

function findOrCreateInvitedUser(person, actor = null) {
  const existing = findInvitedUser(person);
  if (existing) {
    if (!existing.activo) throw fail("La cuenta asociada a ese email está desactivada.", 409);
    if (existing.ssoProvider)
      throw fail("Ese email pertenece a una cuenta con acceso externo. No se puede invitar.", 409);
    if (existing.rol !== "user")
      throw fail("Ese email pertenece a una cuenta de administración.", 409);
    assertFichaLinks(existing, person.documento);
    updateInvitedUser(existing, person, actor);
    return db.prepare("SELECT * FROM users WHERE id=?").get(existing.id);
  }
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users
      (id,nombre,apellido,usuario,email,phone,address,province,city,postalCode,rol,activo,passwordHash)
     VALUES (?,?,?,?,?,?,?,?,?,?,'user',1,'')`,
  ).run(
    id,
    person.nombre,
    person.apellido,
    normalizeUsername(person.usuario) || suggestUsername(person),
    person.email,
    person.telefono,
    person.direccion,
    person.provincia,
    person.localidad,
    person.codigoPostal,
  );
  return db.prepare("SELECT * FROM users WHERE id=?").get(id);
}

function createOwnerRecord(actor, person, properties, user, requirements) {
  const payload = {
    name: person.nombre,
    surname: person.apellido,
    documentType: person.documentType,
    dni: person.documento,
    email: person.email,
    phone: person.telefono,
    address: person.direccion,
    city: person.localidad,
    province: person.provincia,
    postalCode: person.codigoPostal,
    isMember: false,
    propertyIds: properties.map((property) => property.id),
    documents: {},
  };
  const error =
    entityRequiredError("owner", payload, deferredFichaFields(requirements, "owner")) ||
    (payload.dni ? identityDocumentError(payload.dni, payload.documentType) : null);
  if (error) throw fail(error);
  for (const property of properties)
    if (!allowed(actor, "owner:create", property.id))
      throw fail("No tienes permiso para crear propietarios en ese inmueble.", 403);
  const missing = missingRequiredDocuments(actor, "owner", {}, [], [], listRoles());
  if (missing.length) throw fail(`Faltan documentos obligatorios: ${missing.join(", ")}.`, 409);
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO owners
      (id,name,surname,documentType,dni,isMember,communityId,communityName,phone,otherPhone,email,
       phoneVerified,phoneVerifiedAt,emailVerified,emailVerifiedAt,address,province,city,postalCode,
       iban,currency,votingRights,legalRepresentative,notificationPreference,notes,documents,userId)
     VALUES (?,?,?,?,?,0,'','',?,'',?,0,'',0,'',?,?,?,?,'','EUR','active','','email','','{}',?)`,
  ).run(
    id,
    payload.name,
    payload.surname,
    payload.documentType,
    payload.dni.toUpperCase(),
    payload.phone,
    payload.email,
    payload.address,
    payload.province,
    payload.city,
    payload.postalCode,
    user.id,
  );
  for (const property of properties) applyOwnerPropertyLink(id, property.id);
  return db.prepare("SELECT * FROM owners WHERE id=?").get(id);
}

// La invitación actualiza los datos de la ficha existente con los valores no
// vacíos que envió la administración; nunca borra un dato por venir vacío.
function updateOwnerFromPerson(owner, person) {
  db.prepare(
    `UPDATE owners SET
       name = COALESCE(NULLIF(?, ''), name),
       surname = COALESCE(NULLIF(?, ''), surname),
       documentType = CASE WHEN TRIM(dni)='' THEN ? ELSE documentType END,
       dni = CASE WHEN TRIM(dni)='' THEN ? ELSE dni END,
       email = COALESCE(NULLIF(?, ''), email),
       phone = COALESCE(NULLIF(?, ''), phone),
       address = COALESCE(NULLIF(?, ''), address),
       province = COALESCE(NULLIF(?, ''), province),
       city = COALESCE(NULLIF(?, ''), city),
       postalCode = COALESCE(NULLIF(?, ''), postalCode)
     WHERE id=?`,
  ).run(
    person.nombre,
    person.apellido,
    person.documentType,
    text(person.documento, 20).toUpperCase(),
    person.email,
    person.telefono,
    person.direccion,
    person.provincia,
    person.localidad,
    person.codigoPostal,
    owner.id,
  );
  return db.prepare("SELECT * FROM owners WHERE id=?").get(owner.id);
}

function claimOwner(owner, user) {
  if (owner.userId && owner.userId !== user.id)
    throw fail("La ficha de propietario ya está vinculada a otra cuenta.", 409);
  if (!owner.userId)
    db.prepare("UPDATE owners SET userId=? WHERE id=? AND userId=''").run(user.id, owner.id);
  return db.prepare("SELECT * FROM owners WHERE id=?").get(owner.id);
}

// La ficha de propietario se busca por documento. Si la invitación no trae
// documento, se busca por la cuenta para no duplicar la ficha al reinvitar.
function findOwnerForPerson(person, user) {
  const byDocument = person.documento
    ? db
        .prepare(
          "SELECT * FROM owners WHERE UPPER(dni)=UPPER(?) ORDER BY (userId=?) DESC, rowid LIMIT 1",
        )
        .get(person.documento, user.id)
    : null;
  if (byDocument) return byDocument;
  const blank = db.prepare("SELECT * FROM owners WHERE userId=? AND TRIM(dni)=''").get(user.id);
  if (!blank || !person.documento) return blank || null;
  // Llegó el documento que faltaba: se completa la ficha en lugar de duplicarla.
  db.prepare("UPDATE owners SET dni=?, documentType=? WHERE id=?").run(
    person.documento.toUpperCase(),
    person.documentType,
    blank.id,
  );
  return db.prepare("SELECT * FROM owners WHERE id=?").get(blank.id);
}

function findOrCreateOwner(actor, person, properties, user, requirements) {
  const owner = findOwnerForPerson(person, user);
  if (!owner) return createOwnerRecord(actor, person, properties, user, requirements);
  if (!canReadOwner(actor, owner.id))
    throw fail("No tienes permiso para ver esa ficha de propietario.", 403);
  assertInvitePermission(actor, owner.id);
  if (owner.userId && owner.userId !== user.id)
    throw fail("La ficha de propietario ya está vinculada a otra cuenta.", 409);
  const current = parsePropertyIds(owner);
  const newProperties = properties.filter((property) => !current.includes(property.id));
  if (newProperties.length) {
    if (!allowed(actor, "owner:manage", owner.id))
      throw fail("No tienes permiso para añadir inmuebles a esa ficha de propietario.", 403);
    for (const property of newProperties) applyOwnerPropertyLink(owner.id, property.id);
  }
  const updated = updateOwnerFromPerson(owner, person);
  return claimOwner(updated, user);
}

function activeTenantElsewhere(user, propertyId, document) {
  const byUser = db
    .prepare("SELECT * FROM tenants WHERE userId=?")
    .all(user.id)
    .filter((tenant) => tenant.propertyId !== propertyId && isTenantContractActive(tenant));
  if (byUser.length)
    return "La cuenta ya está vinculada a un inmueble distinto. Un inquilino no puede estar en dos inmuebles.";
  const byDocument = document
    ? db
        .prepare("SELECT * FROM tenants WHERE UPPER(documentId)=UPPER(?)")
        .all(document)
        .filter((tenant) => tenant.propertyId !== propertyId && isTenantContractActive(tenant))
    : [];
  if (byDocument.length)
    return "Ese documento ya tiene un contrato de inquilino activo en otro inmueble. Finalizá el contrato anterior antes de invitar de nuevo.";
  return "";
}

// Igual que en propietarios: sin documento se busca por la cuenta en ese inmueble.
function findTenantForPerson(person, property, user) {
  const byDocument = person.documento
    ? db
        .prepare("SELECT * FROM tenants WHERE propertyId=? AND UPPER(documentId)=UPPER(?)")
        .get(property.id, person.documento)
    : null;
  if (byDocument) return byDocument;
  const blank = db
    .prepare("SELECT * FROM tenants WHERE propertyId=? AND userId=? AND TRIM(documentId)=''")
    .get(property.id, user.id);
  if (!blank || !person.documento) return blank || null;
  db.prepare("UPDATE tenants SET documentId=?, documentType=? WHERE id=?").run(
    person.documento.toUpperCase(),
    person.documentType,
    blank.id,
  );
  return db.prepare("SELECT * FROM tenants WHERE id=?").get(blank.id);
}

function findOrCreateTenant(actor, person, property, user, contract = {}, requirements) {
  const existing = findTenantForPerson(person, property, user);
  if (existing) {
    if (!canReadTenant(actor, existing.id))
      throw fail("No tienes permiso para ver esa ficha de inquilino.", 403);
    assertInvitePermission(actor, existing.id);
    if (existing.userId && existing.userId !== user.id)
      throw fail("La ficha de inquilino ya está vinculada a otra cuenta.", 409);
    const elsewhere = activeTenantElsewhere(user, property.id, person.documento);
    if (elsewhere) throw fail(elsewhere, 409);
    db.prepare(
      `UPDATE tenants SET
         name = COALESCE(NULLIF(?, ''), name),
         surname = COALESCE(NULLIF(?, ''), surname),
         documentType = CASE WHEN TRIM(documentId)='' THEN ? ELSE documentType END,
         documentId = CASE WHEN TRIM(documentId)='' THEN ? ELSE documentId END,
         email = COALESCE(NULLIF(?, ''), email),
         phone = COALESCE(NULLIF(?, ''), phone),
         address = COALESCE(NULLIF(?, ''), address),
         province = COALESCE(NULLIF(?, ''), province),
         city = COALESCE(NULLIF(?, ''), city),
         postalCode = COALESCE(NULLIF(?, ''), postalCode),
         userId = CASE WHEN TRIM(userId)='' THEN ? ELSE userId END
       WHERE id=?`,
    ).run(
      person.nombre,
      person.apellido,
      person.documentType,
      text(person.documento, 20).toUpperCase(),
      person.email,
      person.telefono,
      person.direccion,
      person.provincia,
      person.localidad,
      person.codigoPostal,
      user.id,
      existing.id,
    );
    return db.prepare("SELECT * FROM tenants WHERE id=?").get(existing.id);
  }
  if (!allowed(actor, "tenant:create", property.id))
    throw fail("No tienes permiso para crear inquilinos en ese inmueble.", 403);
  // Se lee de nuevo el inmueble: en el perfil ambos el propietario recién
  // creado ya quedó vinculado, y una ficha borrada puede seguir en ownerIds.
  const linked = db.prepare("SELECT * FROM properties WHERE id=?").get(property.id) || property;
  const ownerId = firstPropertyOwnerId(linked);
  if (!ownerId)
    throw fail(
      "El inmueble no tiene un propietario titular. Asigná primero el propietario y volvé a intentar.",
      409,
    );
  const elsewhere = activeTenantElsewhere(user, property.id, person.documento);
  if (elsewhere) throw fail(elsewhere, 409);
  const data = {
    propertyId: property.id,
    ownerId,
    name: person.nombre,
    surname: person.apellido,
    documentType: person.documentType,
    documentId: person.documento,
    phone: person.telefono,
    email: person.email,
    address: person.direccion,
    province: person.provincia,
    city: person.localidad,
    postalCode: person.codigoPostal,
    contractStart: text(contract.contractStart || contract.inicio, 10),
    contractEnd: text(contract.contractEnd || contract.fin, 10),
    authorizations: [],
    notificationPreference: "email",
    currency: "EUR",
    userId: user.id,
  };
  const error = entityRequiredError("tenant", data, deferredFichaFields(requirements, "tenant"));
  if (error) throw fail(error);
  const missing = missingRequiredDocuments(actor, "tenant", {}, [], [], listRoles());
  if (missing.length) throw fail(`Faltan documentos obligatorios: ${missing.join(", ")}.`, 409);
  const id = crypto.randomUUID();
  upsertTenant(data, id);
  return db.prepare("SELECT * FROM tenants WHERE id=?").get(id);
}

function invitationContext(invitation) {
  const owner = invitation.ownerId
    ? db.prepare("SELECT * FROM owners WHERE id=?").get(invitation.ownerId)
    : null;
  const tenant = invitation.tenantId
    ? db.prepare("SELECT * FROM tenants WHERE id=?").get(invitation.tenantId)
    : null;
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(invitation.userId);
  const tenantProperty = tenant?.propertyId
    ? db.prepare("SELECT * FROM properties WHERE id=?").get(tenant.propertyId)
    : null;
  const ownerProperty = owner
    ? db
        .prepare("SELECT * FROM properties WHERE id=?")
        .get(parsePropertyIds(owner)[0] || owner.propertyId || "")
    : null;
  const ownerCommunity = ownerProperty
    ? db.prepare("SELECT name FROM communities WHERE id=?").get(ownerProperty.communityId)?.name
    : "";
  const tenantCommunity = tenantProperty
    ? db.prepare("SELECT name FROM communities WHERE id=?").get(tenantProperty.communityId)?.name
    : "";
  const propertyLabel = tenantProperty
    ? tenantProperty.plot || tenantProperty.address || ""
    : ownerProperty
      ? ownerProperty.plot || ownerProperty.address || ""
      : "";
  return {
    owner,
    tenant,
    user,
    communityName: tenantCommunity || ownerCommunity || owner?.communityName || "",
    propertyLabel,
    profile: owner && tenant ? "ambos" : tenant ? "inquilino" : "propietario",
  };
}

function canManageInvitation(actor, invitation) {
  const fichas = [];
  if (invitation.ownerId) fichas.push(canInvite(actor, invitation.ownerId));
  if (invitation.tenantId) fichas.push(canInvite(actor, invitation.tenantId));
  // Una invitación "ambos" cruza dos fichas: hay que poder gestionar las dos
  // para no exponer datos de una comunidad que el actor no administra.
  return fichas.length ? fichas.every(Boolean) : canInvite(actor);
}

function publicInvitationRow(row) {
  const context = invitationContext(row);
  let channels = [];
  try {
    channels = JSON.parse(row.channels || "[]");
  } catch {
    channels = [];
  }
  return {
    id: row.id,
    userId: row.userId,
    ownerId: row.ownerId,
    tenantId: row.tenantId,
    email: row.email,
    phone: row.phone,
    usuario: context.user?.usuario || "",
    channels,
    state: STATE_LIST.includes(row.state) ? row.state : "failed",
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    sentAt: row.sentAt,
    usedAt: row.usedAt,
    revokedAt: row.revokedAt,
    error: row.error,
    perfil: context.profile,
    nombre: `${context.owner?.name || context.tenant?.name || context.user?.nombre || ""} ${
      context.owner?.surname || context.tenant?.surname || context.user?.apellido || ""
    }`.trim(),
    comunidad: context.communityName,
    inmueble: context.propertyLabel,
  };
}

function activeInvitationByToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    throw fail(INVITATION_GENERIC_ERROR, 410);
  const row = db.prepare("SELECT * FROM user_invitations WHERE tokenHash=?").get(digest(token));
  if (!row || !ACTIVE_STATES.includes(row.state) || Number(row.expiresAt) <= Date.now()) {
    if (row && ACTIVE_STATES.includes(row.state))
      db.prepare(
        "UPDATE user_invitations SET state='expired' WHERE id=? AND state IN ('pending','sending','sent')",
      ).run(row.id);
    throw fail(INVITATION_GENERIC_ERROR, 410);
  }
  return row;
}

function newInvitationToken() {
  const token = crypto.randomBytes(32).toString("hex");
  return { token, tokenHash: digest(token) };
}

function invitationLink(token) {
  const url = publicAppUrl();
  url.hash = `activar=${token}`;
  return url.href;
}

function queueInvitationMail(invitationId, payload) {
  db.prepare(
    "INSERT INTO user_invitation_mail(id,invitationId,payload,createdAt) VALUES (?,?,?,?)",
  ).run(crypto.randomUUID(), invitationId, seal(JSON.stringify(payload)), Date.now());
}

function purgeExpiredInvitations(now = Date.now()) {
  db.prepare(
    "UPDATE user_invitations SET state='expired' WHERE state IN ('pending','sending','sent') AND expiresAt<=?",
  ).run(now);
  db.prepare(
    `DELETE FROM user_invitation_mail WHERE invitationId IN (
       SELECT id FROM user_invitations WHERE state IN ('expired','revoked','used','failed')
     )`,
  ).run();
}

export function revokeInvitationsForUser(userId, reason = "La cuenta se modificó.") {
  if (!userId) return 0;
  const now = nowIso();
  const revoked = db
    .prepare(
      `UPDATE user_invitations SET state='revoked',revokedAt=?,error=?
       WHERE userId=? AND state IN ('pending','sending','sent')`,
    )
    .run(now, text(reason, 300), userId);
  db.prepare(
    "DELETE FROM user_invitation_mail WHERE invitationId IN (SELECT id FROM user_invitations WHERE userId=? AND state='revoked')",
  ).run(userId);
  return revoked.changes;
}

function assertResendAllowed(userId) {
  const now = Date.now();
  const latest = db
    .prepare(
      "SELECT createdAt FROM user_invitations WHERE userId=? ORDER BY createdAt DESC LIMIT 1",
    )
    .get(userId);
  if (latest && now - Date.parse(latest.createdAt) < RESEND_COOLDOWN_MS)
    throw fail(
      `Esperá ${Math.ceil((RESEND_COOLDOWN_MS - (now - Date.parse(latest.createdAt))) / 1000)} segundos antes de reenviar la invitación.`,
      429,
    );
  const since = new Date(now);
  since.setUTCHours(0, 0, 0, 0);
  const count = db
    .prepare("SELECT COUNT(*) AS total FROM user_invitations WHERE userId=? AND createdAt>=?")
    .get(userId, since.toISOString()).total;
  if (count >= RESEND_DAILY_LIMIT)
    throw fail("Se alcanzó el máximo de invitaciones diarias para esa cuenta.", 429);
}

// Un canal solo se ofrece si está habilitado y además tiene la configuración
// completa que exige el envío. Evita ofrecer SMS/WhatsApp a medio configurar.
function channelReady(config, channel) {
  if (channel === "email") {
    const smtp = config.smtp || {};
    return (
      !!smtp.enabled && !!smtp.host && !!smtp.user && !!smtp.password && emailAddress(smtp.from)
    );
  }
  const provider = config[channel] || {};
  if (!provider.enabled || !provider.token) return false;
  if (provider.provider === "twilio")
    return /^AC[a-f0-9]{32}$/i.test(provider.accountSid || "") && phoneNumber(provider.from);
  if (channel === "whatsapp") return /^\d{8,15}$/.test(provider.from || "");
  return /^[a-zA-Z0-9 -]{2,11}$/.test(provider.from || "");
}

export function availableChannels() {
  const config = providers(false);
  return {
    email: channelReady(config, "email"),
    sms: channelReady(config, "sms"),
    whatsapp: channelReady(config, "whatsapp") && !!whatsappTemplate(config),
  };
}

/**
 * Datos de la ficha existente. Los valores no vacíos del formulario actualizan
 * la ficha; el documento solo se completa si la ficha no lo tenía.
 */
function personFromFicha({ owner, tenant, payload = {} }) {
  const source = owner
    ? {
        nombre: owner.name,
        apellido: owner.surname,
        documentType: owner.documentType,
        documento: owner.dni,
        email: owner.email,
        telefono: owner.phone,
        direccion: owner.address,
        provincia: owner.province,
        localidad: owner.city,
        codigoPostal: owner.postalCode,
      }
    : {
        nombre: tenant.name,
        apellido: tenant.surname,
        documentType: tenant.documentType,
        documento: tenant.documentId,
        email: tenant.email,
        telefono: tenant.phone,
        direccion: tenant.address,
        provincia: tenant.province,
        localidad: tenant.city,
        codigoPostal: tenant.postalCode,
      };
  if (!source.documento && !text(payload.documento || payload.dni || payload.documentId, 20))
    throw fail("La ficha no tiene documento de identidad. Completala antes de invitar.", 409);
  if (owner && tenant) {
    if (normalizeIdentityDocument(owner.dni) !== normalizeIdentityDocument(tenant.documentId))
      throw fail("La ficha de propietario y la de inquilino tienen documentos distintos.", 409);
    if (
      normalizarEmail(owner.email) &&
      normalizarEmail(tenant.email) &&
      normalizarEmail(owner.email) !== normalizarEmail(tenant.email)
    )
      throw fail("La ficha de propietario y la de inquilino tienen emails distintos.", 409);
  }
  const merged = { ...source };
  for (const [key, value] of Object.entries(payload || {})) {
    const incoming = text(value, key === "direccion" ? 200 : 254);
    if (!incoming) continue;
    // El documento identifica la ficha: no se cambia por el de otra persona.
    if (key === "documento") {
      if (!merged.documento) merged.documento = incoming;
      continue;
    }
    merged[key] = incoming;
  }
  return normalizePerson(merged, { requireAddress: false });
}

function resolveFichaContext(actor, data) {
  const owner = data.ownerId
    ? db.prepare("SELECT * FROM owners WHERE id=?").get(data.ownerId)
    : null;
  const tenant = data.tenantId
    ? db.prepare("SELECT * FROM tenants WHERE id=?").get(data.tenantId)
    : null;
  if (data.ownerId && !owner) throw fail("La ficha de propietario no existe.", 404);
  if (data.tenantId && !tenant) throw fail("La ficha de inquilino no existe.", 404);
  if (!owner && !tenant) return null;
  if (owner && !canReadOwner(actor, owner.id))
    throw fail("No tienes permiso para ver esa ficha de propietario.", 403);
  if (tenant && !canReadTenant(actor, tenant.id))
    throw fail("No tienes permiso para ver esa ficha de inquilino.", 403);
  assertInvitePermission(actor, owner?.id || tenant?.id);
  const person = personFromFicha({ owner, tenant, payload: data.persona || data.person || {} });
  const tenantProperty = tenant
    ? db.prepare("SELECT * FROM properties WHERE id=?").get(tenant.propertyId)
    : null;
  if (tenant && !tenantProperty) throw fail("El inmueble del inquilino ya no existe.", 409);
  const ownerProperties = owner ? propertiesByIds(parsePropertyIds(owner)) : [];
  const properties = owner
    ? [...ownerProperties, tenantProperty].filter(
        (property, index, list) =>
          property && list.findIndex((item) => item?.id === property.id) === index,
      )
    : [tenantProperty];
  if (!properties.length)
    throw fail(
      "La ficha de propietario no tiene inmuebles vinculados. Agregá uno antes de invitar.",
      409,
    );
  return {
    owner,
    tenant,
    person,
    properties,
    ownerPropertyIds: ownerProperties.map((property) => property.id),
    tenantPropertyId: tenantProperty?.id || "",
    profile: owner && tenant ? "ambos" : tenant ? "inquilino" : "propietario",
    communityId: tenantProperty?.communityId || properties[0]?.communityId || "",
  };
}

export {
  normalizePerson as normalizeInvitationPerson,
  normalizeProfile as normalizeInvitationProfile,
  normalizeChannels as normalizeInvitationChannels,
};

export function createInvitation({ actor, data = {}, req }) {
  assertInvitePermission(actor);
  const ficha = resolveFichaContext(actor, data);
  const profile = ficha ? ficha.profile : normalizeProfile(data.perfil || data.profile);
  const channels = normalizeChannels(data.canales ?? data.channels);
  const config = providers(false);
  const requirements = invitationRequirements(data.requisitos || data.requirements);
  const person = ficha
    ? ficha.person
    : normalizePerson(data.persona || data.person || data, {
        // Si la persona completa el dato al activar, no se exige ahora.
        requireAddress: !requirements.direccion,
        requirePhone: channels.some((channel) => channel !== "email"),
        requireDocument: !requirements.documento,
      });
  const properties = ficha ? ficha.properties : propertyRowsFor(actor, data, profile);
  // La cuenta existente se actualiza con los datos de la invitación. Si ya
  // tiene contraseña, no hace falta otro enlace de activación.
  const invitedAccount = findInvitedUser(person);
  if (!ficha) assertContactNotTaken(person, invitedAccount);
  const accountActive = !!invitedAccount?.passwordHash;
  if (requirements.verificacionTelefono) requirements.telefono = true;
  if (!accountActive) {
    assertEmailVerificationReady(config);
    assertChannelsReady(channels, config, person.email);
    if (
      channels.some((channel) => channel !== "email") &&
      !normalizePhoneDestination(person.telefono)
    )
      throw fail(
        `El canal ${CHANNEL_LABELS[channels.find((c) => c !== "email")]} requiere un teléfono móvil válido.`,
      );
    if (requirements.verificacionTelefono && !normalizePhoneDestination(person.telefono))
      throw fail("Para exigir la verificación por SMS, indicá el teléfono móvil de la persona.");
  }
  const hours = invitationHours();
  const now = nowIso();
  const expiresAt = Date.now() + hours * 3600000;
  purgeExpiredInvitations();
  const requestedOwnerIds = idList(data.ownerPropertyIds).filter((id) =>
    properties.some((property) => property.id === id),
  );
  const ownerPropertyIds = ficha
    ? ficha.ownerPropertyIds
    : requestedOwnerIds.length
      ? requestedOwnerIds
      : profile === "propietario" || profile === "ambos"
        ? properties.map((property) => property.id)
        : [];
  const requestedTenantId = idList(data.tenantPropertyId)[0] || "";
  const tenantPropertyId = ficha
    ? ficha.tenantPropertyId
    : profile === "inquilino" || profile === "ambos"
      ? requestedTenantId || properties[0]?.id || ""
      : "";
  if (profile === "inquilino" || profile === "ambos") {
    if (!tenantPropertyId) throw fail("Seleccioná el inmueble del inquilino.");
    if (!properties.some((property) => property.id === tenantPropertyId))
      throw fail("El inmueble del inquilino no está entre los seleccionados.");
  }
  if ((profile === "propietario" || profile === "ambos") && !ownerPropertyIds.length)
    throw fail("Seleccioná al menos un inmueble del propietario.");
  const communityId =
    ficha?.communityId ||
    (tenantPropertyId
      ? properties.find((property) => property.id === tenantPropertyId)?.communityId
      : properties[0]?.communityId) ||
    "";
  let invitationId = "";
  let token = "";
  let user = null;
  db.exec("BEGIN IMMEDIATE");
  try {
    user = findOrCreateInvitedUser(person, actor);
    const owner =
      profile === "propietario" || profile === "ambos"
        ? findOrCreateOwner(
            actor,
            person,
            properties.filter((property) => ownerPropertyIds.includes(property.id)),
            user,
            requirements,
          )
        : null;
    const tenantProperty = ficha
      ? properties.find((property) => property.id === tenantPropertyId)
      : properties.find((property) => property.id === tenantPropertyId) || properties[0];
    const tenant =
      profile === "inquilino" || profile === "ambos"
        ? findOrCreateTenant(
            actor,
            person,
            tenantProperty,
            user,
            data.contrato || data.contract || {},
            requirements,
          )
        : null;
    if (accountActive) {
      // La persona ya puede entrar: se actualizan sus datos y fichas, pero no
      // se crea un enlace que no podría activar.
      revokeInvitationsForUser(
        user.id,
        "La persona ya tiene una cuenta activa; se actualizaron sus datos.",
      );
    } else {
      revokeInvitationsForUser(user.id, "Se generó una invitación nueva.");
      const issued = newInvitationToken();
      token = issued.token;
      invitationId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO user_invitations
          (id,userId,ownerId,tenantId,tokenHash,email,phone,channels,phoneRequired,state,expiresAt,createdAt,createdBy,communityId,batchId,requirements)
         VALUES (?,?,?,?,?,?,?,?,?, 'pending',?,?,?,?,?,?)`,
      ).run(
        invitationId,
        user.id,
        owner?.id || "",
        tenant?.id || "",
        issued.tokenHash,
        person.email,
        person.telefono,
        JSON.stringify(channels),
        requirements.verificacionTelefono ? 1 : 0,
        expiresAt,
        now,
        actor.id,
        communityId,
        text(data.batchId, 80),
        JSON.stringify(requirements),
      );
      queueInvitationMail(invitationId, {
        url: invitationLink(token),
        email: person.email,
        phone: person.telefono,
        usuario: user.usuario,
        channels,
        nombre: person.nombre,
        perfil: PROFILE_LABELS[profile],
        comunidad:
          db.prepare("SELECT name FROM communities WHERE id=?").get(communityId)?.name || "",
        inmueble:
          (tenantProperty || properties[0])?.plot ||
          (tenantProperty || properties[0])?.address ||
          "",
        horas: hours,
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (accountActive) {
    const cuentaActualizada = canUpdateAccount(actor, user);
    recordAudit({
      actor,
      action: "invitation.person-updated",
      resourceType: "user",
      resourceId: user.id,
      req,
      details: { perfil: profile, userId: user.id, communityId, cuentaActualizada },
    });
    return {
      actualizado: true,
      cuentaActualizada,
      invitation: null,
      userId: user.id,
      mensaje: cuentaActualizada
        ? "La persona ya tiene una cuenta activa. Se actualizaron sus datos y sus fichas; no se envió una invitación. Si olvidó su contraseña, puede usar la recuperación."
        : "La persona ya tiene una cuenta activa. Se actualizaron sus fichas; la cuenta no cambió porque modificar sus datos de acceso exige admin:users. Si olvidó su contraseña, puede usar la recuperación.",
    };
  }
  recordAudit({
    actor,
    action: "invitation.created",
    resourceType: "user-invitation",
    resourceId: invitationId,
    req,
    details: {
      perfil: profile,
      canales: channels,
      userId: user.id,
      communityId,
      batchId: text(data.batchId, 80),
    },
  });
  void processInvitationMail();
  const row = db.prepare("SELECT * FROM user_invitations WHERE id=?").get(invitationId);
  return { invitation: publicInvitationRow(row) };
}

export function listInvitations({ actor, query = {} }) {
  assertInvitePermission(actor);
  purgeExpiredInvitations();
  const search = text(query.search || query.busqueda, 120).toLowerCase();
  const state = text(query.state || query.estado, 20).toLowerCase();
  const rows = db
    .prepare("SELECT * FROM user_invitations ORDER BY createdAt DESC, id DESC LIMIT 2000")
    .all()
    .filter((row) => canManageInvitation(actor, row))
    .map(publicInvitationRow)
    .filter((row) => !state || row.state === state)
    .filter(
      (row) =>
        !search ||
        [row.nombre, row.usuario, row.email, row.comunidad, row.inmueble].some((value) =>
          String(value || "")
            .toLowerCase()
            .includes(search),
        ),
    );
  return { invitations: rows, total: rows.length, canales: availableChannels() };
}

export function resendInvitation({ actor, id, data = {}, req }) {
  assertInvitePermission(actor);
  const current = db.prepare("SELECT * FROM user_invitations WHERE id=?").get(id);
  if (!current) throw fail("Invitación no encontrada.", 404);
  if (!canManageInvitation(actor, current))
    throw fail("No tienes permiso sobre esa invitación.", 403);
  if (current.state === "used")
    throw fail("La invitación ya se usó. La cuenta ya está activa.", 409);
  if (current.state === "revoked")
    throw fail("La invitación está revocada. Creá una nueva desde el alta.", 409);
  const account = db
    .prepare("SELECT activo,passwordHash,ssoProvider FROM users WHERE id=?")
    .get(current.userId);
  if (!account || !account.activo || account.passwordHash || account.ssoProvider)
    throw fail(
      "La cuenta ya está activa o usa otro acceso. Si no recuerda la contraseña, usá la recuperación.",
      409,
    );
  let channels;
  try {
    channels = Array.isArray(current.channels)
      ? current.channels
      : JSON.parse(current.channels || "[]");
  } catch {
    channels = [];
  }
  channels = normalizeChannels(data.canales ?? data.channels ?? channels);
  const config = providers(false);
  assertEmailVerificationReady(config);
  assertChannelsReady(channels, config, current.email);
  assertResendAllowed(current.userId);
  const context = invitationContext(current);
  const hours = invitationHours();
  const now = nowIso();
  const expiresAt = Date.now() + hours * 3600000;
  const issued = newInvitationToken();
  const nextId = crypto.randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE user_invitations SET state='revoked',revokedAt=? WHERE userId=? AND id<>? AND state IN ('pending','sending','sent')",
    ).run(now, current.userId, current.id);
    db.prepare(
      "UPDATE user_invitations SET state='revoked',revokedAt=? WHERE id=? AND state IN ('pending','sending','sent')",
    ).run(now, current.id);
    db.prepare("DELETE FROM user_invitation_mail WHERE invitationId=?").run(current.id);
    db.prepare(
      "DELETE FROM user_invitation_mail WHERE invitationId IN (SELECT id FROM user_invitations WHERE userId=? AND state='revoked' AND id<>?)",
    ).run(current.userId, current.id);
    db.prepare(
      `INSERT INTO user_invitations
        (id,userId,ownerId,tenantId,tokenHash,email,phone,channels,phoneRequired,state,expiresAt,createdAt,createdBy,communityId,batchId,requirements)
       VALUES (?,?,?,?,?,?,?,?,?, 'pending',?,?,?,?,?,?)`,
    ).run(
      nextId,
      current.userId,
      current.ownerId,
      current.tenantId,
      issued.tokenHash,
      current.email,
      current.phone,
      JSON.stringify(channels),
      channels.some((channel) => channel === "sms" || channel === "whatsapp") ? 1 : 0,
      expiresAt,
      now,
      actor.id,
      current.communityId || "",
      current.batchId || "",
      current.requirements || "{}",
    );
    queueInvitationMail(nextId, {
      url: invitationLink(issued.token),
      email: current.email,
      phone: current.phone,
      usuario: context.user?.usuario || "",
      channels,
      nombre: context.user?.nombre || "",
      perfil: PROFILE_LABELS[context.profile],
      comunidad: context.communityName,
      inmueble: context.propertyLabel,
      horas: hours,
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  recordAudit({
    actor,
    action: "invitation.resent",
    resourceType: "user-invitation",
    resourceId: nextId,
    req,
    details: {
      perfil: context.profile,
      canales: channels,
      userId: current.userId,
      communityId: current.communityId || "",
      invitacionAnterior: current.id,
    },
  });
  void processInvitationMail();
  const row = db.prepare("SELECT * FROM user_invitations WHERE id=?").get(nextId);
  return { invitation: publicInvitationRow(row) };
}

export function revokeInvitation({ actor, id, req }) {
  assertInvitePermission(actor);
  const current = db.prepare("SELECT * FROM user_invitations WHERE id=?").get(id);
  if (!current) throw fail("Invitación no encontrada.", 404);
  if (!canManageInvitation(actor, current))
    throw fail("No tienes permiso sobre esa invitación.", 403);
  if (current.state === "used") throw fail("La invitación ya se usó.", 409);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE user_invitations SET state='revoked',revokedAt=? WHERE id=? AND state IN ('pending','sending','sent','failed','expired')",
    ).run(nowIso(), current.id);
    db.prepare("DELETE FROM user_invitation_mail WHERE invitationId=?").run(current.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  recordAudit({
    actor,
    action: "invitation.revoked",
    resourceType: "user-invitation",
    resourceId: current.id,
    req,
    details: { estadoAnterior: current.state, userId: current.userId },
  });
  return {
    invitation: publicInvitationRow(
      db.prepare("SELECT * FROM user_invitations WHERE id=?").get(id),
    ),
  };
}

export function deleteInvitation({ actor, id, req }) {
  assertInvitePermission(actor);
  const current = db.prepare("SELECT * FROM user_invitations WHERE id=?").get(id);
  if (!current) throw fail("Invitación no encontrada.", 404);
  if (!canManageInvitation(actor, current))
    throw fail("No tienes permiso sobre esa invitación.", 403);
  if (current.state === "sending")
    throw fail("La invitación se está enviando. Esperá unos segundos y volvé a intentar.", 409);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM user_invitation_mail WHERE invitationId=?").run(current.id);
    db.prepare("DELETE FROM contact_verification_challenges WHERE invitationId=?").run(current.id);
    db.prepare("DELETE FROM user_invitations WHERE id=?").run(current.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  recordAudit({
    actor,
    action: "invitation.deleted",
    resourceType: "user-invitation",
    resourceId: current.id,
    req,
    details: { estadoAnterior: current.state, userId: current.userId, email: current.email },
  });
  return { deleted: true };
}

export function publicInvitationInfo(token, { full = false } = {}) {
  const invitation = activeInvitationByToken(token);
  const context = invitationContext(invitation);
  const ficha = context.owner || context.tenant;
  const nombrePila = ficha?.name || context.user?.nombre || "";
  const apellido = ficha?.surname || context.user?.apellido || "";
  const nombre = [nombrePila, apellido].filter(Boolean).join(" ").trim();
  const requirements = invitationRequirements(invitation.requirements);
  const info = {
    perfil: PROFILE_LABELS[context.profile],
    comunidad: context.communityName,
    email: maskEmail(invitation.email),
    telefono: invitation.phone ? maskPhone(invitation.phone) : "",
    requiereTelefono: requirements.telefono || !!invitation.phoneRequired,
    requiereVerificacionTelefono: !!invitation.phoneRequired,
    requiereDocumento: requirements.documento,
    requiereDireccion: requirements.direccion,
    requiereLocalidad: requirements.localidad,
    requierePrivacidad: requirements.privacidad,
    soporte: supportLine(getSettings()),
  };
  // La inspección previa al OTP no revela nombre, usuario, dirección ni el
  // resto de datos de la ficha. Quien tiene el enlace aún no demostró ser la
  // persona invitada; solo recibe lo necesario para elegir el canal y ver el
  // destino enmascarado. Tras verificar el email, `confirmInvitationCode`
  // devuelve la ficha completa para precargar el formulario.
  if (!full) return info;
  return {
    ...info,
    nombre: nombre || context.user?.nombre || "",
    nombrePila,
    apellido,
    usuario: context.user?.usuario || "",
    // Datos que ya constan en la ficha: la persona solo los corrige si cambió.
    direccion: ficha?.address || "",
    localidad: ficha?.city || "",
    provincia: ficha?.province || "",
    codigoPostal: ficha?.postalCode || "",
  };
}

export async function sendInvitationCode({ token, tipo, email, req, send = sendMessage }) {
  const invitation = activeInvitationByToken(token);
  if (!["email", "phone"].includes(tipo)) throw fail("Tipo de verificación no válido.");
  const settings = getSettings();
  const config = providers(false);
  let destino;
  let channel;
  if (tipo === "email") {
    const requested = email === undefined ? invitation.email : normalizarEmail(email);
    if (!validEmail(requested)) throw fail("Indicá un email válido.");
    const used = db
      .prepare("SELECT id FROM users WHERE LOWER(email)=? AND id<>?")
      .get(requested, invitation.userId);
    if (used) throw fail("No se puede verificar ese email. Probá con otro.");
    destino = requested;
    channel = "email";
    if (!config.smtp.enabled)
      throw fail("El envío de email no está habilitado en este momento.", 503);
  } else {
    destino = normalizePhoneDestination(invitation.phone);
    channel = "sms";
    if (!destino) throw fail("La invitación no tiene un teléfono móvil válido.");
    if (!config.sms.enabled) throw fail("El envío de SMS no está habilitado en este momento.", 503);
  }
  const ttlMs = Math.max(1, Number(settings.otpExpiraMinutos) || 10) * 60000;
  const cooldownMs = Math.max(0, Number(settings.otpReenvioSegundos) || 0) * 1000;
  const now = Date.now();
  const last = db
    .prepare(
      `SELECT createdAt FROM contact_verification_challenges
       WHERE invitationId=? AND tipo=? AND destino=? AND confirmed=0
       ORDER BY createdAt DESC LIMIT 1`,
    )
    .get(invitation.id, tipo, destino);
  if (last && now - last.createdAt < cooldownMs)
    throw fail(
      `Espera ${Math.ceil((cooldownMs - (now - last.createdAt)) / 1000)} segundos para pedir otro código.`,
      429,
    );
  const code = String(crypto.randomInt(100000, 999999));
  const challengeId = crypto.randomUUID();
  db.prepare(
    "DELETE FROM contact_verification_challenges WHERE invitationId=? AND tipo=? AND confirmed=0",
  ).run(invitation.id, tipo);
  db.prepare("DELETE FROM contact_verification_challenges WHERE expiresAt < ?").run(now);
  db.prepare(
    `INSERT INTO contact_verification_challenges
      (id,tipo,destino,codigo,createdAt,expiresAt,confirmed,attempts,userId,invitationId)
     VALUES (?,?,?,?,?,?,0,0,?,?)`,
  ).run(
    challengeId,
    tipo,
    destino,
    digest(code),
    now,
    now + ttlMs,
    invitation.userId,
    invitation.id,
  );
  const minutos = Math.round(ttlMs / 60000);
  const message = `Tu código de verificación es: ${code}\n\nExpira en ${minutos} minutos y es de un solo uso.\n\nSi no lo solicitaste, ignora este mensaje.\n\n— ${brandOf(settings).nombre}`;
  const subject = `Código de verificación — ${brandOf(settings).nombre}`;
  try {
    await send(channel, destino, message, config, subject);
  } catch (error) {
    db.prepare("DELETE FROM contact_verification_challenges WHERE id=?").run(challengeId);
    throw fail(
      `No se pudo enviar el código: ${error.message || "error desconocido"}`,
      error.status || 502,
    );
  }
  recordAudit({
    action: "invitation.otp-sent",
    resourceType: "user-invitation",
    resourceId: invitation.id,
    req,
    details: { tipo },
  });
  return {
    challengeId,
    maskedDestination: tipo === "email" ? maskEmail(destino) : maskPhone(destino),
    expiraMinutos: minutos,
    reenvioSegundos: Math.round(cooldownMs / 1000),
  };
}

export function confirmInvitationCode({ token, tipo, code }) {
  const invitation = activeInvitationByToken(token);
  if (!["email", "phone"].includes(tipo)) throw fail("Tipo de verificación no válido.");
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim()))
    throw fail("El código debe tener 6 dígitos.");
  const challenge = db
    .prepare(
      `SELECT * FROM contact_verification_challenges
       WHERE invitationId=? AND tipo=? AND confirmed=0
       ORDER BY createdAt DESC LIMIT 1`,
    )
    .get(invitation.id, tipo);
  if (!challenge || Number(challenge.expiresAt) < Date.now()) {
    db.prepare(
      "DELETE FROM contact_verification_challenges WHERE invitationId=? AND tipo=? AND confirmed=0",
    ).run(invitation.id, tipo);
    throw fail("El código ha caducado. Pedí uno nuevo.", 410);
  }
  if (challenge.codigo !== digest(code.trim())) {
    const attempts = Number(challenge.attempts || 0) + 1;
    if (attempts >= 5) {
      db.prepare("DELETE FROM contact_verification_challenges WHERE id=?").run(challenge.id);
      throw fail("Demasiados intentos con códigos incorrectos. Pedí uno nuevo.", 410);
    }
    db.prepare("UPDATE contact_verification_challenges SET attempts=? WHERE id=?").run(
      attempts,
      challenge.id,
    );
    throw fail("El código no es correcto.");
  }
  db.prepare("UPDATE contact_verification_challenges SET confirmed=1,confirmedAt=? WHERE id=?").run(
    Date.now(),
    challenge.id,
  );
  return {
    verified: true,
    // El email es la identidad de la cuenta: una vez confirmado, la persona
    // puede recibir los datos de su propia ficha para completar la activación.
    ...(tipo === "email" ? { info: publicInvitationInfo(token, { full: true }) } : {}),
  };
}

function confirmedChallenge(invitationId, tipo, userId, now, destino = "") {
  const base = `SELECT * FROM contact_verification_challenges
     WHERE invitationId=? AND tipo=? AND userId=? AND confirmed=1 AND consumedAt=0
       AND confirmedAt>=?`;
  return destino
    ? db
        .prepare(`${base} AND destino=? ORDER BY confirmedAt DESC LIMIT 1`)
        .get(invitationId, tipo, userId, now - 30 * 60000, destino)
    : db
        .prepare(`${base} ORDER BY confirmedAt DESC LIMIT 1`)
        .get(invitationId, tipo, userId, now - 30 * 60000);
}

export function activateInvitation({ token, data = {}, req }) {
  const passwordValidation = passwordError(data.password);
  if (passwordValidation) throw fail(passwordValidation);
  const nombre = text(data.nombre, 60);
  const apellido = text(data.apellido, 80);
  const direccion = text(data.direccion || data.address, 200);
  const localidad = text(data.localidad || data.city, 100);
  const provincia = text(data.provincia || data.province, 100);
  const codigoPostal = text(data.codigoPostal || data.postalCode, 5);
  if (!nombre || !apellido) throw fail("Indicá el nombre y los apellidos.");
  if (codigoPostal && !/^\d{5}$/.test(codigoPostal))
    throw fail("El código postal debe tener 5 dígitos.");
  const documento = normalizeIdentityDocument(data.documento || data.dni || data.documentId || "");
  const providedEmail = normalizarEmail(data.email);
  if (providedEmail && !validEmail(providedEmail)) throw fail("Indicá un email válido.");

  const invitation = activeInvitationByToken(token);
  const requirements = invitationRequirements(invitation.requirements);
  if (requirements.direccion && !direccion) throw fail("Indicá la dirección.");
  if (requirements.localidad && !localidad) throw fail("Indicá la localidad.");
  if (requirements.privacidad && data.aceptaPrivacidad !== true)
    throw fail("Tenés que aceptar el aviso de privacidad para activar la cuenta.");
  const email = providedEmail || normalizarEmail(invitation.email);
  if (!validEmail(email)) throw fail("Indicá un email válido.");
  const context = invitationContext(invitation);
  const ficha = context.owner || context.tenant;
  if (!ficha) throw fail("La invitación no tiene una ficha vinculada.", 409);
  const expectedDocuments = [
    { value: context.owner?.dni, type: context.owner?.documentType || "DNI" },
    { value: context.tenant?.documentId, type: context.tenant?.documentType || "DNI" },
  ].filter((item) => item.value);
  // El documento se pide al activar solo si la invitación lo exige. La ficha
  // puede no tenerlo todavía: lo completa la persona en este momento.
  if (requirements.documento) {
    if (!documento) throw fail("Indicá el documento de identidad.");
    for (const expected of expectedDocuments)
      if (normalizeIdentityDocument(expected.value) !== documento)
        throw fail("El documento no coincide con la ficha invitada.");
    const documentError = identityDocumentError(documento, ficha.documentType || "DNI");
    if (documentError) throw fail(documentError);
    // La ficha se creó sin documento: no puede repetir el de otra ficha.
    if (!expectedDocuments.length) {
      const takenOwner = invitation.ownerId
        ? db
            .prepare("SELECT id FROM owners WHERE UPPER(dni)=UPPER(?) AND id<>?")
            .get(documento, invitation.ownerId)
        : null;
      const takenTenant = invitation.tenantId
        ? db
            .prepare("SELECT id FROM tenants WHERE UPPER(documentId)=UPPER(?) AND id<>?")
            .get(documento, invitation.tenantId)
        : null;
      if (takenOwner || takenTenant)
        throw fail(
          "Ese documento ya está registrado en otra ficha. Pedí a administración que revise la invitación.",
          409,
        );
    }
  }
  const duplicateEmail = uniqueValue("email")
    ? db
        .prepare("SELECT id FROM users WHERE LOWER(email)=? AND id<>?")
        .get(email, invitation.userId)
    : null;
  // Mensaje genérico: no se revela si el email pertenece a otra cuenta.
  if (duplicateEmail)
    throw fail("No se pudo usar ese email. Probá con otro o continuá con el de la invitación.");

  // Con verificación por SMS el código viaja al teléfono de la invitación; si
  // no, la persona puede indicar su móvil al activar.
  const providedPhone = text(data.telefono || data.phone, 30);
  const phone = invitation.phoneRequired
    ? text(invitation.phone, 30)
    : providedPhone || text(invitation.phone, 30);
  if (
    requirements.telefono &&
    !invitation.phoneRequired &&
    !normalizePhoneDestination(providedPhone)
  )
    throw fail("Indicá tu teléfono móvil para activar la cuenta.");
  const phoneDestination = normalizePhoneDestination(phone);
  const now = Date.now();
  const pendingAccount = db
    .prepare("SELECT passwordHash,ssoProvider,activo FROM users WHERE id=?")
    .get(invitation.userId);
  if (
    !pendingAccount ||
    !pendingAccount.activo ||
    pendingAccount.passwordHash ||
    pendingAccount.ssoProvider
  )
    throw fail(INVITATION_GENERIC_ERROR, 410);
  const emailChallenge = confirmedChallenge(invitation.id, "email", invitation.userId, now, email);
  if (!emailChallenge)
    throw fail("Verificá tu email antes de activar la cuenta. Pedí un código nuevo si caducó.");
  const smsEnabled = providers(false).sms.enabled;
  if (invitation.phoneRequired && !smsEnabled)
    throw fail(
      "La invitación exige verificar el teléfono, pero el envío de SMS no está habilitado. Pedí a administración que lo active y reintentá.",
      503,
    );
  const phoneChallenge = invitation.phoneRequired
    ? confirmedChallenge(invitation.id, "phone", invitation.userId, now, phoneDestination)
    : null;
  if (invitation.phoneRequired && !phoneChallenge)
    throw fail("Verificá tu teléfono antes de activar la cuenta. Pedí un código nuevo si caducó.");

  let user;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT * FROM user_invitations WHERE tokenHash=?")
      .get(digest(token));
    if (
      !current ||
      !ACTIVE_STATES.includes(current.state) ||
      Number(current.expiresAt) <= Date.now()
    )
      throw fail(INVITATION_GENERIC_ERROR, 410);
    const claimed = db
      .prepare(
        `UPDATE user_invitations SET state='used',usedAt=?
         WHERE id=? AND state IN ('pending','sending','sent') AND expiresAt>?`,
      )
      .run(nowIso(), current.id, Date.now());
    if (!claimed.changes) throw fail(INVITATION_GENERIC_ERROR, 410);
    const updatedUser = db
      .prepare(
        `UPDATE users SET
           nombre=?,apellido=?,email=?,passwordHash=?,resetToken='',resetTokenExpira='',
           phone=?,address=?,province=?,city=?,postalCode=?
         WHERE id=? AND activo=1`,
      )
      .run(
        nombre,
        apellido,
        email,
        passwordRecord(data.password),
        phone,
        direccion,
        provincia,
        localidad,
        codigoPostal,
        current.userId,
      );
    if (!updatedUser.changes) throw fail("La cuenta invitada está desactivada.", 409);
    db.prepare("DELETE FROM sessions WHERE userId=?").run(current.userId);
    const verifiedAt = nowIso();
    if (current.ownerId) {
      const owner = db.prepare("SELECT * FROM owners WHERE id=?").get(current.ownerId);
      const emailMatches = normalizarEmail(owner?.email) === email;
      const phoneMatches =
        !!phoneChallenge &&
        !!owner?.phone &&
        normalizePhoneDestination(owner.phone) === phoneDestination;
      const claimedOwner = db
        .prepare(
          `UPDATE owners SET
             userId=?,
             dni=CASE WHEN TRIM(dni)='' THEN ? ELSE dni END,
             phone=CASE WHEN TRIM(phone)='' THEN ? ELSE phone END,
             address=CASE WHEN TRIM(address)='' THEN ? ELSE address END,
             province=CASE WHEN TRIM(province)='' THEN ? ELSE province END,
             city=CASE WHEN TRIM(city)='' THEN ? ELSE city END,
             postalCode=CASE WHEN TRIM(postalCode)='' THEN ? ELSE postalCode END,
             emailVerified=CASE WHEN ?=1 THEN 1 ELSE emailVerified END,
             emailVerifiedAt=CASE WHEN ?=1 THEN ? ELSE emailVerifiedAt END,
             phoneVerified=CASE WHEN ?=1 THEN 1 ELSE phoneVerified END,
             phoneVerifiedAt=CASE WHEN ?=1 THEN ? ELSE phoneVerifiedAt END
           WHERE id=? AND (userId='' OR userId=?)`,
        )
        .run(
          current.userId,
          documento,
          phone,
          direccion,
          provincia,
          localidad,
          codigoPostal,
          emailMatches ? 1 : 0,
          emailMatches ? 1 : 0,
          verifiedAt,
          phoneMatches ? 1 : 0,
          phoneMatches ? 1 : 0,
          verifiedAt,
          current.ownerId,
          current.userId,
        );
      if (!claimedOwner.changes)
        throw fail("La ficha de propietario ya está vinculada a otra cuenta.", 409);
    }
    if (current.tenantId) {
      const tenant = db.prepare("SELECT * FROM tenants WHERE id=?").get(current.tenantId);
      const emailMatches = normalizarEmail(tenant?.email) === email;
      const phoneMatches =
        !!phoneChallenge &&
        !!tenant?.phone &&
        normalizePhoneDestination(tenant.phone) === phoneDestination;
      const claimedTenant = db
        .prepare(
          `UPDATE tenants SET
             userId=?,
             documentId=CASE WHEN TRIM(documentId)='' THEN ? ELSE documentId END,
             phone=CASE WHEN TRIM(phone)='' THEN ? ELSE phone END,
             address=CASE WHEN TRIM(address)='' THEN ? ELSE address END,
             province=CASE WHEN TRIM(province)='' THEN ? ELSE province END,
             city=CASE WHEN TRIM(city)='' THEN ? ELSE city END,
             postalCode=CASE WHEN TRIM(postalCode)='' THEN ? ELSE postalCode END,
             emailVerified=CASE WHEN ?=1 THEN 1 ELSE emailVerified END,
             emailVerifiedAt=CASE WHEN ?=1 THEN ? ELSE emailVerifiedAt END,
             phoneVerified=CASE WHEN ?=1 THEN 1 ELSE phoneVerified END,
             phoneVerifiedAt=CASE WHEN ?=1 THEN ? ELSE phoneVerifiedAt END
           WHERE id=? AND (userId='' OR userId=?)`,
        )
        .run(
          current.userId,
          documento,
          phone,
          direccion,
          provincia,
          localidad,
          codigoPostal,
          emailMatches ? 1 : 0,
          emailMatches ? 1 : 0,
          verifiedAt,
          phoneMatches ? 1 : 0,
          phoneMatches ? 1 : 0,
          verifiedAt,
          current.tenantId,
          current.userId,
        );
      if (!claimedTenant.changes)
        throw fail("La ficha de inquilino ya está vinculada a otra cuenta.", 409);
    }
    db.prepare(
      "UPDATE contact_verification_challenges SET consumedAt=? WHERE invitationId=? AND confirmed=1",
    ).run(now, current.id);
    db.prepare(
      `UPDATE user_invitations SET state='revoked',revokedAt=?
       WHERE userId=? AND id<>? AND state IN ('pending','sending','sent')`,
    ).run(nowIso(), current.userId, current.id);
    db.prepare(
      "DELETE FROM user_invitation_mail WHERE invitationId IN (SELECT id FROM user_invitations WHERE userId=? AND state='revoked')",
    ).run(current.userId);
    user = db.prepare("SELECT * FROM users WHERE id=?").get(current.userId);
    if (!user?.activo) throw fail("La cuenta invitada está desactivada.", 409);
    // Solo se registra la aceptación si la persona la marcó: el aviso sigue
    // pendiente en la app cuando la invitación no la exige.
    if (data.aceptaPrivacidad === true) acceptNotice({ user, origin: "primer-acceso", req });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  recordAudit({
    actor: { id: user.id, usuario: user.usuario },
    action: "invitation.activated",
    resourceType: "user",
    resourceId: user.id,
    req,
    details: {
      invitacionId: invitation.id,
      ownerId: invitation.ownerId,
      tenantId: invitation.tenantId,
    },
  });
  return { user };
}

let running = false;

function invitationMessageValues(payload) {
  const settings = getSettings();
  return {
    plataforma: brandOf(settings).nombre,
    nombre: payload.nombre || "",
    usuario: payload.usuario || "",
    perfil: payload.perfil || "vecino",
    comunidad: payload.comunidad ? ` (${payload.comunidad})` : "",
    inmueble: payload.inmueble || "",
    horas: payload.horas || invitationHours(),
    enlace: payload.url,
    soporte: supportLine(settings),
  };
}

export async function processInvitationMail(send = sendMessage) {
  // Los tests usan una cola manual para controlar el momento del envío.
  if (process.env.APP_INVITATIONS_MAIL_MANUAL === "1" && send === sendMessage) return;
  if (running) return;
  running = true;
  try {
    const mails = db
      .prepare(
        "SELECT * FROM user_invitation_mail WHERE state='pending' ORDER BY createdAt LIMIT 10",
      )
      .all();
    for (const mail of mails) {
      if (
        !db
          .prepare("UPDATE user_invitation_mail SET state='sending' WHERE id=? AND state='pending'")
          .run(mail.id).changes
      )
        continue;
      const invitation = db
        .prepare("SELECT * FROM user_invitations WHERE id=?")
        .get(mail.invitationId);
      let outcome = "failed";
      let error = "";
      let accepted = 0;
      try {
        if (
          !invitation ||
          !ACTIVE_STATES.includes(invitation.state) ||
          Number(invitation.expiresAt) <= Date.now()
        ) {
          outcome = "skipped";
          error = "La invitación ya no está vigente.";
        } else {
          const payload = JSON.parse(unseal(mail.payload));
          const config = providers(false);
          const valores = invitationMessageValues(payload);
          const textos = textosDe(getSettings());
          for (const channel of payload.channels || []) {
            const destination =
              channel === "email" ? payload.email : normalizePhoneDestination(payload.phone);
            if (!destination || !providerFor(config, channel)?.enabled) {
              error = `El canal ${CHANNEL_LABELS[channel] || channel} no está disponible.`;
              continue;
            }
            try {
              if (channel === "email") {
                await send(
                  "email",
                  destination,
                  aplicarPlantilla(textos.emailInvitacionTexto, valores),
                  config,
                  aplicarPlantilla(textos.emailInvitacionAsunto, valores),
                );
              } else {
                const template =
                  channel === "whatsapp" ? textos.whatsappInvitacion : textos.smsInvitacion;
                await send(channel, destination, aplicarPlantilla(template, valores), config);
              }
              accepted += 1;
            } catch (channelError) {
              error = `${CHANNEL_LABELS[channel] || channel}: ${channelError.message || "no se pudo enviar"}`;
            }
          }
          if (accepted) outcome = "accepted";
        }
      } catch (failure) {
        outcome = "failed";
        error = failure.message || "No se pudo procesar el envío.";
      }
      db.prepare("DELETE FROM user_invitation_mail WHERE id=?").run(mail.id);
      if (invitation) {
        if (outcome === "accepted")
          db.prepare(
            "UPDATE user_invitations SET state='sent',sentAt=?,error=? WHERE id=? AND state IN ('pending','sending','sent')",
          ).run(nowIso(), error.slice(0, 500), invitation.id);
        else if (outcome !== "skipped")
          db.prepare(
            "UPDATE user_invitations SET state='failed',error=? WHERE id=? AND state IN ('pending','sending')",
          ).run(error.slice(0, 500), invitation.id);
        recordAudit({
          action: outcome === "accepted" ? "invitation.sent" : "invitation.failed",
          resourceType: "user-invitation",
          resourceId: invitation.id,
          outcome:
            outcome === "accepted" ? "success" : outcome === "skipped" ? "skipped" : "failure",
          details: {
            canales: (() => {
              try {
                return JSON.parse(invitation.channels || "[]");
              } catch {
                return [];
              }
            })(),
            userId: invitation.userId,
            communityId: invitation.communityId || "",
          },
        });
      }
    }
  } finally {
    running = false;
  }
}

export function recoverInterruptedInvitations() {
  const interrupted = db
    .prepare("SELECT invitationId FROM user_invitation_mail WHERE state='sending'")
    .all();
  for (const item of interrupted) {
    db.prepare(
      `UPDATE user_invitations
       SET state='failed',error='El servidor se reinició durante el envío. Revisá el proveedor y reenviá la invitación.'
       WHERE id=? AND state IN ('pending','sending')`,
    ).run(item.invitationId);
    db.prepare("DELETE FROM user_invitation_mail WHERE invitationId=?").run(item.invitationId);
  }
  db.prepare(
    "UPDATE user_invitations SET state='failed',error='El servidor se reinició durante el envío. Reenviá la invitación.' WHERE state='sending'",
  ).run();
  db.prepare("DELETE FROM user_invitation_mail WHERE state='sending'").run();
}
