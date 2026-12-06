import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { recordAudit } from "./audit.js";
import { allowed, policyData } from "./security.js";
import {
  ballotWeights,
  canRead,
  manages,
  pollRule,
  postById,
  problem,
  transaction,
} from "./communication-store.js";
import { MAJORITIES } from "./legal-config.js";
import { minutesVoteFingerprint, publishedMinutesMatchVote } from "./meeting-minutes-votes.js";

const TYPES = ["general", "finances", "maintenance", "rules", "other"];
const STATUSES = ["pending", "in_progress", "completed", "archived"];
const POSITIONS = ["for", "against", "abstained", "other"];
const ASSOCIATION_MAJORITIES = {
  simple: "Mayoría simple de socios",
  absoluta: "Mayoría absoluta de socios",
  tres_quintos: "Tres quintos de socios",
  unanimidad: "Unanimidad de socios",
};
const localDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const missing = () => problem("Acuerdo no encontrado o sin acceso.", 404);
const noMeeting = () => problem("Reunión no encontrada o sin acceso.", 404);

function text(value, label, max, required = false) {
  if (typeof value !== "string" || value.length > max || (required && !value.trim()))
    throw problem(`${label}: indica un texto válido de hasta ${max} caracteres.`);
  return value.trim();
}

function day(value, label) {
  if (value === "") return value;
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))
    throw problem(`${label}: usa una fecha válida.`);
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value)
    throw problem(`${label}: usa una fecha válida.`);
  return value;
}

function oneOf(value, values, label) {
  if (!values.includes(value)) throw problem(`${label} no válido.`);
  return value;
}

function bodyFields(input, fields) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !fields.includes(key))
  )
    throw problem("El acuerdo contiene campos no admitidos.");
}

function readableCommunities(user, data) {
  return data.communities.filter(
    (c) => allowed(user, "community:read", c.id, data) || manages(user, c.id, data),
  );
}

function getMeeting(user, id, data, write = false) {
  const post = postById(id);
  if (post?.type !== "meeting" || !canRead(user, post, data)) throw noMeeting();
  if (write && !manages(user, post.communityId, data))
    throw problem("No tienes permiso para registrar acuerdos en esta comunidad.", 403);
  return post;
}

function getAgreement(user, id, data, write = false) {
  const row = db.prepare("SELECT * FROM meeting_agreements WHERE id=?").get(id);
  if (!row || !readableCommunities(user, data).some((c) => c.id === row.communityId))
    throw missing();
  if (write && !manages(user, row.communityId, data))
    throw problem("No tienes permiso para gestionar los acuerdos de esta comunidad.", 403);
  return row;
}

function minutes(postId) {
  return db
    .prepare(
      `SELECT id,name,createdAt FROM communication_files
     WHERE postId=? AND kind='minutes' AND final=1 ORDER BY createdAt DESC,id DESC`,
    )
    .all(postId);
}

function publishedMinute(postId, minuteId) {
  const id = text(minuteId, "Acta publicada", 100, true);
  return db
    .prepare(
      `SELECT id,name,createdAt FROM communication_files
     WHERE id=? AND postId=? AND kind='minutes' AND final=1`,
    )
    .get(id, postId);
}

function viewFor(user, data) {
  const sources = new Map();
  return (row) => {
    const { id, communityId, text, type, date, status, responsible, targetDate, version } = row;
    const canManage = manages(user, communityId, data);
    const view = {
      id,
      communityId,
      text,
      type,
      date,
      status,
      responsible,
      targetDate,
      version,
      canManage,
    };
    if (!row.postId) return view;
    if (!sources.has(row.postId)) sources.set(row.postId, postById(row.postId));
    const post = sources.get(row.postId);
    // El historial tiene ámbito comunitario; la convocatoria, PDF y resultado
    // no amplían la audiencia original ni se heredan tras mover la reunión.
    if (post?.type !== "meeting" || post.communityId !== communityId || !canRead(user, post, data))
      return view;
    view.meeting = { id: post.id, title: post.title };
    view.minute = publishedMinute(post.id, row.minuteId) || null;
    view.corrections = db
      .prepare(
        `SELECT c.id,c.note,c.createdAt,f.id AS minuteId,f.name AS minuteName
       FROM meeting_agreement_corrections c
       LEFT JOIN communication_files f ON f.id=c.minuteId AND f.postId=?
         AND f.kind='minutes' AND f.final=1
       WHERE c.agreementId=? ORDER BY c.createdAt,c.id`,
      )
      .all(post.id, id);
    if (canManage || allowed(user, "comm:participacion", communityId, data))
      view.result = JSON.parse(row.result);
    return view;
  };
}

