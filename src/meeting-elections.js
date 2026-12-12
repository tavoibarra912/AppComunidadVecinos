import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { problem } from "./communication-store.js";
import { readFrozenMeetingCensus } from "./meeting-attendance.js";

export const ELECTION_NOTICE =
  "Resultado del cómputo configurado. No declara la validez jurídica de la elección.";
export const WEIGHT_SCALE = 1000000;
const timestamp = () => new Date().toISOString();
const parse = (value) => JSON.parse(value);
const roleColumns = "id, name, seats, active";

function log({ communityId, postId = null, electionId = null }, actor, action, details = {}) {
  db.prepare("INSERT INTO meeting_election_audit VALUES (?,?,?,?,?,?,?,?)").run(
    randomUUID(),
    communityId,
    postId,
    electionId,
    actor.id,
    action,
    JSON.stringify(details),
    timestamp(),
  );
}

export function electionRoles(communityId) {
  return db
    .prepare(
      `SELECT ${roleColumns} FROM meeting_election_roles WHERE communityId=? ORDER BY nameKey`,
    )
    .all(communityId)
    .map((role) => ({ ...role, active: !!role.active }));
}

export function saveElectionRole(communityId, actor, body, id) {
  const { name, seats, active = true } = body || {};
  const displayName = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!displayName || displayName.length > 100)
    throw problem("Indica un nombre de cargo de hasta 100 caracteres.");
  if (!Number.isInteger(seats) || seats < 1 || seats > 20 || typeof active !== "boolean")
    throw problem("Indica entre 1 y 20 puestos y un estado válido.");
  const prior = id
    ? db
        .prepare(`SELECT ${roleColumns} FROM meeting_election_roles WHERE id=? AND communityId=?`)
        .get(id, communityId)
    : null;
  if (id && !prior) throw problem("Cargo no encontrado.", 404);
  const nameKey = displayName.normalize("NFKC").toLocaleLowerCase("es");
  const duplicate = db
    .prepare("SELECT id FROM meeting_election_roles WHERE communityId=? AND nameKey=?")
    .get(communityId, nameKey);
  if (duplicate && duplicate.id !== id) throw problem("Ya existe un cargo con ese nombre.", 409);
  const role = { id: id || randomUUID(), name: displayName, seats, active };
  if (prior)
    db.prepare(
      "UPDATE meeting_election_roles SET name=?,nameKey=?,seats=?,active=? WHERE id=? AND communityId=?",
    ).run(displayName, nameKey, seats, Number(active), id, communityId);
  else
    db.prepare("INSERT INTO meeting_election_roles VALUES (?,?,?,?,?,?)").run(
      role.id,
      communityId,
      displayName,
      nameKey,
      seats,
      Number(active),
    );
  log({ communityId }, actor, prior ? "role-updated" : "role-created", {
    before: prior ? { ...prior, active: !!prior.active } : null,
    after: role,
  });
  return role;
}

