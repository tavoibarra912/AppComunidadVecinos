import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "archive-retention-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const {
  archiveRetentionMonths,
  archiveRetentionCutoff,
  purgeExpiredCascadeArchives,
} = await import("../../src/archive-retention.js");

const uploads = process.env.APP_UPLOADS_DIR;
const monthsAgo = (months) => {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString();
};

function archive(id, createdAt, { postId = `post-${id}`, storedName = `${id}.pdf` } = {}) {
  db.prepare(
    "INSERT INTO cascade_archives (id,createdAt,actorId,communityIds,data) VALUES (?,?,?,?,?)",
  ).run(
    id,
    createdAt,
    "actor",
    JSON.stringify(["com-old"]),
    JSON.stringify({ posts: [{ id: postId }], entities: [] }),
  );
  db.prepare(
    "INSERT INTO communication_posts (id,communityId,data,createdBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
  ).run(postId, `archive:${id}`, "{}", "actor", createdAt, createdAt);
  db.prepare(
    "INSERT INTO communication_ballots (postId,userId,choices,createdAt,weight,weightFrozen) VALUES (?,?,?,?,?,1)",
  ).run(postId, "voter", "[0]", createdAt, 10);
  db.prepare(
    "INSERT INTO communication_files (id,postId,name,mime,content,kind,final,createdAt,createdBy) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(`file-${id}`, postId, "acta.pdf", "application/pdf", Buffer.from("%PDF"), "minutes", 1, createdAt, "actor");
  db.prepare(
    `INSERT INTO documents
      (id,entityType,entityId,folderId,category,fileName,fileType,fileSize,uploadedAt,uploadedBy,uploadedByName,storedName)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    `doc-${id}`,
    "cascade_archive",
    id,
    "",
    "document",
    "acta.pdf",
    "application/pdf",
    4,
    createdAt,
    "",
    "",
    storedName,
  );
  db.prepare(
    "INSERT INTO document_folders (id,entityType,entityId,parentId,name,nameKey,icon,category,createdAt,createdBy,createdByName) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    `folder-${id}`,
    "cascade_archive",
    id,
    "",
    "Actas",
    "actas",
    "folder",
    "document",
    createdAt,
    "",
    "",
  );
  writeFileSync(path.join(uploads, storedName), "%PDF");
  return { postId, storedName };
}

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("purga los archivos de borrado vencidos y conserva los recientes", () => {
  const old = archive("old", monthsAgo(73));
  const recent = archive("recent", new Date().toISOString(), { storedName: "recent.pdf" });
  const preview = purgeExpiredCascadeArchives({ dryRun: true });
  assert.equal(preview.wouldPurge, 1);
  assert.ok(db.prepare("SELECT 1 FROM cascade_archives WHERE id='old'").get());
  const result = purgeExpiredCascadeArchives();
  assert.equal(result.purged, 1);
  assert.equal(result.files, 1);
  assert.equal(
    db.prepare("SELECT 1 FROM cascade_archives WHERE id='old'").get(),
    undefined,
  );
  assert.ok(db.prepare("SELECT 1 FROM cascade_archives WHERE id='recent'").get());
  assert.equal(db.prepare("SELECT 1 FROM documents WHERE id='doc-old'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM document_folders WHERE id='folder-old'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM communication_posts WHERE id=?").get(old.postId), undefined);
  assert.equal(
    db.prepare("SELECT 1 FROM communication_files WHERE id='file-old'").get(),
    undefined,
  );
  assert.equal(
    db.prepare("SELECT 1 FROM communication_ballots WHERE postId=?").get(old.postId),
    undefined,
  );
  assert.equal(existsSync(path.join(uploads, old.storedName)), false);
  assert.ok(db.prepare("SELECT 1 FROM documents WHERE id='doc-recent'").get());
  assert.equal(existsSync(path.join(uploads, recent.storedName)), true);
  assert.ok(
    db
      .prepare("SELECT 1 FROM access_audit WHERE action='cascade-archive.purged' AND resourceId='old'")
      .get(),
  );
});

test("el plazo configurado sustituye al valor por defecto", () => {
  db.prepare(
    "INSERT INTO settings (id,data) VALUES ('general',?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(JSON.stringify({ retencionArchivosBorradoMeses: 24 }));
  archive("old-24", monthsAgo(25));
  archive("recent-24", monthsAgo(23));
  const result = purgeExpiredCascadeArchives();
  assert.equal(result.months, 24);
  assert.equal(result.purged, 1);
  assert.equal(db.prepare("SELECT 1 FROM cascade_archives WHERE id='old-24'").get(), undefined);
  assert.ok(db.prepare("SELECT 1 FROM cascade_archives WHERE id='recent-24'").get());
});

test("los meses fuera de rango se limitan a 12 y 120", () => {
  assert.equal(archiveRetentionMonths(1), 12);
  assert.equal(archiveRetentionMonths(999), 120);
  assert.equal(archiveRetentionMonths(72), 72);
  assert.equal(
    archiveRetentionCutoff(12, Date.UTC(2027, 0, 1)),
    new Date(Date.UTC(2026, 0, 1)).toISOString(),
  );
});
