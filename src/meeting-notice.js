import { db } from "./db.js";
import {
  DEFAULT_SECOND_CALL_MINUTES,
  MAX_NOTICE_DAYS,
  NOTICE_TYPES,
  noticeDefaultDays,
  noticeMinimumDays,
  noticeMinimumSecondCall,
  noticeSecondCallTimingError,
  noticeTiming,
} from "../public/js/features/meeting-notice-rules.js";

export function normalizeMeetingNotice(value, post, config, problem, previous) {
  if (value == null || value === false) return null;
  if (
    post.type !== "meeting" ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.type !== "string" ||
    !Object.hasOwn(NOTICE_TYPES, value.type)
  )
    throw problem("Elige un tipo de convocatoria formal válido para la reunión.");

  const baseline = noticeMinimumDays(value.type, config.regimen);
  const minimumDays =
    value.minimumDays ??
    (previous?.type === value.type ? previous.minimumDays : undefined) ??
    noticeDefaultDays(value.type, config.regimen, config.convocatorias);
  if (!Number.isInteger(minimumDays) || minimumDays < baseline || minimumDays > MAX_NOTICE_DAYS)
    throw problem(
      `El plazo de referencia debe estar entre ${baseline} y ${MAX_NOTICE_DAYS} días naturales.`,
    );

  const minimumGap = noticeMinimumSecondCall(config.regimen);
  const secondCallMinutes =
    value.secondCallMinutes ?? previous?.secondCallMinutes ?? DEFAULT_SECOND_CALL_MINUTES;
  if (
    !Number.isInteger(secondCallMinutes) ||
    secondCallMinutes < minimumGap ||
    secondCallMinutes > 14400
  )
    throw problem(
      `La segunda convocatoria debe ser entre ${minimumGap} y 14.400 minutos después de la primera.`,
    );
  const secondCallError = noticeSecondCallTimingError(
    post.startsAt,
    post.endsAt,
    secondCallMinutes,
  );
  if (secondCallError) throw problem(secondCallError);

  const timing = noticeTiming(
    post.startsAt,
    new Date(Math.max(Date.parse(post.publishAt), Date.now())).toISOString(),
    minimumDays,
  );
  return { type: value.type, minimumDays, secondCallMinutes, timing };
}

const trimmed = (value) => (typeof value === "string" ? value.trim() : value);
const normalizedDate = (value) =>
  !value
    ? ""
    : typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(value) &&
        Number.isFinite(Date.parse(value))
      ? new Date(value).toISOString()
      : value;
const set = (values = []) =>
  Array.isArray(values) && values.every((id) => typeof id === "string")
    ? [...new Set(values)].sort()
    : values;

function lockedFields(post) {
  const { meeting, poll, audience } = post;
  const notice = meeting?.notice;
  return {
    communityId: trimmed(post.communityId),
    type: post.type,
    title: trimmed(post.title),
    body: trimmed(post.body),
    priority: post.priority,
    publishAt: normalizedDate(post.publishAt),
    startsAt: normalizedDate(post.startsAt),
    endsAt: normalizedDate(post.endsAt),
    archiveAt: normalizedDate(post.archiveAt),
    pinned: post.pinned === true,
    commentsEnabled: post.commentsEnabled === true,
    receiptRequired: post.receiptRequired === true,
    reminderMinutes: Number(post.reminderMinutes || 0),
    channels: set(post.channels),
    audience: audience
      ? {
          mode: audience.mode,
          ownerIds: set(audience.ownerIds),
          tenantIds: set(audience.tenantIds),
          propertyIds: set(audience.propertyIds),
          includeResidents: audience.includeResidents === true,
        }
      : null,
    meeting: meeting
      ? {
          kind: meeting.kind || (notice ? "junta" : "informativa"),
          location: trimmed(meeting.location || ""),
          url: trimmed(meeting.url || ""),
          agenda: trimmed(meeting.agenda || ""),
          notice: notice
            ? {
                type: notice.type,
                minimumDays: notice.minimumDays,
                secondCallMinutes: notice.secondCallMinutes,
              }
            : null,
        }
      : null,
    poll: poll
      ? {
          type: poll.type,
          question: trimmed(poll.question),
          options: Array.isArray(poll.options) ? poll.options.map(trimmed) : poll.options,
          electorate: poll.electorate,
          multiple: poll.multiple === true,
          resultsLive: poll.resultsLive === true,
          closesAt: normalizedDate(poll.closesAt),
        }
      : null,
  };
}

export function checkMeetingNoticeEdit(input, old, problem) {
  if (!old?.distributed) return;
  if (old.meeting?.notice) {
    // Los acuerdos/tareas y el cierre de consultas se gestionan fuera del
    // contenido convocado. Cancelar es posible; reactivar no lo es.
    if (
      JSON.stringify(lockedFields(input)) === JSON.stringify(lockedFields(old)) &&
      (input.status === old.status || (old.status === "published" && input.status === "cancelled"))
    )
      return;
  } else if (input.meeting?.notice == null || input.meeting.notice === false) {
    return;
  }
  throw Object.assign(
    problem(
      "La convocatoria publicada no se puede modificar. Cancélala y crea una nueva para conservar el historial.",
      409,
    ),
    { code: "meeting-notice-locked" },
  );
}