function listRows(user, filters, communities, data, postId) {
  const status = oneOf(filters.status ?? "", [...STATUSES, "", "all"], "Estado");
  const type = oneOf(filters.type ?? "", [...TYPES, ""], "Tipo");
  const from = day(filters.from ?? "", "Desde");
  const to = day(filters.to ?? "", "Hasta");
  const query = text(filters.q ?? "", "Búsqueda", 200).toLocaleLowerCase("es");
  if (from && to && from > to) throw problem("La fecha Desde no puede ser posterior a Hasta.");
  if (!communities.length) return [];
  const where = ["communityId IN (SELECT value FROM json_each(?))"];
  const params = [JSON.stringify(communities.map((c) => c.id))];
  if (status === "") where.push("status <> 'archived'");
  else if (status !== "all") {
    where.push("status=?");
    params.push(status);
  }
  for (const [condition, value] of [
    ["postId=?", postId],
    ["type=?", type],
    ["date>=?", from],
    ["date<=?", to],
  ]) {
    if (!value) continue;
    where.push(condition);
    params.push(value);
  }
  return db
    .prepare(
      `SELECT * FROM meeting_agreements WHERE ${where.join(" AND ")} ORDER BY date DESC,createdAt DESC,id`,
    )
    .all(...params)
    .filter(
      (row) => !query || `${row.text} ${row.responsible}`.toLocaleLowerCase("es").includes(query),
    )
    .map(viewFor(user, data));
}

export function listAgreements(user, filters) {
  const data = policyData();
  const communities = readableCommunities(user, data);
  const communityId = text(filters.communityId ?? "", "Comunidad", 100);
  const scope = communityId ? communities.filter((c) => c.id === communityId) : communities;
  return {
    communities: communities.map(({ id, name }) => ({ id, name })),
    agreements: listRows(user, filters, scope, data),
  };
}

export function readAgreement(user, id) {
  const data = policyData();
  return viewFor(user, data)(getAgreement(user, id, data));
}

function transferred(postId) {
  return db.prepare("SELECT 1 FROM meeting_agreement_transfers WHERE postId=?").get(postId);
}

function registrationProblem(post, published) {
  if (transferred(post.id)) return "La reunión cambió de comunidad y no admite nuevos acuerdos.";
  if (post.status !== "published" || !post.distributed)
    return "La convocatoria debe estar publicada.";
  if (!published.length) return "Publica primero una versión del acta.";
  if (post.poll?.type !== "vote") return "La reunión no tiene una votación para registrar.";
  if (!post.poll.closed && !(Date.parse(post.poll.closesAt) <= Date.now()))
    return "Cierra la votación antes de registrar un acuerdo.";
  return "";
}

function suggestedPosition(option) {
  const words = option.trim().toLocaleLowerCase("es").normalize("NFD").replace(/\p{M}/gu, "");
  if (["si", "a favor", "favor"].includes(words)) return "for";
  if (["no", "en contra", "contra"].includes(words)) return "against";
  if (["abstencion", "abstenerse", "me abstengo"].includes(words)) return "abstained";
  return "";
}

