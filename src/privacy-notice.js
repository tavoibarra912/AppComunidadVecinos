// Aviso de privacidad versionado y registro de aceptación (RGPD, arts. 7 y 13).
//
// El texto legal lo publica el responsable (comunidad o asociación): la app lo
// almacena, lo versiona y deja constancia de qué cuenta aceptó qué versión y
// cuándo. Una versión publicada no se edita nunca: se crea otra y se conserva
// la anterior. Las aceptaciones no se borran al cambiar de versión.
import crypto from "node:crypto";
import { db } from "./db.js";
import { recordAudit } from "./audit.js";

const TEXT_LIMIT = 20000;
const SUMMARY_LIMIT = 300;
const VERSION_LIMIT = 500;

const SEED_PUBLISHED_AT = "2026-12-01";
const SEED_SUMMARY =
  "Versión inicial: aviso del artículo 13 con datos, finalidades, bases legales, conservación, destinatarios, cookies y derechos.";
const SEED_SECTIONS = [
  {
    title: "Qué datos tratamos",
    paragraphs: [],
    items: [
      "Cuenta y acceso: nombre, apellidos, usuario, email, contraseña cifrada, rol, estado y sesiones abiertas.",
      "Comunidad: comunidades que administras o a las que perteneces, inmuebles, propietarios e inquilinos, contratos, recibos, cobros, derramas, actas y certificados.",
      "Documentos y comunicaciones: archivos y carpetas de la biblioteca, publicaciones, comentarios y votos.",
      "Avisos y preferencias: qué avisos quieres recibir y el estado de los pendientes.",
      "Seguridad: registro de accesos y de acciones sobre los datos (quién creó, modificó, exportó o borró algo), solicitudes de recuperación de contraseña —solo el hash del email— y los reportes de error que envíes.",
      "Bajas: la solicitud de baja y el motivo, si decides escribirlo.",
    ],
  },
  {
    title: "Para qué y con qué base legal",
    paragraphs: [
      "Sin usuario, email y contraseña no hay cuenta, y sin los datos de la comunidad no se puede gestionarla. No se toman decisiones automatizadas ni se elaboran perfiles con efectos jurídicos.",
    ],
    items: [
      "Gestionar la relación con la comunidad (art. 6.1.b, ejecución de contrato): cuenta, comunidades, inmuebles, contratos, recibos, documentación y comunicaciones.",
      "Cumplir obligaciones legales (art. 6.1.c): conservar recibos, cobros, derramas, actas y registros contables.",
      "Seguridad y prevención de abusos (art. 6.1.f, interés legítimo): sesiones, auditoría de accesos y limitador de intentos.",
    ],
  },
  {
    title: "Plazos de respuesta",
    paragraphs: [
      "Respondemos a tus solicitudes en un mes desde que las recibimos. Si son complejas o llegan muchas a la vez, el plazo puede ampliarse dos meses más, y te avisaríamos dentro del primer mes.",
      "Puedes ejercer los derechos de acceso, rectificación, supresión —desde esta sección—, limitación, oposición y portabilidad escribiendo a la administración de tu comunidad. La baja de cuenta se resuelve en la cola de Administración → Usuarios. Si no estás conforme, puedes reclamar ante la Agencia Española de Protección de Datos (www.aepd.es).",
    ],
    items: [],
  },
  {
    title: "Cuánto tiempo los conservamos",
    paragraphs: [],
    items: [
      "Mientras la cuenta esté activa: datos de cuenta, comunidad, documentación, comunicaciones, avisos y preferencias.",
      "Al aprobar la baja: se borran sesiones, enlaces de recuperación de contraseña, preferencias y avisos pendientes, y el historial de reportes de error. La autoría de documentos, carpetas y comentarios queda anónima, porque el contenido forma parte de la documentación y de los hilos de la comunidad.",
      "Registro contable y actas: recibos, cobros, derramas, actas y certificados se conservan mientras la normativa contable y fiscal obligue, sin datos de acceso.",
      "Auditoría de seguridad: se conserva para poder acreditar quién hizo cada cambio.",
      "Solicitudes de baja y aceptaciones del aviso: se conservan para acreditar el trámite y el consentimiento; el motivo y la nota se descartan al ejecutar el borrado.",
    ],
  },
  {
    title: "Quién más los ve",
    paragraphs: [
      "No se ceden datos a terceros salvo obligación legal. Los proveedores de alojamiento y de base de datos tratan la información por cuenta de la comunidad, y GitHub recibe los reportes de error que envíes desde la aplicación.",
      "Este texto lo publica el responsable del tratamiento y la aplicación solo lo almacena y muestra: no constituye asesoría jurídica.",
    ],
    items: [],
  },
  {
    title: "Cookies",
    paragraphs: [
      "Esta aplicación no usa cookies de analítica, publicidad ni terceros, así que no muestra un banner de cookies: no hay consentimiento que recabar. Solo instala una cookie de sesión HttpOnly y SameSite, imprescindible para mantener el acceso; sin ella no se puede usar el servicio.",
    ],
    items: [],
  },
];

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);