const isDate = (value) => {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export function meetingElectionCensus(post) {
  const census = readFrozenMeetingCensus(post.id);
  // Una distribución tardía no acredita quién podía votar cuando se reunió la junta.
  return census &&
    Date.parse(census.capturedAt) <= Date.parse(census.scheduledEndsAt || post.endsAt)
    ? census
    : null;
}

function frozenElectors(post, weightUnit) {
  const census = meetingElectionCensus(post);
  if (!census)
    throw problem(
      "La reunión no tiene un censo histórico congelado. Convoca una nueva reunión para celebrar elecciones.",
      409,
    );
  const invited = new Set(
    census.invitedUserIds ||
      db
        .prepare("SELECT userId FROM communication_recipients WHERE postId=?")
        .all(post.id)
        .map(({ userId }) => userId),
  );
  const profiles = census.participants.filter(({ ownerId }) => ownerId);
  const suspended = new Set(
    profiles.filter(({ votingSuspended }) => votingSuspended).map(({ userId }) => userId),
  );
  const byOwner = new Map(profiles.map((profile) => [profile.ownerId, profile]));
  const accounts = new Map();
  for (const { ownerId, userId, name } of profiles) {
    if (!userId || !invited.has(userId) || suspended.has(userId)) continue;
    if (!accounts.has(userId))
      accounts.set(userId, {
        userId,
        profiles: [],
        weight: weightUnit === "account" ? WEIGHT_SCALE : 0,
      });
    accounts.get(userId).profiles.push({ ownerId, name });
  }
  if (weightUnit === "coefficient") {
    if (census.regime === "asociacion")
      throw problem("En una asociación, la elección se computa por cuenta socia.", 409);
    if (
      census.properties.some(
        ({ units, ownerIds }) =>
          !units || !ownerIds.length || ownerIds.some((id) => !byOwner.has(id)),
      ) ||
      census.properties.reduce((sum, { units }) => sum + units, 0) !== 1000000
    )
      throw problem(
        "El censo congelado no tiene titulares y coeficientes completos que sumen 100 %.",
        409,
      );
    // El criterio de cuota individual no transfiere peso de no invitados,
    // ausentes o suspendidos a otros copropietarios. No es un voto delegado.
    for (const { units, ownerIds, ownerPercentages } of census.properties) {
      const shares = ownerIds.map((id) => {
        const share = Number(ownerPercentages?.[id]);
        return Number.isFinite(share) && share > 0 ? Math.round(share * 10000) : 0;
      });
      const specified = shares.reduce((sum, share) => sum + share, 0);
      const unknown = shares.filter((share) => !share).length;
      if ((!unknown && specified !== 1000000) || (unknown > 0 && specified >= 1000000))
        throw problem("El censo congelado contiene un reparto de copropiedad incoherente.", 409);
      const remainder = unknown ? (1000000 - specified) / unknown : 0;
      ownerIds.forEach((id, index) => {
        const elector = accounts.get(byOwner.get(id).userId);
        if (elector)
          elector.weight += Math.floor(
            (units * (WEIGHT_SCALE / 10000) * (shares[index] || remainder)) / 1000000,
          );
      });
    }
  }
  return {
    createdAt: census.capturedAt,
    electors: [...accounts.values()].filter(({ weight }) => weight > 0),
  };
}

export function createElection(post, actor, body) {
  const { roleId, method, tieRule, termStart, termEnd, weightUnit } = body || {};
  const manualClose =
    body?.manualClose === true || body?.manualClose === "on" || body?.manualClose === "true";
  if (!["plurality", "absolute"].includes(method) || !["pending", "runoff"].includes(tieRule))
    throw problem("Selecciona un método y una regla de empate.");
  if (!["account", "coefficient"].includes(weightUnit))
    throw problem("Selecciona una unidad de peso.");
  if (!isDate(termStart) || !isDate(termEnd) || termStart >= termEnd)
    throw problem("Indica fechas válidas; el fin del mandato debe ser posterior al inicio.");
  if (typeof roleId !== "string") throw problem("Selecciona un cargo.");
  const role = db
    .prepare("SELECT * FROM meeting_election_roles WHERE id=? AND communityId=?")
    .get(roleId, post.communityId);
  if (!role) throw problem("Cargo no encontrado.", 404);
  if (!role.active) throw problem("El cargo está desactivado.", 409);
  if (method === "absolute" && role.seats !== 1)
    throw problem("La mayoría absoluta con segunda vuelta requiere un cargo de un único puesto.");
  const census = frozenElectors(post, weightUnit);
  if (!census.electors.length)
    throw problem("La reunión no tiene electores habilitados en su censo congelado.", 409);
  if (
    db
      .prepare("SELECT 1 FROM meeting_election_elections WHERE postId=? AND roleId=?")
      .get(post.id, role.id)
  )
    throw problem("Ya existe una elección para este cargo en la reunión.", 409);
  const electionId = randomUUID();
  db.prepare(
    `INSERT INTO meeting_election_elections
      (id,postId,communityId,roleId,roleName,seats,method,tieRule,termStart,termEnd,censusAt,weightUnit,status,round,manualClose,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'nominations',1,?,?)`,
  ).run(
    electionId,
    post.id,
    post.communityId,
    role.id,
    role.name,
    role.seats,
    method,
    tieRule,
    termStart,
    termEnd,
    census.createdAt,
    weightUnit,
    manualClose ? 1 : 0,
    timestamp(),
  );
  const insert = db.prepare("INSERT INTO meeting_election_electors VALUES (?,?,?,?)");
  for (const { userId, profiles, weight } of census.electors)
    insert.run(electionId, userId, JSON.stringify(profiles), weight);
  log(context(post, electionId), actor, "election-created", {
    roleId,
    roleName: role.name,
    seats: role.seats,
    method,
    tieRule,
    termStart,
    termEnd,
    weightUnit,
    manualClose,
    censusAt: census.createdAt,
    electorCount: census.electors.length,
  });
  return electionId;
}

const context = (post, electionId) => ({
  communityId: post.communityId,
  postId: post.id,
  electionId,
});
const findElector = (election, actor) =>
  db
    .prepare(
      "SELECT profiles,weight FROM meeting_election_electors WHERE electionId=? AND userId=?",
    )
    .get(election.id, actor.id);
const electionScope = `
  FROM meeting_election_elections e
  JOIN communication_posts p ON p.id=e.postId AND p.communityId=e.communityId
  WHERE e.postId=? AND NOT EXISTS (SELECT 1 FROM meeting_attendance_transfers WHERE postId=p.id)`;
export function findElection(postId, electionId) {
  const election = db.prepare(`SELECT e.* ${electionScope} AND e.id=?`).get(postId, electionId);
  if (!election) throw problem("Elección no encontrada.", 404);
  return election;
}
const electionRows = (postId) =>
  db.prepare(`SELECT e.* ${electionScope} ORDER BY e.createdAt,e.id`).all(postId);
const allCandidates = (election) =>
  db
    .prepare(
      `SELECT id,userId,ownerId,name,acceptedAt FROM meeting_election_candidates
       WHERE electionId=? ORDER BY name,id`,
    )
    .all(election.id);

function eligible(election, actor) {
  const elector = findElector(election, actor);
  if (!elector)
    throw problem("Tu cuenta no figura como habilitada en el censo de la elección.", 403);
  return elector;
}

export function acceptCandidacy(post, election, actor, body) {
  const { ownerId, accepted, userId } = body || {};
  if (userId !== undefined && userId !== actor.id)
    throw problem("Solo puedes presentar tu propia candidatura.", 403);
  const elector = eligible(election, actor);
  const profile = parse(elector.profiles).find((p) => p.ownerId === ownerId);
  if (!profile)
    throw problem("Solo puedes presentar una candidatura de tu propia ficha censada.", 403);
  if (election.status !== "nominations") throw problem("Las candidaturas están cerradas.", 409);
  if (accepted !== true) throw problem("Debes aceptar expresamente la candidatura.");
  const now = timestamp();
  const result = db
    .prepare(
      "INSERT INTO meeting_election_candidates VALUES (?,?,?,?,?,?) ON CONFLICT(electionId,userId) DO NOTHING",
    )
    .run(election.id, randomUUID(), actor.id, profile.ownerId, profile.name, now);
  if (!result.changes) throw problem("Ya has presentado tu candidatura para este cargo.", 409);
  log(context(post, election.id), actor, "candidacy-accepted", { ownerId });
}

export function withdrawCandidacy(post, election, actor) {
  eligible(election, actor);
  if (election.status !== "nominations") throw problem("Las candidaturas están cerradas.", 409);
  const result = db
    .prepare("DELETE FROM meeting_election_candidates WHERE electionId=? AND userId=?")
    .run(election.id, actor.id);
  if (!result.changes) throw problem("No tienes una candidatura que retirar.", 409);
  log(context(post, election.id), actor, "candidacy-withdrawn");
}

const votingClosedBySchedule = (post, election) =>
  !election.manualClose && post.endsAt && Date.now() >= Date.parse(post.endsAt);

export function openElectionRound(post, election, actor, round) {
  const next = election.status === "nominations" ? 1 : election.status === "runoff_pending" ? 2 : 0;
  if (round !== next || !next) throw problem("No se puede abrir esta vuelta.", 409);
  if (votingClosedBySchedule(post, election))
    throw problem(
      "La reunión terminó y la votación se cerró. Convoca la elección con cierre manual para votar después.",
      409,
    );
  if (next === 1 && !allCandidates(election).length)
    throw problem("Debe haber al menos una candidatura aceptada.", 409);
  db.prepare("UPDATE meeting_election_elections SET status='voting',round=? WHERE id=?").run(
    round,
    election.id,
  );
  log(context(post, election.id), actor, "round-opened", { round });
}

function currentCandidates(election, candidates) {
  if (election.round === 1) return candidates;
  const finalists = new Set(parse(election.result).runoff);
  return candidates.filter((candidate) => finalists.has(candidate.id));
}

export function castElectionBallot(post, election, actor, body) {
  const { round, candidateId, userId } = body || {};
  if (userId !== undefined && userId !== actor.id)
    throw problem("Solo puedes emitir tu propio voto.", 403);
  const { weight } = eligible(election, actor);
  if (election.status !== "voting" || round !== election.round)
    throw problem("Esta vuelta no admite votos. Actualiza la elección.", 409);
  if (votingClosedBySchedule(post, election))
    throw problem(
      "La votación se cerró al terminar la reunión. La elección debe tener cierre manual para votar después.",
      409,
    );
  if (
    candidateId !== null &&
    !currentCandidates(election, allCandidates(election)).some((c) => c.id === candidateId)
  )
    throw problem("La candidatura no está admitida en esta vuelta.");
  const result = db
    .prepare(
      "INSERT INTO meeting_election_ballots VALUES (?,?,?,?,?,?) ON CONFLICT(electionId,round,userId) DO NOTHING",
    )
    .run(election.id, round, actor.id, candidateId, weight, timestamp());
  if (!result.changes) throw problem("Ya has votado para este cargo en esta vuelta.", 409);
  log(context(post, election.id), actor, "ballot-cast", { round });
}

function tally(election, candidates) {
  const totals = new Map(candidates.map(({ id }) => [id, { votes: 0, weight: 0 }]));
  const stats = { round: election.round, weight: 0, ballots: 0, blankWeight: 0, blankVotes: 0 };
  const rows = db
    .prepare(
      `SELECT candidateId,COUNT(*) AS votes,SUM(weight) AS weight
       FROM meeting_election_ballots WHERE electionId=? AND round=? GROUP BY candidateId`,
    )
    .all(election.id, election.round);
  for (const { candidateId, votes, weight } of rows) {
    stats.ballots += votes;
    stats.weight += weight;
    if (candidateId === null) {
      stats.blankVotes = votes;
      stats.blankWeight = weight;
    } else totals.set(candidateId, { votes, weight });
  }
  const absolute = election.round === 1 && election.method === "absolute";
  return {
    ...stats,
    criterion: absolute ? "absolute" : "plurality",
    // Los votos en blanco entran en el denominador de la mayoría absoluta.
    minimumWeight: absolute ? Math.floor(stats.weight / 2) + 1 : null,
    candidates: candidates
      .map(({ id, name }) => ({ id, name, ...totals.get(id) }))
      .sort(
        (a, b) =>
          b.weight - a.weight || a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id),
      ),
  };
}