export function listMeetingAgreements(user, postId, filters) {
  const data = policyData();
  const post = getMeeting(user, postId, data);
  const scope = readableCommunities(user, data).filter((c) => c.id === post.communityId);
  const canManage = manages(user, post.communityId, data);
  const publishedMinutes = canManage && !transferred(postId) ? minutes(postId) : [];
  const reason = canManage ? registrationProblem(post, publishedMinutes) : "";
  const fingerprint = canManage && !reason ? minutesVoteFingerprint(post) : null;
  const minuteIds = fingerprint
    ? publishedMinutes
        .filter((minute) => publishedMinutesMatchVote(post, minute.id, fingerprint))
        .map((minute) => minute.id)
    : [];
  const blocked = reason || (canManage && !minuteIds.length
    ? "Publica una versión del acta que corresponda al recuento actual."
    : "");
  return {
    agreements: listRows(user, filters, scope, data, post.id),
    canManage,
    publishedMinutes,
    blocked,
    registration:
      canManage && !blocked
        ? {
            options: post.poll.options,
            positions: post.poll.options.map(suggestedPosition),
            date: localDay.format(new Date(post.startsAt)),
            minuteIds,
          }
        : null,
  };
}

function voteResult(post, inputPositions) {
  const { options } = post.poll;
  const positions = inputPositions ?? options.map(suggestedPosition);
  if (
    !Array.isArray(positions) ||
    positions.length !== options.length ||
    positions.some((value) => !POSITIONS.includes(value))
  )
    throw problem("Clasifica cada opción como a favor, en contra, abstención u otra.");
  const ballots = db
    .prepare(
      `SELECT userId,choices,weight,weightFrozen FROM communication_ballots
     WHERE postId=? ORDER BY rowid`,
    )
    .all(post.id);
  const { weights, rule, weighted } = ballotWeights(post, ballots);
  const majorityRule = pollRule(post);
  const bin = () => ({ votes: 0, weight: 0 });
  const totals = Object.fromEntries(POSITIONS.map((key) => [key, bin()]));
  const breakdown = options.map((label, index) => ({
    label,
    position: positions[index],
    ...bin(),
  }));
  let totalWeight = 0;
  for (const ballot of ballots) {
    const weight = weights.get(ballot.userId) || 0;
    totalWeight += weight;
    const choices = new Set(JSON.parse(ballot.choices || "[]"));
    const groups = new Set();
    for (const choice of choices) {
      if (!Number.isInteger(choice) || !breakdown[choice]) continue;
      breakdown[choice].votes++;
      breakdown[choice].weight += weight;
      groups.add(positions[choice]);
    }
    for (const group of groups) {
      totals[group].votes++;
      totals[group].weight += weight;
    }
  }
  const round = (weight) => Math.round(weight * 1e6) / 1e6;
  for (const tally of [...Object.values(totals), ...breakdown]) tally.weight = round(tally.weight);
  const majority = majorityRule.mayoriaOrdinaria;
  return {
    majority,
    majorityLabel:
      (majorityRule.censo === "socios" && ASSOCIATION_MAJORITIES[majority]) ||
      MAJORITIES[majority] ||
      majority,
    unit: rule.unidad,
    weighted,
    multiple: post.poll.multiple === true,
    ballots: ballots.length,
    totalWeight: round(totalWeight),
    totals,
    options: breakdown,
  };
}

function audit(req, row, action, details = {}) {
  recordAudit({
    actor: req.user,
    req,
    action: `communications.agreement-${action}`,
    resourceType: "meeting-agreement",
    resourceId: row.id,
    details: { communityId: row.communityId, ...details },
  });
}