function parseSections(body) {
  try {
    const sections = JSON.parse(body);
    return Array.isArray(sections) ? sections : [];
  } catch {
    return [];
  }
}

function toNotice(row) {
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    publishedAt: row.publishedAt,
    summary: row.summary,
    sections: parseSections(row.body),
  };
}

function ensureSeed() {
  const count = db.prepare("SELECT COUNT(*) AS n FROM privacy_notice_versions").get().n;
  if (count) return;
  db.prepare(
    "INSERT INTO privacy_notice_versions (id,version,publishedAt,summary,body,createdAt) VALUES (?,?,?,?,?,?)",
  ).run(
    "privacy-notice-v1",
    1,
    SEED_PUBLISHED_AT,
    SEED_SUMMARY,
    JSON.stringify(SEED_SECTIONS),
    nowIso(),
  );
}

ensureSeed();

/** Versión vigente (la de número más alto). */
export function currentNotice() {
  return toNotice(
    db.prepare("SELECT * FROM privacy_notice_versions ORDER BY version DESC LIMIT 1").get(),
  );
}

/** Metadatos de todas las versiones, de la más reciente a la más antigua. */
export function listNoticeVersions() {
  const current = currentNotice();
  return db
    .prepare(
      "SELECT version,publishedAt,summary FROM privacy_notice_versions ORDER BY version DESC",
    )
    .all()
    .map((row) => ({ ...row, current: row.version === current?.version }));
}

export function noticeVersion(version) {
  const value = Number(version);
  if (!Number.isInteger(value) || value < 1) return null;
  return toNotice(db.prepare("SELECT * FROM privacy_notice_versions WHERE version=?").get(value));
}

/**
 * Formato sencillo para publicar: `## Título` abre una sección, `- texto` añade
 * una viñeta y el resto de líneas forma párrafos separados por líneas en blanco.
 */
export function parseNoticeText(text) {
  if (typeof text !== "string" || !text.trim())
    throw fail("El texto del aviso no puede estar vacío.");
  if (text.length > TEXT_LIMIT)
    throw fail(`El texto del aviso no puede superar los ${TEXT_LIMIT} caracteres.`);
  const sections = [];
  let section = null;
  let paragraph = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const value = paragraph.join(" ").trim();
    paragraph = [];
    if (value && section) section.paragraphs.push(value);
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("## ")) {
      flushParagraph();
      const title = line.slice(3).trim();
      if (!title) throw fail("Cada sección necesita un título.");
      if (title.length > 120) throw fail("El título de una sección no puede superar 120 caracteres.");
      if (sections.length >= 12) throw fail("El aviso no puede tener más de 12 secciones.");
      section = { title, paragraphs: [], items: [] };
      sections.push(section);
      continue;
    }
    if (!line) {
      flushParagraph();
      continue;
    }
    if (!section) throw fail("El texto debe empezar por un título de sección (## Título).");
    if (line.startsWith("- ")) {
      flushParagraph();
      const item = line.slice(2).trim();
      if (!item) throw fail("Una viñeta del aviso está vacía.");
      if (item.length > 600) throw fail("Una viñeta no puede superar 600 caracteres.");
      section.items.push(item);
      continue;
    }
    if (line.startsWith("#")) throw fail("Los títulos de sección se escriben con dos almohadillas (##).");
    paragraph.push(line);
  }
  flushParagraph();
  if (!sections.length) throw fail("El texto debe incluir al menos una sección.");
  for (const item of sections)
    if (item.title.length + item.paragraphs.join("").length + item.items.join("").length > TEXT_LIMIT)
      throw fail("El aviso es demasiado largo.");
  return sections;
}