function standings(election, round, seats) {
  const supported = round.candidates.filter((candidate) => candidate.weight > 0);
  const winners = [];
  let tied = [];
  let runoff = [];
  if (round.criterion === "absolute") {
    if (supported[0]?.weight >= round.minimumWeight) winners.push(supported[0].id);
    else if (supported.length && round.candidates.length > 1) {
      // Dos plazas de finalista; todos los empatados en el corte pasan.
      const cutoff = round.candidates[1].weight;
      runoff = round.candidates.filter((c) => c.weight >= cutoff).map((c) => c.id);
    }
  } else {
    for (let i = 0; i < supported.length && winners.length < seats;) {
      let end = i + 1;
      while (supported[end]?.weight === supported[i].weight) end += 1;
      const group = supported.slice(i, end).map((c) => c.id);
      if (group.length > seats - winners.length) {
        tied = group;
        if (round.round === 1 && election.tieRule === "runoff") runoff = group;
        break;
      }
      winners.push(...group);
      i = end;
    }
  }
  return { winners, tied, runoff };
}

export function closeElectionRound(post, election, actor, round) {
  if (election.status !== "voting" || round !== election.round)
    throw problem("No se puede cerrar esta vuelta.", 409);
  const candidates = allCandidates(election);
  const count = tally(election, currentCandidates(election, candidates));
  const previous = round === 2 ? parse(election.result) : null;
  const firstWinners = previous?.elected || [];
  const { winners, tied, runoff } = standings(
    election,
    count,
    election.seats - firstWinners.length,
  );
  const elected = [...firstWinners, ...winners];
  const result = {
    rounds: [...(previous?.rounds || []), count],
    elected,
    tied,
    runoff,
    vacantSeats: election.seats - elected.length,
  };
  const closed = !runoff.length;
  const now = timestamp();
  db.prepare("UPDATE meeting_election_elections SET result=?,status=?,closedAt=? WHERE id=?").run(
    JSON.stringify(result),
    closed ? "closed" : "runoff_pending",
    closed ? now : null,
    election.id,
  );
  if (closed) {
    const insert = db.prepare(
      "INSERT INTO meeting_election_mandates VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    for (const candidate of candidates.filter(({ id }) => elected.includes(id))) {
      insert.run(
        election.id,
        candidate.id,
        post.communityId,
        post.id,
        election.roleId,
        election.roleName,
        candidate.ownerId,
        candidate.userId,
        candidate.name,
        election.termStart,
        election.termEnd,
        now,
      );
      log(context(post, election.id), actor, "mandate-recorded", {
        candidateId: candidate.id,
        startsOn: election.termStart,
        endsOn: election.termEnd,
      });
    }
  }
  log(context(post, election.id), actor, closed ? "election-closed" : "runoff-required", { round });
}

