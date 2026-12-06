import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { meetingAttendanceTransferred } from "./meeting-attendance.js";
import {
  audit,
  ballotWeights,
  canModerate,
  ensureVotingCensus,
  mayVote,
  pollOpen,
  pollRule,
  postById,
  problem,
  transaction,
  votingCensus,
  votingCoefficientProblem,
} from "./communication-store.js";

export function managesMeetingVote(user, post) {
  return canModerate(user, post.communityId);
}

const isMeetingVote = (post) =>
  post.type === "meeting" && post.poll?.type === "vote" && post.poll.electorate === "owners";

function meetingCensus(post) {
  const census =
    isMeetingVote(post) && !meetingAttendanceTransferred(post.id) ? votingCensus(post) : null;
  return census?.meeting ? census : null;
}

function requireMeetingVote(post) {
  const census = meetingCensus(post);
  if (!census)
    throw problem("La votación de junta requiere un censo fijado al publicar la reunión.", 409);
  if (!pollOpen(post)) throw problem("La votación está cerrada.", 409);
  return census;
}

function votersFor(census) {
  const voters = new Map();
  for (const owner of census.owners) {
    const voter = voters.get(owner.userId);
    if (voter) voter.invited ||= owner.invited;
    else
      voters.set(owner.userId, {
        id: owner.userId,
        name: owner.name,
        withoutAccount: owner.withoutAccount,
        invited: owner.invited,
        suspended: owner.suspended,
      });
  }
  return voters;
}

function ballotsFor(post) {
  return db
    .prepare(
      `
    SELECT b.userId,b.choices,b.weight,b.weightFrozen,b.createdAt,c.channel,c.actorId
    FROM communication_ballots b
    LEFT JOIN meeting_ballot_channel c ON c.postId=b.postId AND c.voterId=b.userId
    WHERE b.postId=? ORDER BY b.rowid
  `,
    )
    .all(post.id);
}

function invited(post, userId) {
  return Boolean(
    db
      .prepare(
        `
    SELECT 1 FROM communication_recipients r JOIN users u ON u.id=r.userId
    WHERE r.postId=? AND r.userId=? AND u.activo=1
  `,
      )
      .get(post.id, userId),
  );
}

function proxyPolicy(post) {
  const row = db
    .prepare(
      `
    SELECT warningLimit,allowOtherInvitees FROM meeting_vote_policy WHERE postId=?
  `,
    )
    .get(post.id);
  return {
    warningLimit: row?.warningLimit || null,
    allowOtherInvitees: Boolean(row?.allowOtherInvitees),
  };
}

function canBeProxy(post, voter, userId, policy) {
  if (!invited(post, userId)) return false;
  return voter
    ? !voter.suspended && (voter.invited || policy.allowOtherInvitees)
    : policy.allowOtherInvitees;
}

function legalChoices(poll, choices) {
  if (
    !Array.isArray(choices) ||
    !choices.length ||
    new Set(choices).size !== choices.length ||
    (!poll.multiple && choices.length !== 1) ||
    choices.some((c) => !Number.isInteger(c) || c < 0 || c >= poll.options.length)
  )
    throw problem("Selecciona opciones válidas.");
}

