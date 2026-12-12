import { db, getSettings } from "./db.js";
import { queueUploadCleanup, processFeeProofCleanup } from "./fee-proof-cleanup.js";

export const ARCHIVE_RETENTION_MIN_MONTHS = 12;
export const ARCHIVE_RETENTION_MAX_MONTHS = 120;
export const ARCHIVE_RETENTION_DEFAULT_MONTHS = 72;

export function archiveRetentionMonths(value) {
  const months = Number(value ?? getSettings().retencionArchivosBorradoMeses);
  if (!Number.isFinite(months)) return ARCHIVE_RETENTION_DEFAULT_MONTHS;
  return Math.min(
    ARCHIVE_RETENTION_MAX_MONTHS,
    Math.max(ARCHIVE_RETENTION_MIN_MONTHS, Math.round(months)),
  );
}

export function archiveRetentionCutoff(months, now = Date.now()) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff.toISOString();
}

// Hijos de la publicación que se conservan en el JSON del archivo. Al vencer
// el plazo se borran también para no dejar votos, asistencia ni adjuntos vivos.
const POST_TABLES = [
  "communication_recipients",
  "communication_comments",
  "communication_ballots",
  "communication_voting_census",
  "communication_files",
  "communication_audit",
  "communication_outbox",
  "meeting_ballot_channel",
  "meeting_vote_policy",
  "meeting_vote_proxies",
  "meeting_notice_accounts",
  "meeting_notice_snapshots",
  "meeting_attendance_census",
  "meeting_attendance_entries",
  "meeting_quorum_records",
  "meeting_minutes_vote_drafts",
  "meeting_minutes_vote_final",
  "meeting_minutes_versions",
];

function json(value) {
  try {
    return JSON.parse(value || "{}");
  } catch {
    return {};
  }
}

function ids(value) {
  return Array.isArray(value) ? value.map((item) => item?.id).filter(Boolean) : [];
}

function deletePostData(postIds) {
  if (!postIds.length) return;
  const posts = JSON.stringify(postIds);
  for (const table of POST_TABLES)
    db.prepare(`DELETE FROM ${table} WHERE postId IN (SELECT value FROM json_each(?))`).run(posts);

  const electionIds = db
    .prepare(
      "SELECT id FROM meeting_election_elections WHERE postId IN (SELECT value FROM json_each(?))",
    )
    .all(posts)
    .map((row) => row.id);
  if (electionIds.length) {
    const elections = JSON.stringify(electionIds);
    for (const table of [
      "meeting_election_mandates",
      "meeting_election_ballots",
      "meeting_election_candidates",
      "meeting_election_electors",
    ])
      db.prepare(
        `DELETE FROM ${table} WHERE electionId IN (SELECT value FROM json_each(?))`,
      ).run(elections);
    db.prepare("DELETE FROM meeting_election_elections WHERE id IN (SELECT value FROM json_each(?))").run(
      elections,
    );
  }
  db.prepare(
    "DELETE FROM meeting_election_audit WHERE postId IN (SELECT value FROM json_each(?))",
  ).run(posts);

  const agreementIds = db
    .prepare(
      `SELECT id FROM meeting_agreements
       WHERE postId IN (SELECT value FROM json_each(?))
          OR originPostId IN (SELECT value FROM json_each(?))`,
    )
    .all(posts, posts)
    .map((row) => row.id);
  if (agreementIds.length) {
    const agreements = JSON.stringify(agreementIds);
    db.prepare(
      "DELETE FROM meeting_agreement_corrections WHERE agreementId IN (SELECT value FROM json_each(?))",
    ).run(agreements);
    db.prepare(
      "DELETE FROM meeting_agreements WHERE id IN (SELECT value FROM json_each(?))",
    ).run(agreements);
  }
  db.prepare("DELETE FROM meeting_agreement_transfers WHERE postId IN (SELECT value FROM json_each(?))").run(
    posts,
  );
  db.prepare("DELETE FROM communication_posts WHERE id IN (SELECT value FROM json_each(?))").run(posts);
}

/**
 * Borra los archivos de borrado avanzado cuyo plazo venció. La copia, sus
 * documentos y sus publicaciones se eliminan en una transacción. Los archivos
 * de disco se encolan para limpieza y se procesan después del commit.
 */
export function purgeExpiredCascadeArchives({ now = Date.now(), limit = 20, dryRun = false } = {}) {
  if (db.isTransaction)
    throw new Error("La purga de archivos debe ejecutarse fuera de una transacción.");
  const months = archiveRetentionMonths();
  const cutoff = archiveRetentionCutoff(months, now);
  const rows = db
    .prepare(
      "SELECT id,createdAt,data FROM cascade_archives WHERE createdAt < ? ORDER BY createdAt,id LIMIT ?",
    )
    .all(cutoff, limit);
  if (dryRun) return { purged: 0, wouldPurge: rows.length, files: 0, months, cutoff };
  let purged = 0;
  let files = 0;
  for (const row of rows) {
    const archive = json(row.data);
    const postIds = ids(archive.posts);
    const documents = db
      .prepare(
        "SELECT storedName FROM documents WHERE entityType='cascade_archive' AND entityId=?",
      )
      .all(row.id);
    db.exec("BEGIN IMMEDIATE");
    try {
      deletePostData(postIds);
      db.prepare("DELETE FROM documents WHERE entityType='cascade_archive' AND entityId=?").run(
        row.id,
      );
      db.prepare("DELETE FROM document_folders WHERE entityType='cascade_archive' AND entityId=?").run(
        row.id,
      );
      db.prepare("DELETE FROM cascade_archives WHERE id=?").run(row.id);
      for (const document of documents)
        if (document.storedName) {
          queueUploadCleanup(document.storedName);
          files += 1;
        }
      db.prepare(
        `INSERT INTO access_audit
          (createdAt,actorId,actorName,action,resourceType,resourceId,outcome,method,route,ip,details)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        new Date(now).toISOString(),
        "system",
        "Sistema",
        "cascade-archive.purged",
        "cascade_archive",
        row.id,
        "success",
        "PURGE",
        "archive-retention",
        "",
        JSON.stringify({ months, cutoff, documents: documents.length }),
      );
      db.exec("COMMIT");
      purged += 1;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const cleanup = processFeeProofCleanup();
  return { purged, files, cleanup, months, cutoff };
}
