import { db } from "./db.js";
import { legalConfigOf } from "./legal-config.js";
import { meetingNoticeSnapshot } from "./meeting-notice.js";
import { allowed, policyData } from "./security.js";

const modes = ["in_person", "remote", "represented", "absent"];
const calls = ["first", "second"];
const direct = (mode) => mode === "in_person" || mode === "remote";
const present = (mode) => direct(mode) || mode === "unspecified" || mode === "represented";
const issue = (message, status = 400) => Object.assign(new Error(message), { status });
const displayName = (first, last) => [first, last].filter(Boolean).join(" ").trim();
const recordedCensus = (postId) =>
  db.prepare("SELECT data, capturedAt FROM meeting_attendance_census WHERE postId=?").get(postId);
// Internal, original publication snapshot; never substitutes a live census.
export function readFrozenMeetingCensus(postId) {
  if (meetingAttendanceTransferred(postId)) return null;
  const record = recordedCensus(postId);
  return record ? { ...JSON.parse(record.data), capturedAt: record.capturedAt } : null;
}
const isPublished = (id) =>
  !!db.prepare("SELECT 1 FROM communication_audit WHERE postId=? AND action='published'").get(id);
export const meetingAttendanceTransferred = (id) =>
  !!db.prepare("SELECT 1 FROM meeting_attendance_transfers WHERE postId=?").get(id);

export function canManageMeetingAttendance(user, communityId, data = policyData()) {
  return (
    allowed(user, "community:manage", communityId, data) ||
    allowed(user, "comm:moderar", communityId, data)
  );
}

function recipients(postId) {
  return db
    .prepare(
      `SELECT r.userId,r.rsvp,r.attended,u.nombre,u.apellido,u.usuario
       FROM communication_recipients r LEFT JOIN users u ON u.id=r.userId
       WHERE r.postId=? ORDER BY r.userId`,
    )
    .all(postId);
}

const accountName = (row) =>
  displayName(row.nombre, row.apellido) || row.usuario || "Cuenta eliminada";

/** Once, at actual distribution, in the same transaction as the recipients. */
export function ensureMeetingAttendanceCensus(post, data, audience) {
  if (
    post.type !== "meeting" ||
    post.status !== "published" ||
    isPublished(post.id) ||
    meetingAttendanceTransferred(post.id)
  )
    return;
  // A missing distribution marker is not a license to rebuild history if
  // the existing recipient rows already show activity.
  if (
    db
      .prepare(
        `SELECT 1 FROM communication_recipients WHERE postId=?
         AND (attended<>0 OR rsvp<>'pending' OR readAt<>'' OR receiptAt<>'')`,
      )
      .get(post.id)
  )
    return;
  const regime = legalConfigOf(data.communities.find((c) => c.id === post.communityId)).regimen;
  const properties =
    regime === "asociacion"
      ? []
      : data.properties
          .filter((p) => p.communityId === post.communityId)
          .map((p) => {
            const coefficient = Number(String(p.participationCoef ?? "").replace(",", "."));
            const units = Math.round(coefficient * 10000);
            return {
              id: p.id,
              ownerIds: [...new Set(p.ownerIds || [])],
              ownerPercentages: p.ownerPercentages || {},
              units: Number.isFinite(coefficient) && units > 0 && coefficient <= 100 ? units : null,
            };
          });
  const propertyOwners = new Set(properties.flatMap((p) => p.ownerIds));
  const participants = data.owners
    .filter((o) =>
      regime === "asociacion"
        ? o.isMember && o.communityId === post.communityId
        : propertyOwners.has(o.id),
    )
    .map((o) => ({
      id: `owner:${o.id}`,
      kind: regime === "asociacion" ? "member" : "owner",
      ownerId: o.id,
      userId: o.userId || null,
      name: displayName(o.name, o.surname) || "Titular sin nombre",
      votingSuspended: o.votingRights === "suspended",
    }));
  const identitiesByAccount = new Map();
  for (const p of participants)
    if (p.userId) identitiesByAccount.set(p.userId, (identitiesByAccount.get(p.userId) || 0) + 1);
  const invited = recipients(post.id);
  for (const r of invited) {
    const identities = identitiesByAccount.get(r.userId) || 0;
    if (identities !== 1)
      participants.push({
        id: `user:${r.userId}`,
        kind: identities > 1 ? "shared_account" : "guest",
        userId: r.userId,
        name: accountName(r),
      });
  }
  // Profiles in the selected audience may be invited outside the app. A
  // tenant without an active recipient account is still a guest, not a voter.
  const offline = new Set(audience.unlinked);
  for (const tenant of audience.members.tenants)
    if (offline.has(tenant))
      participants.push({
        id: `tenant:${tenant.id}`,
        kind: "guest",
        tenantId: tenant.id,
        userId: tenant.userId || null,
        name: displayName(tenant.name, tenant.surname) || "Invitado sin nombre",
      });
  db.prepare(
    "INSERT OR IGNORE INTO meeting_attendance_census(postId,data,capturedAt) VALUES (?,?,?)",
  ).run(
    post.id,
    JSON.stringify({
      regime,
      participants,
      properties,
      scheduledEndsAt: post.endsAt,
      invitedUserIds: invited.map(({ userId }) => userId),
    }),
    new Date().toISOString(),
  );
}