export function createAgreement(req) {
  const { user, body: input } = req;
  return transaction(() => {
    const data = policyData();
    const post = getMeeting(user, req.params.postId, data, true);
    bodyFields(input, [
      "minuteId",
      "positions",
      "text",
      "type",
      "date",
      "responsible",
      "targetDate",
    ]);
    const blocked = registrationProblem(post, minutes(post.id));
    if (blocked) throw problem(blocked, 409);
    const minute = publishedMinute(post.id, input.minuteId);
    if (!minute) throw problem("Elige una versión publicada del acta de esta reunión.", 409);
    if (!publishedMinutesMatchVote(post, minute.id))
      throw problem(
        "El acta elegida no corresponde al recuento actual. Publica una nueva versión antes de registrar el acuerdo.",
        409,
      );
    const description = text(input.text, "Texto del acuerdo", 10000, true);
    const type = oneOf(input.type, TYPES, "Tipo");
    const date = day(input.date ?? localDay.format(new Date(post.startsAt)), "Fecha del acuerdo");
    if (!date) throw problem("Indica la fecha del acuerdo.");
    const responsible = text(input.responsible ?? "", "Responsable", 180);
    const targetDate = day(input.targetDate ?? "", "Fecha objetivo");
    const result = voteResult(post, input.positions);
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO meeting_agreements
       (id,communityId,originPostId,postId,minuteId,text,type,date,result,status,responsible,targetDate,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`,
    ).run(
      id,
      post.communityId,
      post.id,
      post.id,
      minute.id,
      description,
      type,
      date,
      JSON.stringify(result),
      responsible,
      targetDate,
      now,
      now,
    );
    const row = getAgreement(user, id, data);
    audit(req, row, "created", { postId: post.id, minuteId: minute.id });
    return viewFor(user, data)(row);
  });
}

export function updateAgreement(req) {
  const { user, body: input } = req;
  return transaction(() => {
    const data = policyData();
    const row = getAgreement(user, req.params.agreementId, data, true);
    bodyFields(input, ["version", "status", "responsible", "targetDate"]);
    if (input.version !== row.version)
      throw problem("El acuerdo cambió. Recárgalo antes de guardar.", 409);
    const changes = {
      status: Object.hasOwn(input, "status") ? oneOf(input.status, STATUSES, "Estado") : row.status,
      responsible: Object.hasOwn(input, "responsible")
        ? text(input.responsible, "Responsable", 180)
        : row.responsible,
      targetDate: Object.hasOwn(input, "targetDate")
        ? day(input.targetDate, "Fecha objetivo")
        : row.targetDate,
    };
    const fields = Object.keys(changes).filter((key) => changes[key] !== row[key]);
    if (fields.length) {
      db.prepare(
        `UPDATE meeting_agreements SET status=?,responsible=?,targetDate=?,updatedAt=?,
        version=version+1 WHERE id=?`,
      ).run(
        changes.status,
        changes.responsible,
        changes.targetDate,
        new Date().toISOString(),
        row.id,
      );
      audit(req, row, "updated", { fields, fromStatus: row.status, toStatus: changes.status });
    }
    return viewFor(user, data)(getAgreement(user, row.id, data));
  });
}

export function addMinuteCorrection(req) {
  const { user, body: input } = req;
  return transaction(() => {
    const data = policyData();
    const row = getAgreement(user, req.params.agreementId, data, true);
    bodyFields(input, ["minuteId", "note"]);
    const post = row.postId && postById(row.postId);
    if (post?.type !== "meeting" || post.communityId !== row.communityId)
      throw problem("La reunión original ya no está disponible en esta comunidad.", 409);
    const minute = publishedMinute(post.id, input.minuteId);
    if (!minute || minute.id === row.minuteId)
      throw problem("Elige otra versión publicada del acta de esta reunión.", 409);
    const note = text(input.note, "Motivo de la corrección", 2000, true);
    const id = randomUUID();
    const saved = db
      .prepare(
        `INSERT INTO meeting_agreement_corrections (id,agreementId,minuteId,note,createdAt)
       VALUES (?,?,?,?,?) ON CONFLICT(agreementId,minuteId) DO NOTHING`,
      )
      .run(id, row.id, minute.id, note, new Date().toISOString());
    if (!saved.changes) throw problem("Esta versión ya está anotada como corrección.", 409);
    audit(req, row, "minute-corrected", { postId: post.id, minuteId: minute.id, correctionId: id });
    return viewFor(user, data)(row);
  });
}