function displayResult(result) {
  if (!result) return null;
  const data = parse(result);
  return {
    ...data,
    rounds: data.rounds.map(({ minimumWeight, blankWeight, weight, candidates, ...round }) => ({
      ...round,
      majorityOver: minimumWeight === null ? null : weight / (2 * WEIGHT_SCALE),
      blankWeight: blankWeight / WEIGHT_SCALE,
      weight: weight / WEIGHT_SCALE,
      candidates: candidates.map((candidate) => ({
        ...candidate,
        weight: candidate.weight / WEIGHT_SCALE,
      })),
    })),
  };
}

export function electionDetails(postId, actor, canParticipate, canManage) {
  return electionRows(postId).map((row) => {
    const {
      id,
      roleId,
      roleName,
      seats,
      method,
      tieRule,
      termStart,
      termEnd,
      weightUnit,
      status,
      round,
    } = row;
    const candidates = allCandidates(row);
    const expose = ({ id, name, acceptedAt }) => ({ id, name, acceptedAt });
    const elector = canParticipate ? findElector(row, actor) : null;
    const voted = !!(
      elector &&
      db
        .prepare(
          "SELECT 1 FROM meeting_election_ballots WHERE electionId=? AND round=? AND userId=?",
        )
        .get(id, round, actor.id)
    );
    const ownCandidate = elector ? candidates.find(({ userId }) => userId === actor.id) : null;
    return {
      id,
      roleId,
      roleName,
      seats,
      method,
      tieRule,
      termStart,
      termEnd,
      weightUnit,
      status,
      round,
      manualClose: !!row.manualClose,
      candidates: candidates.map(expose),
      choices: status === "voting" ? currentCandidates(row, candidates).map(expose) : [],
      result: displayResult(row.result),
      ...(elector
        ? {
            self: {
              profiles: parse(elector.profiles),
              weight: elector.weight / WEIGHT_SCALE,
              voted,
              nominated: !!ownCandidate,
            },
          }
        : {}),
      ...(canManage ? { censusAt: row.censusAt } : {}),
    };
  });
}