export function castCommunicationBallot(
  post,
  actor,
  choices,
  { channel = "online", voterId } = {},
) {
  const subject = channel === "online" ? actor.id : voterId;
  try {
    transaction(() => {
      const current = postById(post.id);
      if (!current || !pollOpen(current)) throw problem("La consulta está cerrada.", 409);
      if (current.type === "meeting" && meetingAttendanceTransferred(current.id))
        throw problem("La votación de una junta trasladada ya no admite cambios.", 409);
      legalChoices(current.poll, choices);
      if (channel === "online") {
        if (!mayVote(actor, current))
          throw problem("No tienes derecho a voto en esta consulta.", 403);
      } else {
        if (channel === "room" && !managesMeetingVote(actor, current))
          throw problem("No tienes permiso para registrar votos en sala.", 403);
        const census = requireMeetingVote(current);
        const voters = votersFor(census);
        const voter = voters.get(subject);
        if (!voter || !voter.invited || voter.suspended)
          throw problem("La persona no tiene derecho a voto en el censo de esta junta.", 403);
        if (channel === "room" && Date.now() < Date.parse(current.startsAt))
          throw problem("El registro de votos en sala se habilita al comenzar la reunión.", 409);
        if (
          channel === "proxy" &&
          (!canBeProxy(current, voters.get(actor.id), actor.id, proxyPolicy(current)) ||
            !db
              .prepare(
                `
              SELECT 1 FROM meeting_vote_proxies
              WHERE postId=? AND principalId=? AND proxyId=? AND revokedAt=''
            `,
              )
              .get(current.id, subject, actor.id))
        )
          throw problem("No tienes una delegación activa de esta persona.", 403);
      }

      const existing = ballotsFor(current);
      if (existing.some((b) => b.userId === subject))
        throw Object.assign(problem("Ya hay un voto registrado. Se conserva el primero.", 409), {
          duplicateBallot: true,
        });
      const coefficientProblem = votingCoefficientProblem(current);
      if (coefficientProblem) throw problem(coefficientProblem, 409);
      ensureVotingCensus(current);
      const weight =
        ballotWeights(current, [...existing, { userId: subject }]).weights.get(subject) || 0;
      db.prepare(
        `
        INSERT INTO communication_ballots (postId,userId,choices,createdAt,weight,weightFrozen)
        VALUES (?,?,?,?,?,1)
      `,
      ).run(current.id, subject, JSON.stringify(choices), new Date().toISOString(), weight);
      if (meetingCensus(current)) {
        db.prepare(
          `
          INSERT INTO meeting_ballot_channel (postId,voterId,channel,actorId) VALUES (?,?,?,?)
        `,
        ).run(current.id, subject, channel, actor.id);
        audit(current.id, actor.id, `meeting-vote-${channel}`);
      }
    });
  } catch (error) {
    if (error.duplicateBallot && meetingCensus(post))
      audit(post.id, actor.id, "meeting-vote-duplicate");
    throw error;
  }
}

export function updateProxyPolicy(post, actor, input) {
  if (!managesMeetingVote(actor, post))
    throw problem("No tienes permiso para configurar las delegaciones.", 403);
  const warningLimit = input?.warningLimit;
  if (
    (warningLimit !== null &&
      (!Number.isInteger(warningLimit) || warningLimit < 1 || warningLimit > 10000)) ||
    typeof input?.allowOtherInvitees !== "boolean"
  )
    throw problem("Indica un límite de aviso entero positivo, o déjalo vacío.");
  transaction(() => {
    const current = postById(post.id);
    requireMeetingVote(current);
    if (Date.now() >= Date.parse(current.startsAt))
      throw problem("Solo puedes cambiar las reglas de delegación antes de la reunión.", 409);
    if (db.prepare("SELECT 1 FROM meeting_vote_proxies WHERE postId=?").get(current.id))
      throw problem("La regla queda fijada al registrar la primera delegación.", 409);
    db.prepare(
      `
      INSERT INTO meeting_vote_policy (postId,warningLimit,allowOtherInvitees) VALUES (?,?,?)
      ON CONFLICT(postId) DO UPDATE SET warningLimit=excluded.warningLimit,
        allowOtherInvitees=excluded.allowOtherInvitees
    `,
    ).run(current.id, warningLimit ?? 0, Number(input.allowOtherInvitees));
    audit(current.id, actor.id, "meeting-proxy-policy");
  });
}