function register(post) {
  const frozen = recordedCensus(post.id);
  const census = frozen ? JSON.parse(frozen.data) : null;
  const invited = new Map(recipients(post.id).map((r) => [r.userId, r]));
  const notes = new Map(
    db
      .prepare("SELECT * FROM meeting_attendance_entries WHERE postId=?")
      .all(post.id)
      .map((r) => [r.participantId, r]),
  );
  const list =
    census?.participants ||
    [...invited.values()].map((r) => ({
      id: `user:${r.userId}`,
      kind: "legacy_recipient",
      identitySource: "current_account",
      userId: r.userId,
      name: accountName(r),
    }));
  const accountRows = new Set(list.filter((p) => !p.ownerId).map((p) => p.userId));
  const accountsWithNotes = new Set(list.filter((p) => notes.has(p.id)).map((p) => p.userId));
  const participants = list.map((p) => {
    const invite = !p.ownerId || !accountRows.has(p.userId) ? invited.get(p.userId) : null;
    const note = notes.get(p.id);
    // Older writers may have recorded the boolean directly. Once a typed
    // entry exists, the compatibility flag is derived and is not new evidence.
    const oldAttended = invite?.attended && !accountsWithNotes.has(p.userId);
    const mode = note?.mode || (oldAttended ? "unspecified" : null);
    return {
      ...p,
      invited: !!invite,
      rsvp: invite?.rsvp ?? null,
      mode,
      attended: present(mode),
      representation: note?.representativeId
        ? { representativeId: note.representativeId, reference: note.reference }
        : null,
      recordedAt: note?.recordedAt ?? null,
      recordedBy: note?.recordedBy ?? null,
    };
  });
  return {
    census,
    capturedAt: frozen?.capturedAt ?? null,
    censusStatus: census ? "frozen" : isPublished(post.id) ? "legacy_unavailable" : "pending",
    participants,
  };
}

