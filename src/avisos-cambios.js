import crypto from "node:crypto";
import { db, getSettings } from "./db.js";
import { sendMessage } from "./delivery-providers.js";
import { textosActuales, aplicarPlantilla, nombrePlataforma } from "./textos-envio.js";

// Avisos de cambios en perfiles. Cada tipo se puede activar o desactivar en
// Configuración → Notificaciones. El aviso se registra siempre en el Buzón
// (admin_emails) aunque no haya direcciones de correo configuradas.

const CAMPOS_OWNER = [
  ["name", "Nombre"],
  ["surname", "Apellidos"],
  ["documentType", "Tipo de documento"],
  ["dni", "Documento"],
  ["isMember", "Es asociado"],
  ["phone", "Teléfono"],
  ["otherPhone", "Teléfono alternativo"],
  ["email", "Email"],
  ["address", "Dirección"],
  ["city", "Ciudad"],
  ["province", "Provincia"],
  ["postalCode", "Código postal"],
  ["iban", "IBAN"],
  ["currency", "Moneda"],
  ["notes", "Notas"],
];

const CAMPOS_TENANT = [
  ["name", "Nombre"],
  ["surname", "Apellidos"],
  ["documentType", "Tipo de documento"],
  ["documentId", "Documento"],
  ["phone", "Teléfono"],
  ["otherPhone", "Teléfono alternativo"],
  ["emergencyPhone", "Teléfono de emergencia"],
  ["email", "Email"],
  ["address", "Dirección"],
  ["city", "Ciudad"],
  ["province", "Provincia"],
  ["postalCode", "Código postal"],
  ["contractType", "Tipo de contrato"],
  ["monthlyRent", "Renta mensual"],
  ["deposit", "Fianza"],
  ["contractStart", "Inicio del contrato"],
  ["contractEnd", "Fin del contrato"],
  ["authorizationNotes", "Observaciones"],
  ["notificationPreference", "Preferencia de avisos"],
  ["currency", "Moneda"],
  ["propertyId", "Inmueble"],
  ["authorizations", "Autorizaciones"],
];

const CAMPOS_USER = [
  ["nombre", "Nombre"],
  ["apellido", "Apellidos"],
  ["usuario", "Usuario"],
  ["email", "Email"],
  ["phone", "Teléfono"],
  ["otherPhone", "Teléfono alternativo"],
  ["address", "Dirección"],
  ["province", "Provincia"],
  ["city", "Ciudad"],
  ["postalCode", "Código postal"],
  ["rol", "Rol"],
  ["activo", "Estado"],
];

const CAMPOS_COMMUNITY = [
  ["name", "Nombre"],
  ["nif", "NIF"],
  ["phone", "Teléfono"],
  ["otherPhone", "Teléfono alternativo"],
  ["email", "Email"],
  ["address", "Dirección"],
  ["city", "Ciudad"],
  ["province", "Provincia"],
  ["postalCode", "Código postal"],
  ["iban", "IBAN"],
  ["president", "Presidente"],
  ["administrator", "Administrador"],
  ["constitutionYear", "Año de constitución"],
  ["reserveFund", "Fondo de reserva"],
  ["currency", "Moneda"],
  ["notes", "Notas"],
  ["adminUserId", "Cuenta administradora"],
];