/**
 * Registra la aceptación de la versión vigente. `origin` solo lo decide el
 * servidor: registro, primer acceso o cambio de versión.
 */
export function acceptNotice({ user, version, origin = "primer-acceso", req }) {
  if (!user) throw fail("Inicia sesión para aceptar el aviso de privacidad.", 401);
  const current = currentNotice();
  if (!current) throw fail("El aviso de privacidad no está publicado.", 503);
  if (version !== undefined && Number(version) !== current.version)
    throw fail("La versión indicada no es la vigente.", 409);
  const previous = db
    .prepare(
      "SELECT version FROM privacy_notice_acceptances WHERE userId=? ORDER BY version DESC LIMIT 1",
    )
    .get(user.id);
  const recordedOrigin =
    origin === "registro" ? "registro" : previous ? "cambio-de-version" : "primer-acceso";
  const existing = db
    .prepare("SELECT * FROM privacy_notice_acceptances WHERE userId=? AND version=?")
    .get(user.id, current.version);
  if (existing)
    return {
      version: existing.version,
      acceptedAt: existing.acceptedAt,
      origin: existing.origin,
      alreadyAccepted: true,
    };
  const acceptedAt = nowIso();
  db.prepare(
    "INSERT INTO privacy_notice_acceptances (id,userId,version,acceptedAt,origin) VALUES (?,?,?,?,?)",
  ).run(crypto.randomUUID(), user.id, current.version, acceptedAt, recordedOrigin);
  recordAudit({
    actor: user,
    action: "privacy.notice-accepted",
    resourceType: "user",
    resourceId: user.id,
    req,
    details: { version: current.version, origin: recordedOrigin },
  });
  return { version: current.version, acceptedAt, origin: recordedOrigin, alreadyAccepted: false };
}

function acceptanceRow(row) {
  return row
    ? { id: row.id, version: row.version, acceptedAt: row.acceptedAt, origin: row.origin }
    : null;
}

/** Situación del titular: versión aceptada, historial y si falta la vigente. */
export function acceptanceStatus(user) {
  if (!user) throw fail("Inicia sesión para consultar tu aviso.", 401);
  const current = currentNotice();
  const history = db
    .prepare(
      "SELECT id,version,acceptedAt,origin FROM privacy_notice_acceptances WHERE userId=? ORDER BY version DESC",
    )
    .all(user.id)
    .map(acceptanceRow);
  const accepted = history.find((row) => row.version === current?.version) || null;
  return {
    current: current
      ? { version: current.version, publishedAt: current.publishedAt, summary: current.summary }
      : null,
    accepted,
    latest: history[0] || null,
    pending: !!current && !accepted,
    history,
  };
}

/** Etiqueta legible del origen de una aceptación (se usa también al exportar). */
export function acceptanceOriginLabel(origin) {
  return (
    {
      registro: "Alta de la cuenta",
      "primer-acceso": "Primer acceso",
      "cambio-de-version": "Cambio de versión",
    }[origin] ||
    origin ||
    ""
  );
}