// The legacy boolean says only whether the account attended, not its modality.
export function saveMeetingAttendance(post, input, actorId) {
  const byAccount = typeof input?.userId === "string" && !!input.userId;
  const byParticipant = typeof input?.participantId === "string" && !!input.participantId;
  const legacyBoolean = input?.mode === undefined && typeof input?.attended === "boolean";
  if (
    byAccount === byParticipant ||
    (!legacyBoolean && (!modes.includes(input?.mode) || input.attended !== undefined))
  )
    throw issue("Asistencia no válida.");
  const mode = legacyBoolean ? (input.attended ? "unspecified" : "absent") : input.mode;
  const { participants } = register(post);
  const target = participants.find((p) =>
    byAccount ? p.userId === input.userId && p.invited : p.id === input.participantId,
  );
  if (!target) throw issue("Participante no encontrado.", 404);
  if (target.kind === "shared_account" && !legacyBoolean)
    throw issue("Esta cuenta está vinculada a varias fichas. Registra la asistencia por ficha.");

  let representativeId = null;
  let reference = "";
  if (mode === "represented") {
    const representative = participants.find(
      (p) => p.id === input.representation?.representativeId,
    );
    if (!representative || representative.id === target.id || !direct(representative.mode))
      throw issue("Identifica a otra persona con asistencia presencial o telemática registrada.");
    reference = input.representation.reference ?? "";
    if (typeof reference !== "string" || reference.trim().length > 200)
      throw issue("La referencia de representación admite hasta 200 caracteres.");
    reference = reference.trim();
    representativeId = representative.id;
  } else if (input.representation != null) {
    throw issue("Solo la asistencia representada admite representante.");
  }
  if (!direct(mode) && participants.some((p) => p.representation?.representativeId === target.id))
    throw issue("Corrige primero las representaciones asignadas a esta persona.", 409);

  db.prepare(
    `INSERT INTO meeting_attendance_entries
      (postId,participantId,mode,representativeId,reference,recordedAt,recordedBy)
     VALUES (?,?,?,?,?,?,?) ON CONFLICT(postId,participantId) DO UPDATE SET
      mode=excluded.mode,representativeId=excluded.representativeId,reference=excluded.reference,
      recordedAt=excluded.recordedAt,recordedBy=excluded.recordedBy`,
  ).run(post.id, target.id, mode, representativeId, reference, new Date().toISOString(), actorId);
  if (target.userId) {
    const accountAttended =
      present(mode) ||
      participants.some((p) => p.userId === target.userId && p.id !== target.id && p.attended);
    db.prepare("UPDATE communication_recipients SET attended=? WHERE postId=? AND userId=?").run(
      Number(accountAttended),
      post.id,
      target.userId,
    );
  }
}

function attendanceTotals(census, participants) {
  if (!census) return null;
  const eligible = participants.filter((p) => p.ownerId);
  const byOwner = new Map(eligible.map((p) => [p.ownerId, p]));
  const directCount = (p) => direct(p.mode) || p.mode === "unspecified";
  const people = {
    total: eligible.length,
    present: eligible.filter(directCount).length,
    represented: eligible.filter((p) => p.mode === "represented").length,
    absent: eligible.filter((p) => p.mode === "absent").length,
    pending: eligible.filter((p) => p.mode === null).length,
  };
  const percent = (part, total) => (total > 0 ? (part / total) * 100 : null);
  people.percent = percent(people.present + people.represented, people.total);
  const guests = participants.filter((p) => p.kind === "guest" && p.attended).length;
  if (census.regime === "asociacion") return { people, coefficients: null, guests };

  let total = 0;
  let presentUnits = 0;
  let representedUnits = 0;
  let missing = 0;
  let unassigned = 0;
  for (const p of census.properties) {
    const owners = p.ownerIds.map((id) => byOwner.get(id)).filter(Boolean);
    if (!owners.length || owners.length !== p.ownerIds.length) unassigned++;
    if (p.units === null) {
      missing++;
      continue;
    }
    total += p.units;
    // A unit is counted once even if several co-owners attend. If both
    // modalities exist, attribute it to direct attendance, never to both.
    if (owners.some(directCount)) presentUnits += p.units;
    else if (owners.some((owner) => owner.mode === "represented")) representedUnits += p.units;
  }
  return {
    people,
    guests,
    coefficients: {
      total: total / 10000,
      present: presentUnits / 10000,
      represented: representedUnits / 10000,
      percent: missing ? null : percent(presentUnits + representedUnits, total),
      missing,
      unassigned,
    },
  };
}

const threshold = (value) => {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)
    throw issue("Introduce un porcentaje entre 0 y 100 o deja el umbral sin configurar.");
  return value;
};

function evaluate(totals, requirement) {
  const compare = (actual, min) => (actual == null || min == null ? null : actual >= min);
  return {
    people: compare(totals?.people.percent, requirement.peoplePercent),
    coefficients: compare(totals?.coefficients?.percent, requirement.coefficientPercent),
  };
}