export function ensureMeetingNoticeSnapshot(
  post,
  community,
  { recipients, unlinked, members },
  now,
) {
  const notice = post.meeting?.notice;
  if (!notice) return;
  const publishedAt = new Date(now).toISOString();
  const timing = noticeTiming(post.startsAt, publishedAt, notice.minimumDays);
  const owners = new Set(members.owners);
  const files = db
    .prepare(
      "SELECT id,name FROM communication_files WHERE postId=? AND kind='attachment' ORDER BY createdAt,id",
    )
    .all(post.id);
  const snapshot = {
    postVersion: post.version,
    communityId: post.communityId,
    communityName: community.name,
    publishedAt,
    title: post.title,
    body: post.body,
    startsAt: post.startsAt,
    endsAt: post.endsAt,
    secondCallAt: new Date(
      Date.parse(post.startsAt) + notice.secondCallMinutes * 60000,
    ).toISOString(),
    location: post.meeting.location,
    url: post.meeting.url,
    agenda: post.meeting.agenda,
    question: post.poll?.question || "",
    notice: { ...notice, timing },
    audience: post.audience,
    channels: post.channels,
    receiptRequired: post.receiptRequired,
    files,
    // Congela identidades, sin duplicar nombres ni información de contacto.
    unlinked: unlinked.map((profile) => ({
      profileId: profile.id,
      profileType: owners.has(profile) ? "owner" : "tenant",
    })),
  };
  if (
    !db
      .prepare("INSERT OR IGNORE INTO meeting_notice_snapshots VALUES (?,?)")
      .run(post.id, JSON.stringify(snapshot)).changes
  )
    return;
  const account = db.prepare("INSERT INTO meeting_notice_accounts(postId,userId) VALUES (?,?)");
  for (const recipient of recipients) account.run(post.id, recipient.id);
  db.prepare(
    "UPDATE communication_posts SET data=json_set(data,'$.meeting.notice.timing',json(?)) WHERE id=?",
  ).run(JSON.stringify(timing), post.id);
}

export function meetingNoticeSnapshot(post) {
  const row = db.prepare("SELECT data FROM meeting_notice_snapshots WHERE postId=?").get(post.id);
  if (!row) return null;
  const snapshot = JSON.parse(row.data);
  // Una reasignación administrativa no autoriza leer el histórico privado
  // de los destinatarios de la comunidad que emitió la convocatoria.
  return snapshot.communityId === post.communityId ? snapshot : null;
}

export function meetingNoticeDistribution(post, snapshot) {
  const byRecipient = new Map();
  for (const delivery of db
    .prepare(
      "SELECT userId,channel,state,createdAt,updatedAt FROM communication_outbox WHERE postId=? AND kind='publication' ORDER BY createdAt,id",
    )
    .all(post.id)) {
    const { userId, channel, ...evidence } = delivery;
    if (!byRecipient.has(userId)) byRecipient.set(userId, new Map());
    byRecipient.get(userId).set(channel, evidence);
  }
  const accounts = db
    .prepare(
      `SELECT a.userId,a.readAt,a.receiptAt,
       COALESCE(NULLIF(TRIM(u.nombre || ' ' || u.apellido),''),u.usuario,'Cuenta eliminada') AS name
     FROM meeting_notice_accounts a LEFT JOIN users u ON a.userId=u.id
     WHERE a.postId=? ORDER BY name,a.userId`,
    )
    .all(post.id)
    .map((row) => ({
      ...row,
      availableAt: snapshot.publishedAt,
      channels: snapshot.channels.map((channel) => ({
        channel,
        ...(byRecipient.get(row.userId)?.get(channel) || {
          state: "not_queued",
          createdAt: "",
          updatedAt: "",
        }),
      })),
    }));
  const owners = db.prepare("SELECT name,surname FROM owners WHERE id=?");
  const tenants = db.prepare("SELECT name,surname FROM tenants WHERE id=?");
  const withoutAccount = snapshot.unlinked.map((profile) => {
    const member = (profile.profileType === "owner" ? owners : tenants).get(profile.profileId);
    return {
      ...profile,
      name: member
        ? `${member.name} ${member.surname}`.trim() || "Perfil sin nombre"
        : "Perfil retirado",
      state: "outside_app_pending",
    };
  });
  return {
    publishedAt: snapshot.publishedAt,
    postVersion: snapshot.postVersion,
    status: post.status,
    receiptRequired: snapshot.receiptRequired,
    accounts,
    withoutAccount,
  };
}