export function grantMeetingProxy(post, actor, input) {
  if (input?.principalId !== undefined && input.principalId !== actor.id)
    throw problem("Solo puedes delegar tu propio derecho a voto en esta junta.", 403);
  const proxyId = input?.proxyId;
  const reference = input?.reference ?? "";
  if (
    typeof proxyId !== "string" ||
    !proxyId ||
    proxyId.length > 200 ||
    proxyId === actor.id ||
    typeof reference !== "string" ||
    reference.trim().length > 500
  )
    throw problem("Selecciona a otra persona e indica una referencia de hasta 500 caracteres.");
  return transaction(() => {
    const current = postById(post.id);
    const voters = votersFor(requireMeetingVote(current));
    if (!mayVote(actor, current))
      throw problem("Solo puedes delegar tu propio derecho a voto en esta junta.", 403);
    const policy = proxyPolicy(current);
    if (!canBeProxy(current, voters.get(proxyId), proxyId, policy))
      throw problem("Esa persona no puede representar a otros participantes de esta junta.", 403);
    if (
      db
        .prepare("SELECT 1 FROM communication_ballots WHERE postId=? AND userId=?")
        .get(current.id, actor.id)
    )
      throw problem("Tu voto ya está registrado y no se puede delegar.", 409);
    if (
      db
        .prepare(
          "SELECT 1 FROM meeting_vote_proxies WHERE postId=? AND principalId=? AND revokedAt=''",
        )
        .get(current.id, actor.id)
    )
      throw problem("Revoca la delegación activa antes de registrar otra.", 409);
    const id = randomUUID();
    db.prepare(
      `
      INSERT INTO meeting_vote_proxies (id,postId,principalId,proxyId,reference,grantedAt)
      VALUES (?,?,?,?,?,?)
    `,
    ).run(id, current.id, actor.id, proxyId, reference.trim(), new Date().toISOString());
    const { n } = db
      .prepare(
        `
      SELECT COUNT(*) AS n FROM meeting_vote_proxies WHERE postId=? AND proxyId=? AND revokedAt=''
    `,
      )
      .get(current.id, proxyId);
    audit(current.id, actor.id, "meeting-proxy-granted");
    return {
      id,
      warning:
        policy.warningLimit && n > policy.warningLimit
          ? `Esta persona supera el límite de aviso configurado (${policy.warningLimit} representaciones).`
          : "",
    };
  });
}

export function revokeMeetingProxy(post, actor, id) {
  transaction(() => {
    const current = postById(post.id);
    requireMeetingVote(current);
    const active = db
      .prepare(
        `
      SELECT principalId FROM meeting_vote_proxies WHERE postId=? AND id=? AND revokedAt=''
    `,
      )
      .get(current.id, id);
    if (!active || active.principalId !== actor.id)
      throw problem("Solo puedes revocar una delegación activa propia.", 403);
    db.prepare("UPDATE meeting_vote_proxies SET revokedAt=? WHERE id=?").run(
      new Date().toISOString(),
      id,
    );
    audit(current.id, actor.id, "meeting-proxy-revoked");
  });
}

export function meetingVoteSummary(post) {
  const census = meetingCensus(post);
  if (!census) return null;
  const ballots = ballotsFor(post);
  const { weights } = ballotWeights(post, ballots);
  const round = (n) => Math.round(n * 1e6) / 1e6;
  const rule = pollRule(post);
  const voterIds = [...votersFor(census).values()]
    .filter((voter) => !voter.suspended)
    .map((voter) => voter.id);
  const { weights: censusWeights } = ballotWeights(
    post,
    voterIds.map((userId) => ({ userId })),
  );
  const censusTotal = [...censusWeights.values()].reduce((sum, weight) => sum + weight, 0);
  const byChannel = { online: 0, room: 0, proxy: 0 };
  const counts = post.poll.options.map(() => 0);
  for (const ballot of ballots) {
    byChannel[ballot.channel || "online"]++;
    for (const choice of JSON.parse(ballot.choices))
      counts[choice] += weights.get(ballot.userId) || 0;
  }
  // Solo las votaciones con estas opciones explícitas admiten una comparación binaria.
  const options = post.poll.options.map((o) =>
    o
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, ""),
  );
  const yes = options.indexOf("a favor");
  const no = options.indexOf("en contra");
  const abstain = options.indexOf("abstencion");
  let majority = null;
  if (
    !post.poll.multiple &&
    yes !== -1 &&
    no !== -1 &&
    options.length === (abstain === -1 ? 2 : 3)
  ) {
    const type = rule.mayoriaOrdinaria;
    const denominator = type === "simple" ? counts[yes] + counts[no] : censusTotal;
    const fraction = type === "tres_quintos" ? 0.6 : type === "unanimidad" ? 1 : 0.5;
    const strict = type === "simple" || type === "absoluta";
    const rawThreshold = denominator * fraction;
    const gap = counts[yes] - rawThreshold;
    const tolerance = 16 * Number.EPSILON * Math.max(1, denominator);
    const actual = round(counts[yes]);
    majority = {
      type,
      denominator: round(denominator),
      basis: type === "simple" ? "votos a favor y en contra" : "censo habilitado al publicar",
      threshold: round(rawThreshold),
      strict,
      meetsThreshold: denominator > 0 && (strict ? gap > tolerance : gap >= -tolerance),
      yes: actual,
      no: round(counts[no]),
      abstention: abstain < 0 ? 0 : round(counts[abstain]),
    };
  }
  return { counts: counts.map(round), censusTotal: round(censusTotal), byChannel, majority };
}