function announcedSecondCall(post) {
  const announced = Date.parse(meetingNoticeSnapshot(post)?.secondCallAt);
  if (Number.isFinite(announced)) return announced;
  const gap = post.meeting?.notice?.secondCallMinutes;
  const start = Date.parse(post.startsAt);
  return Number.isInteger(gap) && Number.isFinite(start) ? start + gap * 60000 : null;
}

export function saveMeetingQuorum(post, input, actorId) {
  if (
    !calls.includes(input?.call) ||
    typeof input.matter !== "string" ||
    !input.matter.trim() ||
    input.matter.trim().length > 200
  )
    throw issue("Selecciona la convocatoria e indica el asunto o criterio del quórum.");
  const secondCallAt = announcedSecondCall(post);
  if (input.call === "second" && secondCallAt != null && Date.now() < secondCallAt)
    throw Object.assign(
      issue("Todavía no puede registrarse el quórum: la segunda convocatoria no ha comenzado.", 409),
      { code: "meeting-second-call-not-started" },
    );
  const { census, participants } = register(post);
  const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (input.thresholds != null && !isObject(input.thresholds))
    throw issue("Los umbrales de convocatoria no son válidos.");
  const thresholds = Object.fromEntries(
    calls.map((call) => {
      const rule = input.thresholds?.[call];
      if (rule != null && !isObject(rule))
        throw issue("Los umbrales de convocatoria no son válidos.");
      const coefficientPercent = threshold(rule?.coefficientPercent ?? null);
      if (census?.regime === "asociacion" && coefficientPercent != null)
        throw issue("El censo de socios no aplica coeficientes de participación.");
      return [
        call,
        {
          peoplePercent: threshold(rule?.peoplePercent ?? null),
          coefficientPercent,
        },
      ];
    }),
  );
  const totals = attendanceTotals(census, participants);
  const record = {
    call: input.call,
    matter: input.matter.trim(),
    thresholds,
    // Keep the list and the total from the same observation for the acta.
    // Legacy names shown in the live register are not historic evidence.
    participants: census ? participants : null,
    totals,
    comparison: evaluate(totals, thresholds[input.call]),
  };
  db.prepare(
    `INSERT INTO meeting_quorum_records(postId,data,recordedAt,recordedBy)
     VALUES (?,?,?,?) ON CONFLICT(postId) DO UPDATE SET
      data=excluded.data,recordedAt=excluded.recordedAt,recordedBy=excluded.recordedBy`,
  ).run(post.id, JSON.stringify(record), new Date().toISOString(), actorId);
}

/**
 * Private DTO for management and for preparing an acta. If publishing an
 * acta, select only the fields appropriate for its intended recipients.
 * The current count and the count last recorded for a call are independent.
 */
export function readMeetingAttendance(post, user, data = policyData()) {
  if (
    post?.type !== "meeting" ||
    !data.communities.some((c) => c.id === post.communityId) ||
    !canManageMeetingAttendance(user, post.communityId, data) ||
    meetingAttendanceTransferred(post.id)
  )
    return null;
  const { census, censusStatus, capturedAt, participants } = register(post);
  const saved = db
    .prepare("SELECT data,recordedAt,recordedBy FROM meeting_quorum_records WHERE postId=?")
    .get(post.id);
  const secondCallAt = announcedSecondCall(post);
  return {
    censusStatus,
    capturedAt,
    regime: census?.regime ?? null,
    participants,
    totals: attendanceTotals(census, participants),
    secondCallAt: secondCallAt == null ? null : new Date(secondCallAt).toISOString(),
    canRecordSecondCall: secondCallAt == null || Date.now() >= secondCallAt,
    recordedQuorum: saved
      ? { ...JSON.parse(saved.data), recordedAt: saved.recordedAt, recordedBy: saved.recordedBy }
      : null,
    notice:
      "El quórum es informativo. No certifica la validez de la constitución ni calcula mayorías. Contrasta los datos y umbrales con la normativa y la asesoría.",
  };
}
