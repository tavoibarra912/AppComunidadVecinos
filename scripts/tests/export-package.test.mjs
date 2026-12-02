import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-package-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { seedDemoFees } = await import("../../src/seed-fees.js");
// El paquete consulta recibos de servicios: asegura las migraciones de columnas
// antes de sembrar las cuotas demo.
await import("../../src/services.js");
const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "development";
seedDemoFees();
process.env.NODE_ENV = previousNodeEnv;
const { buildExportPackage } = await import("../../src/export-package.js");
const admin = db.prepare("SELECT * FROM users WHERE usuario='super_admin'").get();
const communityId = "com-seed-1";

after(() => {
  db.close();
  assert.equal(path.dirname(directory), tmpdir());
  rmSync(directory, { recursive: true, force: true });
});

const readJson = async (zip, file) => JSON.parse(await zip.file(file).async("string"));

test("paquete completo: ZIP con JSON, CSV, README, manifiesto y cuadre de recibos", async () => {
  const result = await buildExportPackage({ user: admin, scope: "community", communityId });
  assert.match(result.filename, /^paquete-community-com-seed-1-\d{8}\.zip$/);
  const zip = await JSZip.loadAsync(result.buffer);
  for (const file of [
    "manifest.json",
    "README.md",
    "json/community-config.json",
    "json/communities.json",
    "json/owners.json",
    "json/properties.json",
    "json/tenants.json",
    "json/receipts.json",
    "csv/receipts.csv",
  ])
    assert.ok(zip.file(file), `falta ${file}`);

  const manifest = await readJson(zip, "manifest.json");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.scope.type, "community");
  assert.equal(manifest.scope.communityId, communityId);
  assert.equal(manifest.currency, "EUR");
  assert.ok(manifest.blocks.some((block) => block.block === "owners"));
  assert.ok(manifest.blocks.some((block) => block.block === "properties"));
  assert.ok(!zip.file("json/users.json"), "el paquete de comunidad no debe incluir usuarios");
  assert.equal(zip.file("json/report_financial.json"), null, "no debe exportar agregados");
  assert.match(await zip.file("README.md").async("string"), /Versión de esquema/);

  const properties = await readJson(zip, "json/properties.json");
  assert.ok(properties.rows.every((row) => "ownerPercentages" in row));
  const owners = await readJson(zip, "json/owners.json");
  assert.ok(owners.rows.every((row) => "iban" in row));

  const receipts = await readJson(zip, "json/receipts.json");
  const active = receipts.rows.filter((row) => row.status !== "Anulado");
  assert.ok(active.length > 0, "la prueba necesita recibos demo");
  assert.equal(manifest.totals.receipts.count, active.length);
  assert.equal(
    manifest.totals.receipts.amount,
    Number(active.reduce((sum, row) => sum + (Number(row.amount) || 0), 0).toFixed(2)),
  );
  const csv = await zip.file("csv/receipts.csv").async("string");
  assert.match(csv, /Comunidad \/ inmueble/);
  assert.match(csv, /Importe \(€\)/);

  const audit = db
    .prepare("SELECT * FROM access_audit WHERE action='export.package' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(audit.outcome, "success");
  const details = JSON.parse(audit.details);
  assert.equal(details.scope, "community");
  assert.ok(details.blocks.includes("receipts"));
  assert.equal(details.communityId, communityId);
});

test("paquete completo: omite bloques sin permiso y los declara", async () => {
  db.prepare("INSERT OR REPLACE INTO roles(id,nombre,permisos) VALUES(?,?,?)").run(
    "package-limited",
    "package-limited",
    JSON.stringify(["export:read", "community:read", "community:export"]),
  );
  const limited = { ...admin, rol: "package-limited" };
  const result = await buildExportPackage({ user: limited, scope: "community", communityId });
  const zip = await JSZip.loadAsync(result.buffer);
  const manifest = await readJson(zip, "manifest.json");
  assert.ok(manifest.blocks.some((block) => block.block === "communities"));
  assert.ok(manifest.omitted.some((block) => block.block === "owners"));
  assert.equal(zip.file("json/owners.json"), null);
  assert.equal(zip.file("json/receipts.json"), null);
  await assert.rejects(
    buildExportPackage({ user: limited, scope: "platform" }),
    { status: 403 },
  );
});

test("paquete completo: aísla comunidades y añade los bloques de plataforma solo al superadmin", async () => {
  const isolated = await buildExportPackage({
    user: admin,
    scope: "community",
    communityId: "com-seed-2",
  });
  const zip = await JSZip.loadAsync(isolated.buffer);
  const communities = await readJson(zip, "json/communities.json");
  assert.equal(communities.rows.length, 1);
  assert.equal(communities.rows[0].id, "com-seed-2");

  const platform = await buildExportPackage({ user: admin, scope: "platform" });
  const platformZip = await JSZip.loadAsync(platform.buffer);
  const manifest = await readJson(platformZip, "manifest.json");
  assert.equal(manifest.scope.type, "platform");
  assert.ok(platformZip.file("json/users.json"));
  assert.ok(platformZip.file("json/roles.json"));
  assert.ok(platformZip.file("json/audit.json"));
  assert.ok(platformZip.file("json/platform-communities.json"));
});