const mandateColumns =
  "electionId,candidateId,postId,roleId,roleName,name,startsOn,endsOn,recordedAt";
export function mandateHistory(communityId, actor, canManage) {
  return db
    .prepare(
      `SELECT ${mandateColumns} FROM meeting_election_mandates WHERE communityId=?
       ${canManage ? "" : "AND userId=?"} ORDER BY startsOn DESC, recordedAt DESC, roleName, name`,
    )
    .all(communityId, ...(canManage ? [] : [actor.id]))
    .map((mandate) => ({ ...mandate }));
}

/** Integración interna para actas: el llamador debe autorizar el acceso a la reunión. */
export function electionResultsForMinutes(postId) {
  return electionRows(postId)
    .filter((election) => election.status === "closed")
    .map((election) => ({
      id: election.id,
      roleName: election.roleName,
      seats: election.seats,
      method: election.method,
      tieRule: election.tieRule,
      weightUnit: election.weightUnit,
      closedAt: election.closedAt,
      ...displayResult(election.result),
      mandates: db
        .prepare(
          `SELECT ${mandateColumns} FROM meeting_election_mandates WHERE electionId=? ORDER BY name,candidateId`,
        )
        .all(election.id)
        .map((mandate) => ({ ...mandate })),
      notice: ELECTION_NOTICE,
    }));
}
