import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { documentLimits } from "./document-policy.js";
import {
  audit,
  canPublish,
  canRead,
  materialize,
  pollOpen,
  postById,
  problem,
  queue,
  transaction,
} from "./communication-store.js";
import { draftMinutesText } from "./meeting-minutes-evidence.js";
import { renderMinutesPdf } from "./meeting-minutes-pdf.js";
import {
  rememberDraftVote,
  rememberPublishedVote,
  requireCurrentDraftVote,
} from "./meeting-minutes-votes.js";
import { richTextToPlainText, sanitizeRichText } from "./rich-text.js";

const MAX_LENGTH = 200_000;
// Las entidades y etiquetas pueden ocupar más que el texto visible.
const MAX_HTML_LENGTH = MAX_LENGTH * 6;
const INVALID_TEXT = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\uD800-\uDFFF]/u;
const DISCLAIMER =
  "Este documento refleja lo registrado en la aplicación. No certifica la constitución de la junta, la aprobación ni la validez jurídica de sus acuerdos. La comunidad debe verificar los requisitos legales y estatutarios aplicables.";
const revisionFields = "version,origin,format,createdBy,createdAt,fileId,publishedBy,publishedAt";

function meetingForManagement(postId, actor) {
  const post = postById(postId);
  if (!post || post.type !== "meeting") throw problem("Reunión no encontrada.", 404);
  if (!canPublish(actor, post.communityId))
    throw problem("No tienes permiso para gestionar el acta de esta reunión.", 403);
  if (!canRead(actor, post)) throw problem("Reunión no encontrada.", 404);
  return post;
}

function canDraft(post, now = Date.now()) {
  return (
    post.distributed &&
    post.status === "published" &&
    Date.parse(post.endsAt) <= now &&
    !pollOpen(post, now)
  );
}

function requireClosedMeeting(post) {
  if (!canDraft(post))
    throw problem(
      "El acta requiere una reunión distribuida y finalizada, sin consultas abiertas.",
      409,
    );
}

function checkVersion(value, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1))
    throw problem("Indica una versión de acta válida.");
}

const scope = (post) => [post.id, post.communityId];
function latestVersion(post) {
  return (
    db
      .prepare(
        "SELECT MAX(version) AS version FROM meeting_minutes_versions WHERE postId=? AND communityId=?",
      )
      .get(...scope(post)).version ?? 0
  );
}

function revision(post, version) {
  const row = db
    .prepare(
      `SELECT ${revisionFields},body FROM meeting_minutes_versions WHERE postId=? AND communityId=? AND version=?`,
    )
    .get(...scope(post), version);
  if (!row) throw problem("Versión del acta no encontrada.", 404);
  return row;
}

function checkLatest(post, version) {
  if (latestVersion(post) !== version)
    throw problem("Hay otra versión del acta. Recarga antes de continuar.", 409);
}

function plainText(value, generated = false) {
  if (typeof value !== "string") throw problem("Escribe el acta en texto plano.");
  const body = value.replace(/\r\n?/g, "\n").normalize("NFC").trim();
  if (!body || body.length > MAX_LENGTH || (!generated && INVALID_TEXT.test(body)))
    throw problem(
      `El acta debe contener entre 1 y ${MAX_LENGTH} caracteres de texto plano, sin caracteres de control.`,
    );
  return generated ? body.replace(new RegExp(INVALID_TEXT.source, "gu"), "\uFFFD") : body;
}

