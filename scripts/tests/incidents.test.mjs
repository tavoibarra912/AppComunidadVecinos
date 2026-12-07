import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "app-incident-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
const { passwordRecord } = await import("../../src/auth.js");
seedIfEmpty();
const { default: router } = await import("../../src/routes/index.js");

let server;
let base;
let admin;
let resident;
let adminId;
let residentId;
const communityId = "com-seed-1";

function client() {
  let cookie = "";
  return async (route, method = "GET", body) => {
    const response = await fetch(base + route, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const contentType = response.headers.get("content-type") || "";
    return {
      status: response.status,
      data: contentType.includes("application/json")
        ? await response.json().catch(() => null)
        : await response.text(),
      headers: response.headers,
    };
  };
}

async function userWithPermissions(username, permissions) {
  const roleName = `${username}-role`;
  db.prepare("INSERT INTO roles(id,nombre,permisos) VALUES(?,?,?)").run(
    `${roleName}-id`,
    roleName,
    JSON.stringify(permissions),
  );
  db.prepare(
    "INSERT INTO users(id,nombre,usuario,email,rol,activo,passwordHash) VALUES (?,?,?,?,?,1,?)",
  ).run(
    `${username}-id`,
    username,
    username,
    `${username}@example.test`,
    roleName,
    passwordRecord("incident-role-password"),
  );
  const request = client();
  const login = await request("/auth/signin", "POST", {
    usuario: username,
    password: "incident-role-password",
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  return request;
}

before(async () => {
  const app = express();
  app.use(express.json({ limit: "60mb" }));
  app.use("/api", router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  admin = client();
  resident = client();
  for (const [request, usuario] of [
    [admin, "super_admin"],
    [resident, "urucp1"],
  ]) {
    const login = await request("/auth/signin", "POST", { usuario, password: usuario });
    assert.equal(login.status, 200, JSON.stringify(login.data));
  }
  adminId = (await admin("/auth/me")).data.id;
  residentId = (await resident("/auth/me")).data.id;
});

after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
  assert.ok(path.basename(directory).startsWith("app-incident-test-"));
  rmSync(directory, { recursive: true, force: true });
});

test("una incidencia registra responsable, transiciones, comentarios y avisos", async () => {
  const created = await resident("/incidents", "POST", {
    communityId,
    propertyId: "prop-seed-1",
    category: "fontaneria",
    title: "Luminaria averiada",
    description: "La luminaria de la entrada no funciona desde ayer.",
    priority: "high",
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.reporterId, residentId);
  assert.equal(created.data.state, "new");
  assert.equal(
    (await admin("/incidents")).data.some((item) => item.id === created.data.id),
    true,
  );

  const update = await admin(`/incidents/${created.data.id}`, "PATCH", {
    state: "in_review",
    priority: "normal",
    assignedTo: adminId,
    dueAt: "2030-01-15",
  });
  assert.equal(update.status, 200, JSON.stringify(update.data));
  assert.equal(update.data.firstResponseAt !== "", true);
  assert.equal(update.data.assignedTo, adminId);
  assert.equal(update.data.dueAt, "2030-01-15");

  const comment = await admin(`/incidents/${created.data.id}/comments`, "POST", {
    body: "Ya hemos abierto una orden de reparación.",
  });
  assert.equal(comment.status, 201, JSON.stringify(comment.data));
  assert.equal(comment.data.authorId, adminId);

  const ownerNotifications = await resident("/incidents/notifications");
  assert.equal(ownerNotifications.status, 200);
  assert.ok(ownerNotifications.data.some((item) => item.incidentId === created.data.id));
  const marked = await resident(
    `/incidents/notifications/${ownerNotifications.data[0].id}`,
    "PATCH",
    {},
  );
  assert.equal(marked.status, 200);
  assert.equal(
    (await resident("/incidents/notifications")).data.some(
      (item) => item.id === ownerNotifications.data[0].id,
    ),
    false,
  );

  const auditActions = db
    .prepare("SELECT action FROM access_audit WHERE resourceId=?")
    .all(created.data.id)
    .map((row) => row.action);
  assert.ok(auditActions.includes("incident-created"));
  assert.ok(auditActions.includes("incident-updated"));
  assert.ok(auditActions.includes("incident-commented"));
});

test("el residente no puede crear, leer ni modificar incidencias de otra comunidad", async () => {
  const created = await admin("/incidents", "POST", {
    communityId: "com-seed-2",
    category: "zonas_comunes",
    title: "Acceso sin cierre",
    description: "La puerta del garaje queda abierta.",
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal((await resident("/incidents/com-seed-2")).status, 404);
  assert.equal((await resident(`/incidents/${created.data.id}`)).status, 403);
  assert.equal(
    (await resident(`/incidents/${created.data.id}`, "PATCH", { state: "in_review" })).status,
    403,
  );
  assert.equal(
    (
      await resident("/incidents", "POST", {
        communityId: "com-seed-2",
        category: "zonas_comunes",
        title: "Acceso sin cierre",
        description: "La puerta del garaje queda abierta.",
      })
    ).status,
    403,
  );
});

test("los estados inválidos y las razones de rechazo vacías se bloquean", async () => {
  const created = await resident("/incidents", "POST", {
    communityId,
    category: "otro",
    title: "Prueba de transición",
    description: "Validación de los cambios de estado.",
  });
  assert.equal(created.status, 201);
  assert.equal(
    (await admin(`/incidents/${created.data.id}`, "PATCH", { state: "closed" })).status,
    409,
  );
  assert.equal(
    (
      await admin(`/incidents/${created.data.id}`, "PATCH", {
        state: "rejected",
        reason: "no",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await admin(`/incidents/${created.data.id}`, "PATCH", {
        state: "rejected",
        reason: "Fuera del ámbito de la comunidad.",
      })
    ).status,
    200,
  );
});

test("las imágenes se validan por firma y quedan disponibles solo dentro del incidente", async () => {
  const created = await resident("/incidents", "POST", {
    communityId,
    category: "electricidad",
    title: "Foto de una tubería",
    description: "Adjunto una imagen de la incidencia.",
  });
  assert.equal(created.status, 201);
  const form = new FormData();
  form.append(
    "photo",
    new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" }),
    "tuberia.png",
  );
  const uploaded = await resident(`/incidents/${created.data.id}/attachments`, "POST", form);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
  assert.equal(uploaded.data.mime, "image/png");

  const response = await resident(`/incidents/${created.data.id}/attachments/${uploaded.data.id}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");

  const invalid = new FormData();
  invalid.append("photo", new Blob(["not an image"], { type: "image/png" }), "falsa.png");
  assert.equal(
    (await resident(`/incidents/${created.data.id}/attachments`, "POST", invalid)).status,
    400,
  );
});

test("las métricas usan transiciones reales, aplican filtros y exportan el mismo agregado", async () => {
  db.exec(
    "DELETE FROM community_incident_notifications; DELETE FROM community_incident_comments; DELETE FROM community_incident_attachments; DELETE FROM community_incident_events; DELETE FROM community_incidents;",
  );
  const resolved = await resident("/incidents", "POST", {
    communityId,
    propertyId: "prop-seed-1",
    category: "fontaneria",
    title: "Fuga en la tubería",
    description: "Se observa una fuga junto a la llave de paso.",
  });
  const overdue = await resident("/incidents", "POST", {
    communityId,
    propertyId: "prop-seed-1",
    category: "fontaneria",
    title: "Revisión de tuberías",
    description: "Se requiere revisar el mismo tramo de tubería.",
  });
  assert.equal(resolved.status, 201);
  assert.equal(overdue.status, 201);
  await admin(`/incidents/${resolved.data.id}`, "PATCH", {
    state: "in_review",
    assignedTo: adminId,
  });
  await admin(`/incidents/${resolved.data.id}`, "PATCH", { state: "in_progress" });
  await admin(`/incidents/${resolved.data.id}`, "PATCH", { state: "resolved" });

  const baseTime = Date.now() - 8 * 60 * 60 * 1000;
  const createdAt = new Date(baseTime).toISOString();
  const firstResponseAt = new Date(baseTime + 60 * 60 * 1000).toISOString();
  const assignedAt = new Date(baseTime + 2 * 60 * 60 * 1000).toISOString();
  const resolvedAt = new Date(baseTime + 6 * 60 * 60 * 1000).toISOString();
  const day = createdAt.slice(0, 10);
  const overdueDay = new Date(Date.parse(`${day}T00:00:00.000Z`) - 86400000)
    .toISOString()
    .slice(0, 10);
  db.prepare(
    "UPDATE community_incidents SET createdAt=?,firstResponseAt=?,assignedAt=? WHERE id=?",
  ).run(createdAt, firstResponseAt, assignedAt, resolved.data.id);
  db.prepare("UPDATE community_incidents SET createdAt=?,dueAt=? WHERE id=?").run(
    createdAt,
    overdueDay,
    overdue.data.id,
  );
  const resolvedEvent = db
    .prepare(
      "SELECT id,details FROM community_incident_events WHERE incidentId=? AND action='state-changed'",
    )
    .all(resolved.data.id)
    .find((event) => JSON.parse(event.details).to === "resolved");
  db.prepare("UPDATE community_incident_events SET createdAt=? WHERE id=?").run(
    resolvedAt,
    resolvedEvent.id,
  );

  const query = new URLSearchParams({ communityId, from: day, to: day });
  const report = await admin(`/incidents/metrics?${query}`);
  assert.equal(report.status, 200, JSON.stringify(report.data));
  assert.equal(report.data.totals.incidents, 2);
  assert.equal(report.data.totals.open, 1);
  assert.equal(report.data.totals.overdue, 1);
  assert.equal(report.data.timingsHours.firstResponse.average, 1);
  assert.equal(report.data.timingsHours.assignment.average, 2);
  assert.equal(report.data.timingsHours.resolution.average, 6);
  assert.equal(report.data.recurrence[0].count, 2);
  assert.equal(report.data.openByAssignee[0].count, 1);
  assert.equal((await resident(`/incidents/metrics?${query}`)).status, 403);

  const exported = await admin(`/incidents/metrics/export?${query}`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type"), /text\/csv/);
  assert.match(exported.data, /primera_respuesta_horas/);
  assert.match(exported.data, /fontaneria/);
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM access_audit WHERE action='incident-metrics-exported' AND resourceId=?",
      )
      .get(communityId),
  );
});

test("las métricas exigen lectura de informes y la exportación sus permisos específicos", async () => {
  const query = new URLSearchParams({ communityId });
  const managerWithoutReports = await userWithPermissions("incident-no-reports", [
    "community:manage",
  ]);
  assert.equal((await managerWithoutReports(`/incidents/metrics?${query}`)).status, 403);

  const managerWithoutReportExport = await userWithPermissions("incident-no-report-export", [
    "community:manage",
    "reports:read",
    "export:read",
  ]);
  assert.equal((await managerWithoutReportExport(`/incidents/metrics?${query}`)).status, 200);
  assert.equal(
    (await managerWithoutReportExport(`/incidents/metrics/export?${query}`)).status,
    403,
  );

  const managerWithoutGeneralExport = await userWithPermissions("incident-no-general-export", [
    "community:manage",
    "reports:read",
    "reports:export",
  ]);
  assert.equal(
    (await managerWithoutGeneralExport(`/incidents/metrics/export?${query}`)).status,
    403,
  );
});
