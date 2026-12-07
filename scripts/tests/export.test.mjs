import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import express from "express";
const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-export-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { exportDataset, previewDataset, getExportableInventory } =
  await import("../../src/export-service.js");
const { EXPORT_INVENTORY } = await import("../../src/export-inventory.js");
// La suite ejecuta decenas de archivos en paralelo y el arranque de los workers
// de exportación compite por CPU. El límite funcional se sigue probando con el
// caso de 1 ms; aquí se amplía para que un arranque lento no simule un agotamiento
// de tiempo de una exportación de dos filas.
for (const entry of Object.values(EXPORT_INVENTORY))
  for (const limit of Object.values(entry.limits)) limit.ms = Math.max(limit.ms, 60_000);
const { generateCsv, generateXlsx } = await import("../../src/export-generators.js");
const { default: router } = await import("../../src/routes/index.js");
const admin = db.prepare("SELECT * FROM users WHERE usuario='super_admin'").get();
const app = express();
app.use(express.json());
app.use("/api", router);
app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  assert.equal(path.dirname(directory), tmpdir());
  rmSync(directory, { recursive: true, force: true });
});
const input = (tableId = "communities", extra = {}) => ({ user: admin, tableId, ...extra });

test("exportación: inventario define permisos, ámbito, columnas, formatos y límites por formato", () => {
  const inventory = getExportableInventory(admin);
  assert.ok(inventory.length >= 18);
  for (const item of inventory) {
    assert.ok(item.readPermission && item.exportPermission && item.scope && item.source);
    assert.ok(item.columns.length);
    for (const format of item.formats) {
      assert.ok(
        item.limits[format].rows > 0 && item.limits[format].bytes > 0 && item.limits[format].ms > 0,
      );
    }
    if (item.id.startsWith("report_")) {
      assert.ok(item.formulas && item.units, `${item.id} formula and unit`);
      assert.ok(item.authorizedRoles?.length, `${item.id} authorized roles`);
      assert.ok(Array.isArray(item.filters), `${item.id} bounded filters`);
    }
  }
});
test("exportación: CSV, XLSX y PDF reales con las mismas filas y columnas elegidas en su orden", async () => {
  const rows = previewDataset(input()).rows;
  const ids = rows
    .slice(0, 2)
    .reverse()
    .map((r) => r.id);
  for (const format of ["csv", "xlsx", "pdf"]) {
    const result = await exportDataset(
      input("communities", {
        format,
        itemIds: ids,
        columns: ["nif", "name"],
        filters: { view: "Filtro de prueba" },
      }),
    );
    assert.equal(result.rowCount, 2);
    if (format === "csv") {
      const text = result.buffer.toString("utf8");
      assert.ok(text.indexOf(rows[1].name) < text.indexOf(rows[0].name));
      assert.match(text, /"NIF";"Comunidad"/);
      assert.ok(text.includes("Filtro de prueba"));
    }
    if (format === "xlsx") {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(result.buffer);
      assert.equal(wb.getWorksheet("Datos").getCell("A2").value, rows[1].nif);
      assert.equal(wb.getWorksheet("Datos").getCell("B3").value, rows[0].name);
      assert.ok(wb.getWorksheet("Metadatos"));
    }
    if (format === "pdf") {
      assert.equal(result.buffer.subarray(0, 5).toString(), "%PDF-");
      assert.equal(
        (result.buffer.toString("latin1").match(/\/Type \/Page\b/g) || []).length,
        1,
        "El pie no debe crear una página vacía",
      );
      assert.match(result.buffer.toString("latin1"), /%%EOF/);
    }
  }
});
test("exportación: conserva agrupación incluso cuando su columna está oculta", async () => {
  const rows = previewDataset(input()).rows.slice(0, 2);
  for (const format of ["csv", "xlsx", "pdf"]) {
    const file = await exportDataset(
      input("communities", {
        format,
        itemIds: rows.map((r) => r.id),
        columns: ["name"],
        groupBy: "city",
      }),
    );
    assert.equal(file.rowCount, 2);
    if (format === "csv") {
      const text = file.buffer.toString("utf8");
      assert.ok(text.includes("Municipio:"));
      assert.ok(text.includes(rows[0].name));
      assert.ok(!text.includes('"Acciones"'));
    }
    if (format === "xlsx") {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(file.buffer);
      const sheet = wb.getWorksheet("Datos");
      assert.equal(sheet.getCell("A1").value, "Comunidad");
      assert.match(sheet.getCell("A2").value, /^Municipio:/);
      assert.equal(sheet.getCell("A3").value, rows[0].name);
      assert.equal(sheet.getRow(3).outlineLevel, 1);
      assert.equal(sheet.columnCount, 1);
    }
    if (format === "pdf") assert.equal(file.buffer.subarray(0, 5).toString(), "%PDF-");
  }
  await assert.rejects(exportDataset(input("communities", { groupBy: "passwordHash" })), {
    status: 400,
  });
});
test("exportación: agrupar no añade campos ocultos ni relaciones fuera de la vista", async () => {
  const noted = previewDataset(input()).rows.find((row) => row.name.includes("\n"));
  assert.ok(noted);
  const file = await exportDataset(
    input("communities", { itemIds: [noted.id], columns: ["address"], groupBy: "name" }),
  );
  assert.ok(
    !file.buffer.toString("utf8").includes(noted.name.split("\n")[1]),
    "Las notas ocultas no forman parte del encabezado del grupo",
  );
  db.prepare("INSERT INTO roles(id,nombre,permisos) VALUES(?,?,?)").run(
    "export-admin-view",
    "export-admin-view",
    JSON.stringify(["admin:users", "admin:export", "export:read"]),
  );
  const reader = { ...admin, rol: "export-admin-view" };
  assert.ok(
    previewDataset(input("users", { user: reader })).rows.every((row) => row.perfiles === "—"),
  );
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify(["admin:roles", "admin:export", "export:read"]),
    "export-admin-view",
  );
  const roles = previewDataset(input("roles", { user: reader })).rows;
  assert.ok(roles.every((row) => row.usuarios === (row.nombre === "export-admin-view" ? 1 : 0)));
});
test("exportación: selección vacía, inválida, columnas desconocidas, filtros y orden se rechazan", async () => {
  await assert.rejects(exportDataset(input("communities", { itemIds: [] })), { status: 422 });
  for (const extra of [
    { filters: null },
    { filters: { inventado: "x" } },
    { sort: { key: "no", dir: "asc" } },
    { sort: { key: "name", dir: "up" } },
    { columns: ["passwordHash"] },
    { columns: [] },
    { itemIds: ["x", "x"] },
  ])
    await assert.rejects(exportDataset(input("communities", extra)), { status: 400 });
  await assert.rejects(exportDataset(input("__proto__")), { status: 404 });
  await assert.rejects(exportDataset(input("communities", { itemIds: ["fuera-de-ambito"] })), {
    status: 409,
  });
});
test("exportación: lectura no concede exportación y los permisos revocados se aplican a la siguiente petición", async () => {
  db.prepare("INSERT INTO roles(id,nombre,permisos) VALUES(?,?,?)").run(
    "export-reader",
    "export-reader",
    JSON.stringify(["community:read"]),
  );
  const reader = { ...admin, id: "export-reader", rol: "export-reader" };
  assert.ok(previewDataset(input("communities", { user: reader })).rows.length);
  assert.equal(getExportableInventory(reader).length, 0);
  await assert.rejects(exportDataset(input("communities", { user: reader })), { status: 403 });
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify(["community:read", "export:read", "community:export"]),
    "export-reader",
  );
  await exportDataset(input("communities", { user: reader }));
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify(["community:read"]),
    "export-reader",
  );
  await assert.rejects(exportDataset(input("communities", { user: reader })), { status: 403 });
});
test("exportación: administrador local solo exporta comunidades asignadas y documentos con lectura", async () => {
  const local = db.prepare("SELECT * FROM users WHERE rol='community_admin' LIMIT 1").get();
  const visible = previewDataset(input("communities", { user: local })).rows;
  assert.ok(visible.length);
  const assigned = db
    .prepare("SELECT id FROM communities WHERE adminUserId=?")
    .all(local.id)
    .map((c) => c.id);
  assert.ok(visible.every((c) => assigned.includes(c.id)));
  const other = db.prepare("SELECT id FROM communities WHERE adminUserId<>? LIMIT 1").get(local.id);
  await assert.rejects(
    exportDataset(input("communities", { user: local, filters: { communityId: other.id } })),
    { status: 403 },
  );
  await assert.rejects(exportDataset(input("communities", { user: local, itemIds: [other.id] })), {
    status: 409,
  });
});
test("exportación: comunicaciones respetan audiencia y borradores privados", () => {
  const owner = db.prepare("SELECT * FROM users WHERE usuario='urucp1'").get();
  const role = db.prepare("SELECT * FROM roles WHERE nombre='user'").get();
  const original = role.permisos;
  const cid = db
    .prepare("SELECT communityId FROM properties WHERE ownerIds LIKE '%own-seed-1%' LIMIT 1")
    .get().communityId;
  for (const [id, status] of [
    ["export-visible", "published"],
    ["export-hidden", "draft"],
  ])
    db.prepare(
      "INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
    ).run(
      id,
      cid,
      JSON.stringify({
        title: id,
        type: "notice",
        body: "Texto",
        status,
        publishAt: "2020-01-01",
        audience: { mode: "all" },
      }),
      admin.id,
      "2020-01-01",
      "2020-01-01",
    );
  db.prepare("INSERT INTO communication_recipients(postId,userId) VALUES(?,?)").run(
    "export-visible",
    owner.id,
  );
  db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(
    JSON.stringify([...JSON.parse(original), "export:read", "comm:export"]),
    role.id,
  );
  try {
    const data = previewDataset(input("communications", { user: owner }));
    const { canRead, allPosts } = communication;
    const readable = new Set(
      allPosts()
        .filter((p) => canRead(owner, p))
        .map((p) => p.id),
    );
    assert.ok(data.rows.every((r) => readable.has(r.id)));
    assert.ok(data.rows.some((r) => r.id === "export-visible"));
    assert.ok(!data.rows.some((r) => r.id === "export-hidden"));
  } finally {
    db.prepare("UPDATE roles SET permisos=? WHERE id=?").run(original, role.id);
  }
});
const communication = await import("../../src/communication-store.js");
test("exportación: límites de filas, tamaño y tiempo no entregan archivos parciales y se auditan", async () => {
  const entry = EXPORT_INVENTORY.communities,
    limit = entry.limits.csv,
    original = { ...limit };
  try {
    limit.rows = 1;
    await assert.rejects(exportDataset(input()), { status: 413 });
    limit.rows = original.rows;
    limit.bytes = 1;
    await assert.rejects(exportDataset(input()), { status: 413 });
    limit.bytes = original.bytes;
    limit.ms = 1;
    await assert.rejects(exportDataset(input()), { status: 413 });
  } finally {
    Object.assign(limit, original);
  }
  const saved = entry.fetchData;
  try {
    entry.fetchData = () => {
      throw new Error("fallo de dependencia");
    };
    await assert.rejects(exportDataset(input()), { status: 502 });
  } finally {
    entry.fetchData = saved;
  }
  const audit = db
    .prepare("SELECT * FROM access_audit WHERE action='export' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(audit.outcome, "failure");
  assert.ok(!JSON.stringify(audit).includes("fallo de dependencia"));
  assert.ok(!readdirSync(directory).some((name) => /\.(pdf|xlsx|csv)$/.test(name)));
});
test("generadores: CSV protege fórmulas y metadatos multilínea; XLSX conserva números, fechas y literales", async () => {
  const data = {
    dataset: { title: "Prueba", source: "Prueba" },
    rows: [{ text: "\t=1+1", number: 12.345, date: "2026-11-18" }],
    columns: [
      { key: "text", label: "Texto" },
      { key: "number", label: "Número", type: "number" },
      { key: "date", label: "Fecha", type: "date" },
    ],
    metadata: {
      userName: 'Una persona\n=HYPERLINK("x")',
      userRole: "test",
      generatedAt: "2026-11-18",
    },
  };
  const csv = (await generateCsv(data)).toString("utf8");
  assert.ok(csv.includes('"\'\t=1+1"'));
  assert.ok(csv.includes('"Una persona\n=HYPERLINK(""x"")"'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await generateXlsx(data));
  assert.equal(wb.getWorksheet("Datos").getCell("A2").value, "\t=1+1");
  assert.equal(wb.getWorksheet("Datos").getCell("B2").value, 12.345);
  assert.ok(wb.getWorksheet("Datos").getCell("C2").value instanceof Date);
});
test("API de exportación: exige sesión y origen válido y descarga con no-store", async () => {
  assert.equal((await fetch(base + "/export/inventory")).status, 401);
  const login = await fetch(base + "/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ usuario: "super_admin", password: "super_admin" }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await fetch(base + "/export/communities", {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: "https://ajeno.invalid",
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).status,
    403,
  );
  const response = await fetch(base + "/export/communities", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ format: "csv", columns: ["name"] }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-disposition"), /attachment/);
});

test("finanzas: usa céntimos, cobros aplicados y repartos reales sin inventar estados de reclamación", async () => {
  const fees = await import("../../src/fees.js"),
    services = await import("../../src/services.js");
  db.prepare("INSERT INTO communities(id,name,nif,currency) VALUES(?,?,?,?)").run(
    "export-c",
    "Comunidad financiera",
    "H-EXPORT",
    "EUR",
  );
  db.prepare(
    "INSERT INTO properties(id,communityId,plot,ownerIds,participationCoef) VALUES(?,?,?,?,?)",
  ).run("export-p", "export-c", "Unidad exportable", JSON.stringify(["own-seed-1"]), "100");
  const snapshot = {
    property: "Unidad exportable",
    community: "Comunidad financiera",
    owners: [{ id: "own-seed-1", name: "Titular" }],
    months: 1,
    agreement: "Junta",
  };
  const currentDate = new Date().toISOString().slice(0, 10);
  const currentPeriod = currentDate.slice(0, 7);
  db.prepare(
    "INSERT INTO fee_receipts(id,communityId,propertyId,planId,period,periodEnd,dueDate,amount,snapshot,createdAt,actorId) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    "export-r",
    "export-c",
    "export-p",
    "plan",
    currentPeriod,
    "2020-01-31",
    "2020-01-05",
    12345,
    JSON.stringify(snapshot),
    "2020-01-01",
    admin.id,
  );
  db.prepare(
    "INSERT INTO fee_payments(id,communityId,ownerId,amount,paidOn,method,reference,requestId,createdAt,actorId) VALUES(?,?,?,?,?,?,?,?,?,?)",
  ).run(
    "export-pay",
    "export-c",
    "own-seed-1",
    3000,
    currentDate,
    "transfer",
    "REF",
    "export-pay",
    currentDate,
    admin.id,
  );
  db.prepare("INSERT INTO fee_allocations(paymentId,receiptId,amount) VALUES(?,?,?)").run(
    "export-pay",
    "export-r",
    2345,
  );
  let receipt = previewDataset(input("receipts")).rows.find((r) => r.id === "export-r");
  assert.equal(receipt.amount, 123.45);
  assert.equal(receipt.paid, 23.45);
  assert.equal(receipt.outstanding, 100);
  const financial = previewDataset(input("report_financial")).rows.find(
    (r) => r.communityName === "Comunidad financiera",
  );
  assert.equal(financial.issuedTotal, 123.45);
  assert.equal(financial.paidTotal, 23.45);
  assert.equal(financial.pendingTotal, 100);
  const arrears = previewDataset(input("report_arrears")).rows.find(
    (r) => r.communityName === "Comunidad financiera",
  );
  assert.equal(arrears.debtTotal, 100);
  assert.equal(arrears.status, "Vencido");
  const agingRows = previewDataset(
    input("report_aging", { filters: { communityId: "export-c" } }),
  ).rows;
  const aging = agingRows.find((row) => row.communityName === "Comunidad financiera");
  assert.ok(aging, JSON.stringify(agingRows));
  assert.equal(aging.debtTotal, 100);
  assert.equal(aging.agingOver90, 100);
  assert.equal(aging.partialReceipts, 1);
  const monthly = previewDataset(
    input("report_monthly_collections", { filters: { communityId: "export-c" } }),
  ).rows.find((row) => row.period === currentPeriod);
  assert.equal(monthly.issuedTotal, 123.45);
  assert.equal(monthly.paidTotal, 23.45);
  const credit = previewDataset(
    input("report_credits", { filters: { communityId: "export-c" } }),
  ).rows.find((row) => row.id === "export-pay");
  assert.equal(credit.credit, 6.55);
  assert.equal(credit.allocated, 23.45);
  for (const tableId of ["report_aging", "report_monthly_collections", "report_credits"]) {
    const report = previewDataset(input(tableId, { filters: { communityId: "export-c" } }));
    const row = report.rows[0];
    assert.ok(row, tableId);
    for (const format of ["csv", "xlsx", "pdf"]) {
      const file = await exportDataset(
        input(tableId, {
          format,
          filters: { communityId: "export-c" },
          itemIds: [row.id],
        }),
      );
      assert.ok(file.buffer.length > 20, `${tableId} ${format}`);
    }
  }
  fees.savePlan(
    "export-c",
    {
      annualAmount: "1200",
      months: 1,
      effectiveFrom: "2026-01-01",
      dueDay: 5,
      mode: "coefficient",
      agreement: "Junta",
    },
    admin,
  );
  fees.saveAssessment(
    "export-c",
    {
      name: "Obra",
      purpose: "Reparación",
      agreement: "Junta",
      totalAmount: "200",
      mode: "coefficient",
      installments: [{ amount: "200", dueDate: "2030-12-10" }],
    },
    admin,
  );
  services.saveService(
    "export-c",
    {
      service: "agua",
      supplier: "Proveedor",
      invoiceNumber: "TEST",
      period: "2030-01",
      issueDate: "2030-01-10",
      dueDate: "2030-02-10",
      totalAmount: "200",
      billing: "receipts",
      method: "coefficient",
    },
    admin,
  );
  const { createFolder } = await import("../../src/document-library.js");
  createFolder({
    entityType: "community",
    entityId: "export-c",
    name: "Documentación",
    user: admin,
  });
  for (const tableId of [
    "communities",
    "communications",
    "properties",
    "owners",
    "tenants",
    "users",
    "roles",
    "documents",
    "audit",
    "receipts",
    "payments",
    "plans",
    "assessments",
    "services",
    "assessment_installments",
    "service_breakdown",
    "receipt_payments",
    "report_financial",
    "report_arrears",
    "report_services",
    "report_comparison",
    "report_members",
  ]) {
    const data = previewDataset(input(tableId));
    assert.ok(data.rows.length, tableId);
    for (const format of ["csv", "xlsx", "pdf"]) {
      const file = await exportDataset(input(tableId, { format, itemIds: [data.rows[0].id] }));
      assert.ok(file.buffer.length > 20, tableId + " " + format);
    }
  }
});

test("informes operativos: agregan comunicaciones, censo y auditoría sin exponer datos personales", async () => {
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const timestamp = now.toISOString();
  const contractEnd = new Date(
    Date.UTC(now.getUTCFullYear() + 5, now.getUTCMonth(), now.getUTCDate()),
  )
    .toISOString()
    .slice(0, 10);
  db.prepare("INSERT INTO communities(id,name,nif,currency) VALUES(?,?,?,?)").run(
    "report-ops-c",
    "Comunidad operativa",
    "H-OPS",
    "EUR",
  );
  db.prepare(
    "INSERT INTO properties(id,communityId,plot,ownerIds,participationCoef,occupancy) VALUES(?,?,?,?,?,?)",
  ).run(
    "report-ops-p",
    "report-ops-c",
    "Unidad operativa",
    JSON.stringify(["report-ops-o"]),
    "100",
    "owner",
  );
  db.prepare(
    `INSERT INTO owners(id,name,surname,dni,communityId,propertyId,propertyIds,createdAt)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    "report-ops-o",
    "Nombre privado",
    "Apellido privado",
    "DOC-OPS",
    "report-ops-c",
    "report-ops-p",
    JSON.stringify(["report-ops-p"]),
    timestamp,
  );
  db.prepare(
    `INSERT INTO tenants(id,ownerId,propertyId,name,surname,contractStart,contractEnd,createdAt)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    "report-ops-t",
    "report-ops-o",
    "report-ops-p",
    "Inquilino privado",
    "Apellido privado",
    "2020-01-01",
    contractEnd,
    timestamp,
  );
  const postData = {
    type: "notice",
    title: "Aviso de prueba",
    status: "published",
    publishAt: timestamp,
    audience: { mode: "all" },
  };
  db.prepare(
    `INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt)
     VALUES(?,?,?,?,?,?)`,
  ).run(
    "report-ops-post",
    "report-ops-c",
    JSON.stringify(postData),
    admin.id,
    timestamp,
    timestamp,
  );
  const incidentCreatedAt = new Date(now.getTime() - 4 * 60 * 60 * 1000).toISOString();
  const resolvedAt = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO community_incidents
     (id,communityId,propertyId,reporterId,category,title,description,proposedPriority,priority,state,createdAt,updatedAt,firstResponseAt,assignedAt,resolvedAt)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "report-ops-incident",
    "report-ops-c",
    "report-ops-p",
    admin.id,
    "plumbing",
    "Avería de prueba",
    "Descripción no exportada",
    "medium",
    "medium",
    "resolved",
    incidentCreatedAt,
    timestamp,
    new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString(),
    new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
    resolvedAt,
  );
  db.prepare(
    `INSERT INTO community_incident_events(id,incidentId,actorId,action,details,createdAt)
     VALUES(?,?,?,?,?,?)`,
  ).run(
    "report-ops-event",
    "report-ops-incident",
    admin.id,
    "state-changed",
    JSON.stringify({ from: "in_progress", to: "resolved" }),
    resolvedAt,
  );
  db.prepare(
    "INSERT INTO communication_recipients(postId,userId,readAt,receiptAt) VALUES(?,?,?,?)",
  ).run("report-ops-post", admin.id, timestamp, timestamp);
  db.prepare(
    "INSERT INTO communication_comments(id,postId,userId,body,createdAt) VALUES(?,?,?,?,?)",
  ).run("report-ops-comment", "report-ops-post", admin.id, "Comentario", timestamp);
  db.prepare(
    "INSERT INTO communication_ballots(postId,userId,choices,createdAt) VALUES(?,?,?,?)",
  ).run("report-ops-post", admin.id, "[]", timestamp);
  db.prepare(
    `INSERT INTO communication_outbox(id,postId,userId,channel,kind,version,state,createdAt,updatedAt)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    "report-ops-outbox",
    "report-ops-post",
    admin.id,
    "email",
    "published",
    1,
    "accepted",
    timestamp,
    timestamp,
  );
  db.prepare(
    `INSERT INTO access_audit(createdAt,actorId,actorName,action,resourceType,resourceId,outcome,method,route,ip,details)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    timestamp,
    "private-actor",
    "Nombre privado",
    "test.action",
    "user",
    "private-resource",
    "success",
    "POST",
    "/admin/users",
    "192.0.2.1",
    JSON.stringify({ secret: "no exportar" }),
  );

  const communication = previewDataset(
    input("report_communications", { filters: { communityId: "report-ops-c" } }),
  ).rows.find((row) => row.id === "report-ops-post");
  assert.ok(communication);
  assert.equal(communication.recipientCount, 1);
  assert.equal(communication.readRate, 100);
  assert.equal(communication.receiptRate, 100);
  assert.equal(communication.commentCount, 1);
  assert.equal(communication.voteCount, 1);
  assert.equal(communication.externalAccepted, 1);

  const population = previewDataset(
    input("report_population", { filters: { communityId: "report-ops-c" } }),
  ).rows[0];
  assert.equal(population.owners, 1);
  assert.equal(population.ownersWithoutAccount, 1);
  assert.equal(population.activeTenants, 1);
  assert.equal(population.tenantAdds, 1);
  assert.equal(population.occupiedProperties, 1);
  assert.equal(population.occupancyRate, 100);
  assert.equal(JSON.stringify(population).includes("Nombre privado"), false);
  assert.equal(JSON.stringify(population).includes("DOC-OPS"), false);

  const incidents = previewDataset(
    input("report_incidents", { filters: { communityId: "report-ops-c" } }),
  ).rows[0];
  assert.equal(incidents.incidents, 1);
  assert.equal(incidents.resolved, 1);
  assert.equal(incidents.resolutionHours, 3);

  const benchmark = previewDataset(input("report_comparison")).rows.find(
    (row) => row.communityName === "Comunidad operativa",
  );
  assert.equal(benchmark.occupiedProperties, 1);
  assert.equal(benchmark.occupancyRate, 100);

  const audit = previewDataset(
    input("report_audit_activity", { filters: { period: month, action: "test.action" } }),
  ).rows[0];
  assert.equal(audit.events, 1);
  assert.equal(audit.actors, 1);
  assert.equal(JSON.stringify(audit).includes("private-actor"), false);
  assert.equal(JSON.stringify(audit).includes("192.0.2.1"), false);
  assert.equal(JSON.stringify(audit).includes("no exportar"), false);

  for (const [tableId, row] of [
    ["report_communications", communication],
    ["report_population", population],
    ["report_incidents", incidents],
    ["report_audit_activity", audit],
  ]) {
    const filters =
      tableId === "report_audit_activity"
        ? { period: month, action: "test.action" }
        : tableId === "report_comparison"
          ? {}
          : { communityId: "report-ops-c" };
    for (const format of ["csv", "xlsx", "pdf"]) {
      const file = await exportDataset(input(tableId, { format, filters, itemIds: [row.id] }));
      assert.ok(file.buffer.length > 20, `${tableId} ${format}`);
    }
  }
});