test("paquete completo: un propietario con inmuebles en dos comunidades no arrastra la otra", async () => {
  const ownerId = "own-seed-1";
  const homePropertyId = "prop-seed-1";
  const crossPropertyId = "prop-cross-community-2";
  const owner = db.prepare("SELECT * FROM owners WHERE id=?").get(ownerId);
  assert.ok(owner, "la prueba necesita el propietario demo");

  db.prepare(
    `INSERT INTO properties
       (id, communityId, communityName, ownerIds, ownerPercentages, propertyType, plot,
        address, cadastralRef, registryNumber, floor, door, areaM2, participationCoef,
        propertyUse, city, province, postalCode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crossPropertyId,
    "com-seed-2",
    "Edificio Los Olivos",
    JSON.stringify([ownerId]),
    JSON.stringify({ [ownerId]: 100 }),
    "vivienda",
    "Piso Cruzado 99",
    "Avenida de Otra Comunidad, 99",
    "CROSS-COMMUNITY-99",
    "999",
    "9",
    "C",
    "90",
    "9.0000",
    "residencial",
    "Pozuelo de Alarcón",
    "Madrid",
    "28224",
  );
  db.prepare("UPDATE owners SET propertyIds=? WHERE id=?").run(
    JSON.stringify([...new Set([...JSON.parse(owner.propertyIds || "[]"), crossPropertyId])]),
    ownerId,
  );

  const insertDocument = db.prepare(
    `INSERT INTO documents
       (id, entityType, entityId, folderId, category, fileName, fileType, fileSize,
        uploadedAt, uploadedBy, uploadedByName, storedName)
     VALUES (?, ?, ?, '', 'document', ?, 'application/pdf', 123, ?, 'admin', 'Administrador', ?)`,
  );
  insertDocument.run(
    "doc-cross-owner",
    "owner",
    ownerId,
    "Documento del titular en dos comunidades.pdf",
    "2026-12-02T10:00:00.000Z",
    "stored-doc-cross-owner",
  );
  insertDocument.run(
    "doc-cross-property-2",
    "property",
    crossPropertyId,
    "Documento privado de la otra comunidad.pdf",
    "2026-12-02T10:01:00.000Z",
    "stored-doc-cross-property-2",
  );

  const first = await buildExportPackage({
    user: admin,
    scope: "community",
    communityId: "com-seed-1",
  });
  const firstZip = await JSZip.loadAsync(first.buffer);
  const firstOwners = await readJson(firstZip, "json/owners.json");
  const firstOwner = firstOwners.rows.find((row) => row.id === ownerId);
  assert.ok(firstOwner, "el propietario debe seguir en su comunidad de origen");
  assert.deepEqual(firstOwner.propertyIds, [homePropertyId]);
  assert.deepEqual(firstOwner.communityIds, ["com-seed-1"]);
  assert.equal(firstOwner.communityId, "com-seed-1");
  assert.equal(firstOwner.community, "Residencial Peñarrubia");
  assert.equal(firstOwner.propertyId, homePropertyId);
  assert.equal(firstOwner.plot, "Parcela 14");
  assert.ok(!firstOwner.properties.includes("Piso Cruzado 99"));
  assert.equal(firstOwner.documents, undefined, "no debe incluir adjuntos embebidos");

  const firstDocuments = await readJson(firstZip, "json/documents.json");
  const firstOwnerDocument = firstDocuments.rows.find((row) => row.id === "doc-cross-owner");
  assert.ok(firstOwnerDocument, "el documento del titular debe estar en su comunidad");
  assert.equal(firstOwnerDocument.communityId, "com-seed-1");
  assert.deepEqual(firstOwnerDocument.communityIds, ["com-seed-1"]);
  assert.ok(
    !firstDocuments.rows.some((row) => row.id === "doc-cross-property-2"),
    "el documento del inmueble de la otra comunidad no debe viajar",
  );

  const second = await buildExportPackage({
    user: admin,
    scope: "community",
    communityId: "com-seed-2",
  });
  const secondZip = await JSZip.loadAsync(second.buffer);
  const secondOwners = await readJson(secondZip, "json/owners.json");
  const secondOwner = secondOwners.rows.find((row) => row.id === ownerId);
  assert.ok(secondOwner, "el propietario debe aparecer en la segunda comunidad");
  assert.deepEqual(secondOwner.propertyIds, [crossPropertyId]);
  assert.deepEqual(secondOwner.communityIds, ["com-seed-2"]);
  assert.equal(secondOwner.communityId, "com-seed-2");
  assert.equal(secondOwner.community, "Edificio Los Olivos");
  assert.equal(secondOwner.plot, "Piso Cruzado 99");
  assert.ok(!secondOwner.properties.includes("Parcela 14"));

  const secondDocuments = await readJson(secondZip, "json/documents.json");
  assert.ok(secondDocuments.rows.some((row) => row.id === "doc-cross-property-2"));
  assert.deepEqual(
    secondDocuments.rows.find((row) => row.id === "doc-cross-owner").communityIds,
    ["com-seed-2"],
  );
});