/** Recuento y detalle por cuenta de la aceptación de la versión vigente. */
export function acceptanceSummary() {
  const current = currentNotice();
  const accepted = new Map(
    db
      .prepare(
        "SELECT userId,acceptedAt,origin FROM privacy_notice_acceptances WHERE version=?",
      )
      .all(current?.version || 0)
      .map((row) => [row.userId, row]),
  );
  // El historial completo se agrupa en una sola consulta: la lista de cuentas
  // no debe multiplicar consultas ni perder las aceptaciones anteriores.
  const histories = new Map();
  for (const row of db
    .prepare(
      "SELECT id,userId,version,acceptedAt,origin FROM privacy_notice_acceptances ORDER BY version DESC",
    )
    .all()) {
    if (!histories.has(row.userId)) histories.set(row.userId, []);
    histories.get(row.userId).push(acceptanceRow(row));
  }
  const accounts = db
    .prepare("SELECT id,usuario,nombre,apellido,email,activo FROM users ORDER BY usuario")
    .all()
    .map((user) => {
      const row = accepted.get(user.id);
      return {
        id: user.id,
        usuario: user.usuario,
        nombre: user.nombre,
        apellido: user.apellido,
        email: user.email,
        activo: !!user.activo,
        acceptedAt: row?.acceptedAt || "",
        origin: row?.origin || "",
        history: histories.get(user.id) || [],
      };
    });
  // Las aceptaciones no se borran al eliminar la cuenta: se conservan para
  // acreditar el consentimiento. Se muestran como «Cuenta eliminada», sin el
  // identificador interno que tenía la cuenta.
  const liveUserIds = new Set(accounts.map((account) => account.id));
  for (const [userId, history] of histories) {
    if (liveUserIds.has(userId)) continue;
    const currentRow = history.find((entry) => entry.version === current?.version);
    accounts.push({
      id: `deleted-${history[0]?.id || crypto.randomUUID()}`,
      usuario: "",
      nombre: "Cuenta eliminada",
      apellido: "",
      email: "",
      activo: false,
      deleted: true,
      acceptedAt: currentRow?.acceptedAt || "",
      origin: currentRow?.origin || "",
      history,
    });
  }
  const liveAccounts = accounts.filter((account) => !account.deleted);
  const deletedAccounts = accounts.filter((account) => account.deleted);
  const acceptedAccounts = accounts.filter((row) => row.acceptedAt);
  const liveAccepted = liveAccounts.filter((row) => row.acceptedAt).length;
  const activeAccounts = liveAccounts.filter((row) => row.activo);
  const acceptedActive = activeAccounts.filter((row) => row.acceptedAt).length;
  return {
    current: current
      ? { version: current.version, publishedAt: current.publishedAt, summary: current.summary }
      : null,
    // El total y las aceptadas incluyen las cuentas eliminadas que conservan su
    // aceptación; las pendientes solo cuentan cuentas vivas, que son las que
    // pueden aceptar. Así los recuentos del panel coinciden con sus filas.
    total: accounts.length,
    active: activeAccounts.length,
    accepted: acceptedAccounts.length,
    pending: liveAccounts.length - liveAccepted,
    // Una cuenta inactiva no puede aceptar: se informa aparte para que el
    // pendiente operativo no parezca mayor de lo que es.
    activeAccepted: acceptedActive,
    activePending: activeAccounts.length - acceptedActive,
    inactive: liveAccounts.length - activeAccounts.length,
    deleted: deletedAccounts.length,
    deletedAccepted: deletedAccounts.filter((account) => account.acceptedAt).length,
    accounts,
  };
}

/** Publica una versión nueva; nunca modifica las anteriores ni sus aceptaciones. */
export function publishNotice({ summary, text, baseVersion, actor, req }) {
  const cleanSummary = String(summary ?? "").trim();
  if (!cleanSummary) throw fail("Indica un resumen de los cambios de la nueva versión.");
  if (cleanSummary.length > SUMMARY_LIMIT)
    throw fail(`El resumen no puede superar los ${SUMMARY_LIMIT} caracteres.`);
  const sections = parseNoticeText(text);
  const current = currentNotice();
  // La versión base es obligatoria: evita publicar encima de un cambio que el
  // editor no vio aunque otro cliente omita el campo.
  if (baseVersion === undefined || baseVersion === null || baseVersion === "")
    throw fail("Indica la versión del aviso sobre la que editaste el texto.");
  const expected = Number(baseVersion);
  if (!Number.isInteger(expected) || expected < 1)
    throw fail("La versión base del aviso no es válida.");
  if (!current || expected !== current.version)
    throw fail(
      `El aviso cambió mientras editabas (versión vigente: ${current?.version || "sin publicar"}). Recarga el texto antes de publicar.`,
      409,
    );
  if (current && JSON.stringify(sections) === JSON.stringify(current.sections))
    throw fail("El texto es idéntico al de la versión vigente. Cambia el contenido antes de publicar.", 409);
  const version = (current?.version || 0) + 1;
  if (version > VERSION_LIMIT) throw fail("Se alcanzó el límite de versiones del aviso.", 409);
  const id = crypto.randomUUID();
  const publishedAt = today();
  db.prepare(
    "INSERT INTO privacy_notice_versions (id,version,publishedAt,summary,body,createdAt) VALUES (?,?,?,?,?,?)",
  ).run(id, version, publishedAt, cleanSummary, JSON.stringify(sections), nowIso());
  recordAudit({
    actor,
    action: "privacy.notice-published",
    resourceType: "privacy-notice",
    resourceId: String(version),
    req,
    details: { version, resumen: cleanSummary },
  });
  return {
    notice: { id, version, publishedAt, summary: cleanSummary, sections },
    acceptances: acceptanceSummary(),
  };
}