export function meetingProxyHistory(post) {
  const census = meetingCensus(post);
  if (!census) return [];
  const voters = votersFor(census);
  const name = displayName(voters);
  return db
    .prepare(
      `
    SELECT id,principalId,proxyId,reference,grantedAt,revokedAt
    FROM meeting_vote_proxies WHERE postId=? ORDER BY grantedAt,id
  `,
    )
    .all(post.id)
    .map((row) => ({
      ...row,
      principal: name(row.principalId),
      proxy: name(row.proxyId),
    }));
}

function displayName(voters) {
  const user = db.prepare("SELECT nombre,apellido,usuario FROM users WHERE id=?");
  return (id) => {
    if (voters.has(id)) return voters.get(id).name;
    const row = user.get(id);
    return row ? `${row.nombre} ${row.apellido}`.trim() || row.usuario : "Cuenta eliminada";
  };
}

export function meetingVoteDetails(post, actor, canParticipate) {
  const census = meetingCensus(post);
  if (!census) return null;
  const manager = managesMeetingVote(actor, post);
  if (!manager && !canParticipate) return null;
  const voters = votersFor(census);
  const name = displayName(voters);
  const open = pollOpen(post);
  const history = meetingProxyHistory(post);
  const ballots = ballotsFor(post);
  const posted = new Set(ballots.map((ballot) => ballot.userId));
  const policy = proxyPolicy(post);
  const ownVote = canParticipate && mayVote(actor, post);
  const mine = history.filter((r) => r.principalId === actor.id || r.proxyId === actor.id);
  const active = mine.some((r) => !r.revokedAt && r.principalId === actor.id);
  const possibleProxies =
    open && ownVote && !active && !posted.has(actor.id)
      ? db
          .prepare("SELECT userId FROM communication_recipients WHERE postId=?")
          .all(post.id)
          .map((r) => r.userId)
          .filter((id) => id !== actor.id && canBeProxy(post, voters.get(id), id, policy))
          .map((id) => ({ id, name: name(id) }))
      : [];
  return {
    stats: !open || post.poll.resultsLive ? meetingVoteSummary(post) : null,
    canRecordRoom: manager && open && Date.now() >= Date.parse(post.startsAt),
    canConfigureProxy:
      manager && open && history.length === 0 && Date.now() < Date.parse(post.startsAt),
    policy,
    possibleProxies,
    proxies: (manager ? history : mine).map((row) => ({
      ...row,
      canRevoke: open && row.principalId === actor.id && !row.revokedAt,
      canVote:
        open &&
        canParticipate &&
        row.proxyId === actor.id &&
        !row.revokedAt &&
        !posted.has(row.principalId) &&
        canBeProxy(post, voters.get(actor.id), actor.id, policy),
    })),
    roomVoters:
      manager && open
        ? [...voters.values()].filter(
            (voter) => voter.invited && !voter.suspended && !posted.has(voter.id),
          )
        : [],
    // Outside management, show aggregate figures only, never individual choices.
    channels: manager
      ? ballots.map((ballot) => ({
          voter: name(ballot.userId),
          channel: ballot.channel || "online",
          weight: ballot.weight,
          at: ballot.createdAt,
        }))
      : undefined,
  };
}