// Ajustes cuyo cambio merece quedar registrado. Se excluyen los objetos
// grandes (marca, autorizaciones de inquilinos, tipos de documento) para que
// el detalle del Buzón siga siendo legible.
const CAMPOS_SETTINGS = [
  ["nombreAsociacion", "Nombre de la asociación"],
  ["emailContacto", "Email de contacto"],
  ["telefonoContacto", "Teléfono de contacto"],
  ["permitirRegistro", "Permitir registro"],
  ["permitirRecuperacion", "Permitir recuperación de contraseña"],
  ["duracionSesionHoras", "Duración de la sesión (horas)"],
  ["otpExpiraMinutos", "Expiración del código OTP (minutos)"],
  ["otpReenvioSegundos", "Reenvío del código OTP (segundos)"],
  ["notificacionesEmail", "Envío de avisos por email"],
  ["avisosCambiosEmail", "Destinatarios de los avisos de cambios"],
  ["avisosCambiosPropietarios", "Avisar cambios de propietarios"],
  ["avisosCambiosInquilinos", "Avisar cambios de inquilinos"],
  ["avisosCambiosCuentas", "Avisar cambios de cuentas de usuario"],
  ["avisosCambiosComunidades", "Avisar cambios de comunidades"],
  ["avisosCambiosConfiguracion", "Avisar cambios de configuración"],
  ["feeBeforeDays", "Aviso de cuota antes del vencimiento (días)"],
  ["feeAfterDays", "Aviso de cuota después del vencimiento (días)"],
  ["feeRepeatDays", "Repetición del aviso de cuota (días)"],
  ["feeInternal", "Aviso interno de cuotas"],
  ["feeEmail", "Aviso de cuotas por email"],
  ["feeEmailSubject", "Asunto del correo de cuotas"],
  ["feeEmailBody", "Cuerpo del correo de cuotas"],
  ["assessmentBeforeDays", "Aviso de derrama antes del vencimiento (días)"],
  ["assessmentAfterDays", "Aviso de derrama después del vencimiento (días)"],
  ["assessmentRepeatDays", "Repetición del aviso de derrama (días)"],
  ["assessmentInternal", "Aviso interno de derramas"],
  ["assessmentEmail", "Aviso de derramas por email"],
  ["serviceBeforeDays", "Aviso de servicios antes del vencimiento (días)"],
  ["serviceAfterDays", "Aviso de servicios después del vencimiento (días)"],
  ["serviceRepeatDays", "Repetición del aviso de servicios (días)"],
  ["serviceInternal", "Aviso interno de servicios"],
  ["serviceEmail", "Aviso de servicios por email"],
  ["documentosMaxSizeMb", "Tamaño máximo por archivo (MB)"],
  ["documentosMaxArchivos", "Máximo de archivos por envío"],
  ["retencionArchivosBorradoMeses", "Retención de archivos de borrado (meses)"],
  ["monedaPorDefecto", "Moneda por defecto"],
  ["diasAvisoVencimientoContrato", "Aviso de vencimiento de contrato (días)"],
  ["filasPorPagina", "Filas por página"],
  ["mantenimiento", "Modo mantenimiento"],
  ["mensajeMantenimiento", "Mensaje de mantenimiento"],
];

const nombrePersona = (entidad, campos) =>
  campos
    .map((campo) => String(entidad?.[campo] ?? "").trim())
    .filter(Boolean)
    .join(" ");

const TIPOS = {
  owner: {
    etiqueta: "propietario",
    campos: CAMPOS_OWNER,
    activo: (c) => c.propietarios,
    nombre: (e) => nombrePersona(e, ["name", "surname"]) || "Sin nombre",
  },
  tenant: {
    etiqueta: "inquilino",
    campos: CAMPOS_TENANT,
    activo: (c) => c.inquilinos,
    nombre: (e) => nombrePersona(e, ["name", "surname"]) || "Sin nombre",
  },
  user: {
    etiqueta: "cuenta de usuario",
    campos: CAMPOS_USER,
    activo: (c) => c.cuentas,
    nombre: (e) => nombrePersona(e, ["nombre", "apellido"]) || e?.usuario || "Cuenta de usuario",
  },
  community: {
    etiqueta: "comunidad",
    campos: CAMPOS_COMMUNITY,
    activo: (c) => c.comunidades,
    nombre: (e) => String(e?.name || "").trim() || "Comunidad sin nombre",
  },
  settings: {
    etiqueta: "configuración",
    campos: CAMPOS_SETTINGS,
    activo: (c) => c.configuracion,
    nombre: () => "Configuración general",
    asunto: () => "Cambio de configuración general",
  },
};