function htmlText(value) {
  const invalidBody = () =>
    problem(
      `El acta debe contener entre 1 y ${MAX_LENGTH} caracteres de texto visible, sin caracteres de control ni exceso de marcado.`,
    );
  if (typeof value !== "string" || value.length > MAX_HTML_LENGTH || INVALID_TEXT.test(value))
    throw invalidBody();
  const options = { maxLength: MAX_HTML_LENGTH, document: true };
  const source = value.replace(/\r\n?/g, "\n").normalize("NFC");
  if (source.length > MAX_HTML_LENGTH) throw invalidBody();
  const html = sanitizeRichText(source, options);
  if (html.length > MAX_HTML_LENGTH) throw invalidBody();
  const text = richTextToPlainText(html, options);
  if (
    !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(text) ||
    text.length > MAX_LENGTH ||
    INVALID_TEXT.test(text)
  )
    throw invalidBody();
  return html;
}

function insertRevision(post, actor, baseVersion, origin, body, format = "plain") {
  const version = baseVersion + 1;
  db.prepare(
    `INSERT INTO meeting_minutes_versions(postId,communityId,version,origin,body,createdBy,createdAt,format)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(...scope(post), version, origin, body, actor.id, new Date().toISOString(), format);
  rememberDraftVote(post, version, origin === "edited" ? baseVersion : null);
  audit(post.id, actor.id, origin === "generated" ? "minutes-generated" : "minutes-edited");
  return revision(post, version);
}

export function listMinutesVersions(postId, actor) {
  const post = meetingForManagement(postId, actor);
  return {
    canDraft: canDraft(post),
    maxLength: MAX_LENGTH,
    disclaimer: DISCLAIMER,
    versions: db
      .prepare(
        `SELECT ${revisionFields} FROM meeting_minutes_versions
       WHERE postId=? AND communityId=? ORDER BY version DESC`,
      )
      .all(...scope(post)),
  };
}

export function readMinutesVersion(postId, actor, rawVersion) {
  const post = meetingForManagement(postId, actor);
  const version = Number(rawVersion);
  checkVersion(version);
  return revision(post, version);
}

export function generateMinutesVersion(postId, actor, baseVersion = 0) {
  // La autorización se comprueba antes de materializar o validar el cuerpo.
  meetingForManagement(postId, actor);
  checkVersion(baseVersion, true);
  materialize();
  return transaction(() => {
    const post = meetingForManagement(postId, actor);
    requireClosedMeeting(post);
    checkLatest(post, baseVersion);
    return insertRevision(
      post,
      actor,
      baseVersion,
      "generated",
      plainText(draftMinutesText(post, actor), true),
    );
  });
}

// El cuerpo anterior (una cadena) sigue siendo texto plano literal. El HTML
// requiere un formato explícito en el mismo campo `body` de la solicitud.
export function editMinutesVersion(postId, actor, rawVersion, content) {
  const version = Number(rawVersion);
  return transaction(() => {
    const post = meetingForManagement(postId, actor);
    checkVersion(version);
    requireClosedMeeting(post);
    const previous = revision(post, version);
    checkLatest(post, version);
    const format = content?.format ?? "plain";
    if (format !== "plain" && format !== "html") throw problem("Formato de acta no válido.");
    const value = typeof content === "string" ? content : content?.content;
    const body = format === "html" ? htmlText(value) : plainText(value);
    if (previous.format === format && previous.body === body) throw problem("El texto no cambió.");
    return insertRevision(post, actor, version, "edited", body, format);
  });
}

// Está dentro de la transacción del llamador, tanto para PDFs generados como
// para las actas subidas desde el flujo preexistente.
function notifyFinalMinutes(post, actor, now) {
  db.prepare("UPDATE communication_posts SET version=version+1,updatedAt=? WHERE id=?").run(
    now,
    post.id,
  );
  db.prepare("UPDATE communication_recipients SET readAt='' WHERE postId=?").run(post.id);
  audit(post.id, actor.id, "minutes-published");
  queue(postById(post.id), "minutes");
}

function readyToPublish(post, version) {
  const row = revision(post, version);
  if (row.fileId) throw problem("Esta versión del acta ya está publicada.", 409);
  checkLatest(post, version);
  requireClosedMeeting(post);
  requireCurrentDraftVote(post, version);
  return row;
}

export async function publishMinutesVersion(postId, actor, rawVersion) {
  const post = meetingForManagement(postId, actor);
  const version = Number(rawVersion);
  checkVersion(version);
  const draft = readyToPublish(post, version);
  // PDFKit es asíncrono: no se mantiene una transacción abierta mientras
  // compone el documento. Se revalidan el ámbito y la versión bajo bloqueo.
  const pdf = await renderMinutesPdf(draft, DISCLAIMER);
  return transaction(() => {
    const current = meetingForManagement(postId, actor);
    if (post.communityId !== current.communityId)
      throw problem("La reunión cambió de comunidad. Recarga antes de continuar.", 409);
    readyToPublish(current, version);
    if (pdf.length > documentLimits().maxBytes)
      throw problem("El PDF generado supera el tamaño máximo de los documentos.");
    if (
      db.prepare("SELECT COUNT(*) AS n FROM communication_files WHERE postId=?").get(current.id)
        .n >= 30
    )
      throw problem("Se admiten hasta 30 documentos por publicación.");
    const fileId = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO communication_files(id,postId,name,mime,content,kind,final,createdAt,createdBy)
       VALUES (?,?,?,'application/pdf',?,'minutes',1,?,?)`,
    ).run(fileId, current.id, `Acta - versión ${version}.pdf`, pdf, now, actor.id);
    db.prepare(
      `UPDATE meeting_minutes_versions SET fileId=?,publishedBy=?,publishedAt=?
       WHERE postId=? AND communityId=? AND version=?`,
    ).run(fileId, actor.id, now, ...scope(current), version);
    rememberPublishedVote(current, fileId);
    notifyFinalMinutes(current, actor, now);
    return revision(current, version);
  });
}

