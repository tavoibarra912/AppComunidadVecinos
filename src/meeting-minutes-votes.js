import { createHash } from "node:crypto";
import { ballotWeights, pollOpen, pollRule, problem } from "./communication-store.js";
import { db } from "./db.js";

// Huella del recuento, no del estado de la publicación: editar el texto o
// cerrar manualmente una votación ya vencida no altera la evidencia.
export function minutesVoteFingerprint(post) {
  const poll = post.poll;
  if (poll?.type !== "vote") return null;
  if (pollOpen(post)) return null;
  // El mismo orden del escrutinio: el primer voto puede representar la copropiedad.
  const ballots = db
    .prepare(
      `
    SELECT b.userId,b.choices,b.weight,b.weightFrozen,c.channel
    FROM communication_ballots b
    LEFT JOIN meeting_ballot_channel c ON c.postId=b.postId AND c.voterId=b.userId
    WHERE b.postId=? ORDER BY b.rowid
  `,
    )
    .all(post.id);
  const { weights, weighted, rule } = ballotWeights(post, ballots);
  return createHash("sha256")
    .update(
      JSON.stringify([
        post.id,
        post.communityId,
        poll.question,
        poll.options,
        poll.electorate,
        poll.multiple,
        pollRule(post),
        rule,
        weighted,
        ballots.map((ballot) => [
          ballot.userId,
          JSON.parse(ballot.choices),
          weights.get(ballot.userId),
          ballot.channel,
        ]),
      ]),
    )
    .digest("hex");
}

export function rememberDraftVote(post, version, previousVersion) {
  const fingerprint =
    previousVersion == null
      ? minutesVoteFingerprint(post)
      : draftFingerprint(post, previousVersion);
  if (fingerprint)
    db.prepare(
      `
      INSERT INTO meeting_minutes_vote_drafts(postId,communityId,version,fingerprint) VALUES (?,?,?,?)
    `,
    ).run(post.id, post.communityId, version, fingerprint);
}

function draftFingerprint(post, version) {
  return db
    .prepare(
      `
    SELECT fingerprint FROM meeting_minutes_vote_drafts
    WHERE postId=? AND communityId=? AND version=?
  `,
    )
    .get(post.id, post.communityId, version)?.fingerprint;
}

export function requireCurrentDraftVote(post, version) {
  const saved = draftFingerprint(post, version);
  const fingerprint = minutesVoteFingerprint(post);
  if ((post.poll?.type === "vote" && !fingerprint) || (saved ?? null) !== fingerprint)
    throw problem(
      "El recuento cambió o no consta en este borrador. Genera un borrador nuevo antes de publicar.",
      409,
    );
}

export function rememberPublishedVote(post, fileId) {
  const fingerprint = minutesVoteFingerprint(post);
  if (fingerprint)
    db.prepare(
      "INSERT INTO meeting_minutes_vote_final(postId,fileId,fingerprint) VALUES (?,?,?)",
    ).run(post.id, fileId, fingerprint);
}

export function publishedMinutesMatchVote(
  post,
  fileId,
  fingerprint = minutesVoteFingerprint(post),
) {
  if (!fingerprint) return false;
  return (
    db
      .prepare(
        `
    SELECT fingerprint FROM meeting_minutes_vote_final WHERE postId=? AND fileId=?
  `,
      )
      .get(post.id, fileId)?.fingerprint === fingerprint
  );
}
