import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "custom-reports-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const admin = db.prepare("SELECT * FROM users WHERE usuario='super_admin'").get();
const { default: router } = await import("../../src/routes/custom-reports.js");
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  const userType = req.headers["x-user"];
  req.user =
    userType === "other"
      ? { ...admin, id: "other-admin" }
      : userType === "resident"
        ? { ...admin, id: "resident", rol: "user" }
        : admin;
  next();
});
app.use("/", router);
app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  assert.equal(path.dirname(directory), tmpdir());
  rmSync(directory, { recursive: true, force: true });
});

const definition = {
  tableId: "report_population",
  columns: ["communityName", "owners", "activeTenants"],
  filters: {},
  sort: { key: "communityName", dir: "asc" },
  groupBy: null,
};
async function request(pathname, { method = "GET", body, user = "admin" } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(user === "admin" ? {} : { "x-user": user }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get("content-type") || "";
  return {
    response,
    data: contentType.includes("application/json") ? await response.json() : null,
    text: contentType.includes("application/json") ? "" : await response.text(),
  };
}

test("custom reports: catalog, preview, save, update, duplicate, export and delete", async () => {
  const catalog = await request("/catalog");
  assert.equal(catalog.response.status, 200);
  const population = catalog.data.find((entry) => entry.id === "report_population");
  assert.ok(population.columns.some((column) => column.key === "owners"));
  assert.ok(population.filters.includes("communityId"));
  assert.ok(population.formulas && population.source && population.scope);

  const draftPreview = await request("/preview", { method: "POST", body: { config: definition } });
  assert.equal(draftPreview.response.status, 200);
  assert.ok(draftPreview.data.rows.length > 0);

  const firstPreviewRow = draftPreview.data.rows[0];
  const draftExport = await request("/export", {
    method: "POST",
    body: {
      config: definition,
      format: "csv",
      itemIds: [firstPreviewRow.id],
    },
  });
  assert.equal(draftExport.response.status, 200);
  assert.ok(draftExport.text.includes(firstPreviewRow.communityName));
  if (
    draftPreview.data.rows[1] &&
    draftPreview.data.rows[1].communityName !== firstPreviewRow.communityName
  )
    assert.ok(!draftExport.text.includes(draftPreview.data.rows[1].communityName));

  const created = await request("/", {
    method: "POST",
    body: { name: "Censo de prueba", description: "Resumen permitido", config: definition },
  });
  assert.equal(created.response.status, 201);
  const id = created.data.id;
  assert.equal(created.data.version, 1);

  const list = await request("/");
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].name, "Censo de prueba");

  const preview = await request(`/${id}/preview`, { method: "POST", body: {} });
  assert.equal(preview.response.status, 200);
  assert.ok(preview.data.rows[0].communityName);

  const updated = await request(`/${id}`, {
    method: "PUT",
    body: {
      name: "Censo actualizado",
      description: "Versionado",
      config: { ...definition, columns: ["communityName", "properties"] },
    },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.data.version, 2);

  const duplicate = await request(`/${id}/duplicate`, { method: "POST", body: { name: "Copia" } });
  assert.equal(duplicate.response.status, 201);
  assert.equal(duplicate.data.config.columns[0], "communityName");

  const exported = await request(`/${id}/export`, {
    method: "POST",
    body: { format: "csv" },
  });
  assert.equal(exported.response.status, 200);
  assert.match(exported.response.headers.get("content-disposition"), /attachment/);
  assert.match(exported.text, /Comunidad/);

  const deleted = await request(`/${duplicate.data.id}`, { method: "DELETE" });
  assert.equal(deleted.response.status, 200);
  assert.equal((await request("/")).data.items.length, 1);
  const auditCount = db
    .prepare("SELECT COUNT(*) AS count FROM access_audit WHERE action LIKE 'custom-report-%'")
    .get().count;
  assert.ok(auditCount >= 6);
});

test("custom reports: validates catalog fields and isolates reports by owner", async () => {
  const invalidColumns = await request("/", {
    method: "POST",
    body: {
      name: "Inválido",
      description: "",
      config: { ...definition, columns: ["passwordHash"] },
    },
  });
  assert.equal(invalidColumns.response.status, 400);

  const invalidFilters = await request("/preview", {
    method: "POST",
    body: {
      config: { ...definition, filters: { sql: "SELECT * FROM users" } },
    },
  });
  assert.equal(invalidFilters.response.status, 400);

  const listAsOther = await request("/", { user: "other" });
  assert.deepEqual(listAsOther.data.items, []);

  const forbidden = await request("/catalog", { user: "resident" });
  assert.equal(forbidden.response.status, 403);

  const owned = await request("/", {
    method: "POST",
    body: { name: "Solo mío", description: "", config: definition },
  });
  assert.equal(owned.response.status, 201);
  const missing = await request(`/${owned.data.id}`, { user: "other" });
  assert.equal(missing.response.status, 404);
});