export function finalizeUploadedMinutes(post, fileId, actor) {
  return transaction(() => {
    const current = postById(post.id);
    if (current?.type !== "meeting" || !canPublish(actor, current.communityId))
      throw problem("Publicación no encontrada o sin acceso.", 404);
    const file = db
      .prepare("SELECT kind,final FROM communication_files WHERE id=? AND postId=?")
      .get(fileId, current.id);
    if (file?.kind !== "minutes") throw problem("Acta no encontrada.", 404);
    if (file.final) throw problem("Esta versión del acta ya está publicada.", 409);
    if (!current.distributed)
      throw problem("Publica la convocatoria antes de distribuir el acta.", 409);
    if (current.poll?.type === "vote" && pollOpen(current))
      throw problem("Cierra la votación antes de publicar el acta.", 409);
    db.prepare("UPDATE communication_files SET final=1 WHERE id=?").run(fileId);
    rememberPublishedVote(current, fileId);
    notifyFinalMinutes(current, actor, new Date().toISOString());
  });
}

export function minutesFileInScope(post, fileId) {
  return !db
    .prepare("SELECT 1 FROM meeting_minutes_versions WHERE fileId=? AND communityId<>?")
    .get(fileId, post.communityId);
}

// Contrato para #92: fileId identifica una publicación concreta, no «la última».
// La referencia no contiene texto ni datos personales de la asistencia.
export function getPublishedMinutesReference(postId, fileId, actor) {
  const post = postById(postId);
  if (post?.type !== "meeting" || !canRead(actor, post) || !minutesFileInScope(post, fileId))
    return null;
  const file = db
    .prepare(
      "SELECT id,name,mime FROM communication_files WHERE postId=? AND id=? AND kind='minutes' AND final=1",
    )
    .get(postId, fileId);
  if (!file) return null;
  const generated = db
    .prepare("SELECT version,publishedAt FROM meeting_minutes_versions WHERE fileId=?")
    .get(fileId);
  return {
    postId,
    fileId: file.id,
    name: file.name,
    mime: file.mime,
    version: generated?.version ?? null,
    publishedAt: generated?.publishedAt ?? null,
  };
}