export function emailsAvisosCambios() {
  return String(getSettings().avisosCambiosEmail || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Estado de los avisos: correo y tipos activados (activados por defecto). */
export function avisosConfig() {
  const settings = getSettings();
  return {
    emails: emailsAvisosCambios(),
    propietarios: settings.avisosCambiosPropietarios !== false,
    inquilinos: settings.avisosCambiosInquilinos !== false,
    cuentas: settings.avisosCambiosCuentas !== false,
    comunidades: settings.avisosCambiosComunidades !== false,
    configuracion: settings.avisosCambiosConfiguracion !== false,
  };
}

function valor(entidad, campo) {
  const v = entidad?.[campo];
  if (campo === "isMember") return v ? "sí" : "no";
  if (campo === "activo") return v ? "sí" : "no";
  if (typeof v === "boolean") return v ? "sí" : "no";
  if (Array.isArray(v)) {
    return v
      .map((item) => (typeof item === "string" ? item : item?.label || item?.id || ""))
      .filter(Boolean)
      .join(", ");
  }
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v ?? "").trim();
}

/** Diff legible de los campos indicados. */
export function diffCampos(campos, before, after) {
  const cambios = [];
  for (const [campo, etiqueta] of campos) {
    const antes = valor(before, campo);
    const despues = valor(after, campo);
    if (antes !== despues) cambios.push(`• ${etiqueta}: "${antes || "—"}" → "${despues || "—"}"`);
  }
  return cambios;
}

/** Diff legible de los campos editables de un propietario. */
export function diffOwner(before, after) {
  return diffCampos(CAMPOS_OWNER, before, after);
}

/** Deja constancia del aviso en el Buzón del administrador. */
export function registrarEnBuzon({
  ownerId = "",
  ownerName = "",
  ownerDni = "",
  ownerCommunity = "",
  ownerPlot = "",
  subject = "",
  detalle = "",
} = {}) {
  db.prepare(
    `INSERT INTO admin_emails (id, ownerId, ownerName, ownerDni, ownerCommunity, ownerPlot, subject, date, timestamp, read, docs, detalle)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)`,
  ).run(
    crypto.randomUUID(),
    ownerId,
    ownerName,
    ownerDni,
    ownerCommunity,
    ownerPlot,
    subject,
    new Date().toLocaleString("es-ES"),
    Date.now(),
    detalle,
  );
}

/** Notifica un cambio de perfil (propietario, inquilino o cuenta de usuario).
 *  Registra el diff en el Buzón y envía correo si hay destinatarios.
 *  No lanza: los fallos de correo se anotan en el log del servidor. */
export async function avisarCambioPerfil({ tipo, antes, despues, actor, contexto = {} }) {
  const config = TIPOS[tipo];
  if (!config || !config.activo(avisosConfig())) return false;
  const cambios = diffCampos(config.campos, antes, despues);
  if (!cambios.length) return false;
  const perfil = config.nombre(despues);
  const subject = config.asunto
    ? config.asunto(perfil)
    : `Cambio de datos de ${config.etiqueta}: ${perfil}`;
  const detalle = cambios.join("\n");
  registrarEnBuzon({
    ownerId: contexto.ownerId || (tipo === "owner" ? despues?.id || "" : ""),
    ownerName: contexto.ownerName || perfil,
    ownerDni: contexto.ownerDni || despues?.dni || despues?.documentId || despues?.email || "",
    ownerCommunity: contexto.communityName || despues?.communityName || "",
    ownerPlot: contexto.plot || despues?.plot || "",
    subject,
    detalle,
  });
  const emails = avisosConfig().emails;
  if (!emails.length) return true;
  const textos = textosActuales();
  const valores = {
    perfil,
    usuario: actor?.usuario || "",
    comunidad: contexto.communityName || despues?.communityName || "",
    cambios: detalle,
    fecha: new Date().toLocaleString("es-ES"),
    plataforma: nombrePlataforma(),
  };
  const asunto = aplicarPlantilla(textos.cambioAsunto, valores);
  const cuerpo = aplicarPlantilla(textos.cambioCuerpo, valores);
  for (const email of emails) {
    try {
      await sendMessage("email", email, cuerpo, undefined, asunto);
    } catch (error) {
      console.error(`[avisos] no se pudo notificar el cambio a ${email}:`, error.message);
    }
  }
  return true;
}

/** Compatibilidad: aviso de cambios de un propietario. */
export async function avisarCambioOwner(before, after, actor, contexto = {}) {
  return avisarCambioPerfil({
    tipo: "owner",
    antes: before,
    despues: after,
    actor,
    contexto: {
      ownerId: after?.id || before?.id || "",
      ownerName: `${after?.name || ""} ${after?.surname || ""}`.trim(),
      ownerDni: after?.dni || before?.dni || "",
      communityName: after?.communityName || "",
      plot: after?.plot || "",
      ...contexto,
    },
  });
}