test("informe censo de socios: una fila por propietario con condición e inmuebles", () => {
  const data = previewDataset(input("report_members"));
  assert.ok(data.rows.length);
  for (const row of data.rows) {
    assert.ok(row.name, "nombre");
    assert.ok(["Asociado", "No asociado"].includes(row.member), "condición");
    assert.equal(typeof row.propertiesCount, "number");
  }
});

test("exportación: la vista de inmuebles incluye ocupación y contacto principal", () => {
  const owner = db.prepare("SELECT name, surname FROM owners WHERE id='own-seed-1'").get();
  const fullName = `${owner.name} ${owner.surname}`.trim();
  db.prepare(
    "INSERT INTO properties(id,communityId,plot,ownerIds,participationCoef,occupancy,residentOwnerIds,primaryResidentId) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    "export-occ",
    "export-c",
    "Unidad con residente",
    JSON.stringify(["own-seed-1"]),
    "100",
    "owner",
    JSON.stringify(["own-seed-1"]),
    "own-seed-1",
  );
  const view = previewDataset(input("properties"));
  const labels = view.columns.map((column) => column.label);
  assert.ok(labels.includes("Ocupación"));
  assert.ok(labels.includes("Contacto principal"));
  const occupied = view.rows.find((row) => row.id === "export-occ");
  assert.equal(occupied.occupancy, "Vive el propietario");
  assert.equal(occupied.primaryResident, fullName);
  const undeclared = view.rows.find((row) => row.id === "export-p");
  assert.equal(undeclared.occupancy, "Vive el propietario");
  assert.equal(undeclared.primaryResident, "Sin contacto");
});

test("H-06: las observaciones del propietario van en su propia columna y no contaminan el nombre", async () => {
  const view = previewDataset(input("owners"));
  const labels = view.columns.map((column) => column.label);
  assert.ok(labels.includes("Observaciones"));
  const noted = view.rows.find((row) => row.notes?.trim());
  assert.ok(noted, "la semilla debe tener un propietario con observaciones");
  assert.equal(noted.name.includes("\n"), false);
  assert.doesNotMatch(noted.name, /Vocal|comunicaciones preferentes/i);
  assert.match(noted.notes, /Vocal|comunicaciones preferentes/i);

  const file = await exportDataset(
    input("owners", {
      format: "csv",
      itemIds: [noted.id],
      columns: ["name", "notes"],
    }),
  );
  const text = file.buffer.toString("utf8");
  assert.match(text, /"Propietario";"Observaciones"/);
  assert.ok(text.includes(noted.name));
});
