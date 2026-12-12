import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "meeting-agreements-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.APP_REQUIRE_EXISTING_DB = "false";
process.env.APP_DEMO_DATA = "false";
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { default: router } = await import("../../src/routes/index.js");

const basePost = "/posts";
const cookies = new Map();
const now = "2024-06-01T22:30:00.000Z";
let server, base;

function actor(id, role) {
  db.prepare("INSERT INTO users(id,nombre,usuario,rol) VALUES (?,?,?,?)").run(id, id, id, role);
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions(tokenHash,userId,expiresAt) VALUES (?,?,?)").run(
    createHash("sha256").update(token).digest("hex"),
    id,
    Date.now() + 3600000,
  );
  cookies.set(id, `penarrubia_session=${token}`);
}

function meeting(postId, communityId = "origin", changes = {}) {
  const post = {
    communityId,
    title: `Convocatoria privada ${postId}`,
    type: "meeting",
    status: "published",
    startsAt: now,
    endsAt: "2024-06-02T00:30:00.000Z",
    publishAt: "2024-05-01T22:30:00.000Z",
    channels: [],
    audience: { mode: "all" },
    meeting: { agenda: "Presupuesto anual", location: "Salón", tasks: [] },
    poll: {
      type: "vote",
      electorate: "owners",
      closed: true,
      question: "Pregunta privada de la reunión",
      closesAt: "2024-06-02T02:00:00.000Z",
      options: ["Abstención", "En contra", "A favor"],
      votingRule: {
        censo: "propietarios",
        unidad: "coeficiente",
        mayoriaOrdinaria: "tres_quintos",
      },
    },
    ...changes,
  };
  db.prepare(
    `INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt)
      VALUES (?,?,?,'manager',?,?)`,
  ).run(postId, communityId, JSON.stringify(post), now, now);
  db.prepare("INSERT INTO communication_audit VALUES (?,?,?,'published',?)").run(
    `audit-${postId}`,
    postId,
    "manager",
    now,
  );
  for (const [user, choice, weight] of [
    ["invitee", 2, 20.124456],
    ["someone", 1, 15],
    ["someone-else", 0, 5],
  ]) {
    db.prepare(
      `INSERT INTO communication_ballots (postId,userId,choices,createdAt,weight,weightFrozen)
        VALUES (?,?,?,?,?,1)`,
    ).run(postId, user, `[${choice}]`, now, weight);
  }
  if (communityId === "origin")
    db.prepare("INSERT INTO communication_recipients (postId,userId) VALUES (?,'invitee')").run(
      postId,
    );
  return post;
}

function file(postId, name = "manual", { final = 1, kind = "minutes" } = {}) {
  const fileId = `${postId}-${name}`;
  db.prepare(
    `INSERT INTO communication_files (id,postId,name,mime,content,kind,final,createdAt,createdBy)
     VALUES (?,?,?,'application/pdf',?,?,?,?,'manager')`,
  ).run(
    fileId,
    postId,
    `Nombre confidencial ${name}.pdf`,
    Buffer.from("%PDF-1.4"),
    kind,
    final,
    now,
  );
  return fileId;
}

async function publishFile(postId, name = "manual") {
  const fileId = file(postId, name, { final: 0 });
  const r = await call("manager", `/posts/${postId}/files/${fileId}/final`, "POST");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return fileId;
}

async function call(actorId, route, method = "GET", data) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(actorId ? { Cookie: cookies.get(actorId) } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return { status: response.status, data: await response.json() };
}
const payload = (minuteId, changes = {}) => ({
  minuteId,
  text: "Reparar el portal",
  type: "maintenance",
  ...changes,
});
const postRoute = (postId) => `${basePost}/${postId}/agreements`;

async function register(postId, who = "manager", data = payload(`${postId}-manual`)) {
  const r = await call(who, postRoute(postId), "POST", data);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

before(async () => {
  for (const [id, role] of [
    ["manager", "community_admin"],
    ["elsewhere", "community_admin"],
    ["invitee", "user"],
    ["neighbour", "user"],
    ["outsider", "user"],
    ["publisher", "user"],
  ])
    actor(id, role);
  for (const [community, manager] of [
    ["origin", "manager"],
    ["destination", "elsewhere"],
  ]) {
    db.prepare("INSERT INTO communities(id,name,nif,adminUserId) VALUES (?,?,?,?)").run(
      community,
      community,
      community,
      manager,
    );
  }
  for (const person of ["invitee", "neighbour", "publisher"]) {
    db.prepare(
      "INSERT INTO owners(id,name,surname,dni,communityId,userId) VALUES (?,?,'','', 'origin',?)",
    ).run(person, person, person);
    db.prepare("INSERT INTO properties(id,communityId,ownerIds) VALUES (?,'origin',?)").run(
      person,
      JSON.stringify([person]),
    );
  }
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  app.use((_req, res) => res.status(404).json({ error: "Ruta no encontrada." }));
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  base = `http://127.0.0.1:${server.address().port}/api/communications`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("alta solo con votación cerrada y acta final de la misma reunión; copia resultado y actor", async () => {
  const post = meeting("create");
  const draft = file("create", "draft", { final: 0 });
  const attachment = file("create", "attachment", { kind: "attachment" });
  meeting("another");
  const foreign = file("another");
  assert.equal((await call("manager", postRoute("create"), "POST", payload(draft))).status, 409);
  const historical = file("create", "historical");
  const manual = await publishFile("create");
  for (const wrong of [draft, attachment, foreign, historical])
    assert.equal((await call("manager", postRoute("create"), "POST", payload(wrong))).status, 409);
  const opened = {
    ...post,
    poll: { ...post.poll, closed: false, closesAt: "2099-01-01T00:00:00Z", resultsLive: true },
  };
  const changePost = (value) =>
    db
      .prepare("UPDATE communication_posts SET data=? WHERE id='create'")
      .run(JSON.stringify(value));
  changePost(opened);
  assert.equal((await call("manager", postRoute("create"), "POST", payload(manual))).status, 409);
  changePost({ ...opened, poll: { ...opened.poll, closesAt: post.poll.closesAt } });
  const r = await call("manager", postRoute("create"));
  assert.equal(r.data.registration.date, "2024-06-02");
  assert.deepEqual(r.data.registration.positions, ["abstained", "against", "for"]);
  assert.deepEqual(r.data.registration.minuteIds, [manual]);
  const agreement = await register("create");
  assert.equal(agreement.date, "2024-06-02");
  assert.equal(agreement.status, "pending");
  assert.equal(agreement.meeting.id, "create");
  assert.equal(agreement.minute.id, manual);
  assert.equal(agreement.result.majority, "tres_quintos");
  assert.deepEqual(agreement.result.totals, {
    for: { votes: 1, weight: 20.124456 },
    against: { votes: 1, weight: 15 },
    abstained: { votes: 1, weight: 5 },
    other: { votes: 0, weight: 0 },
  });
  db.prepare("UPDATE communication_ballots SET weight=99 WHERE postId='create'").run();
  assert.deepEqual(
    (await call("manager", `/agreements/${agreement.id}`)).data.result,
    agreement.result,
  );
  const saved = db
    .prepare(
      "SELECT actorId FROM access_audit WHERE action='communications.agreement-created' AND resourceId=?",
    )
    .get(agreement.id);
  assert.equal(saved.actorId, "manager");
});

test("filtra archivo, fechas, tipo y comunidad; cambios de seguimiento auditados e inmutabilidad", async () => {
  meeting("filter");
  await publishFile("filter");
  const a = await register(
    "filter",
    "manager",
    payload("filter-manual", {
      type: "finances",
      date: "2024-04-04",
      text: "Aportación adicional",
    }),
  );
  const route = `/agreements/${a.id}`;
  const filters = "type=finances&from=2024-04-04&to=2024-04-04&communityId=origin&q=APORTACIÓN";
  assert.deepEqual(
    (await call("manager", `/agreements?${filters}`)).data.agreements.map((x) => x.id),
    [a.id],
  );
  assert.deepEqual(
    (await call("manager", "/agreements?type=finances&to=2024-04-03")).data.agreements,
    [],
  );
  assert.equal((await call("manager", "/agreements?from=2024-02-30")).status, 400);
  assert.equal(
    (await call("manager", route, "PATCH", { version: 1, minuteId: "foreign" })).status,
    400,
  );
  assert.equal(
    (await call("manager", route, "PATCH", { version: 1, status: "archive" })).status,
    400,
  );
  const r = await call("manager", route, "PATCH", {
    version: 1,
    status: "archived",
    responsible: "Administración",
    targetDate: "2024-05-31",
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.targetDate, "2024-05-31");
  assert.equal(r.data.responsible, "Administración");
  assert.equal(
    (await call("manager", route, "PATCH", { version: 1, status: "pending" })).status,
    409,
  );
  assert.deepEqual((await call("manager", `/agreements?${filters}`)).data.agreements, []);
  assert.deepEqual(
    (await call("manager", `/agreements?${filters}&status=archived`)).data.agreements.map(
      (x) => x.id,
    ),
    [a.id],
  );
  assert.deepEqual(
    (await call("manager", `${postRoute("filter")}?status=all`)).data.agreements.map((x) => x.id),
    [a.id],
  );
  assert.equal((await call("manager", route, "DELETE")).status, 404);
  const entry = db
    .prepare("SELECT actorId,details FROM access_audit WHERE action=? AND resourceId=?")
    .get("communications.agreement-updated", a.id);
  assert.equal(entry.actorId, "manager");
  assert.equal(JSON.parse(entry.details).toStatus, "archived");
});

test("permisos: miembros no invitados ven seguimiento sin datos del acta, votación ni convocatoria", async () => {
  // El permiso delegado de publicación por sí solo no concede gestión comunitaria.
  meeting("scope");
  await publishFile("scope");
  const a = await register("scope");
  const route = `/agreements/${a.id}`;
  assert.equal((await call(null, "/agreements")).status, 401);
  for (const who of ["outsider", "elsewhere"]) {
    assert.deepEqual((await call(who, "/agreements?communityId=origin")).data.agreements, []);
    assert.equal((await call(who, route)).status, 404);
    assert.equal((await call(who, postRoute("scope"))).status, 404);
  }
  for (const who of ["invitee", "neighbour"]) {
    const r = await call(who, route);
    assert.equal(r.status, 200);
    assert.equal(r.data.canManage, false);
    assert.equal((await call(who, route, "PATCH", { version: 1, status: "archived" })).status, 403);
    if (who === "neighbour") {
      for (const key of ["meeting", "minute", "result", "corrections", "postId", "originPostId"])
        assert.equal(Object.hasOwn(r.data, key), false, key);
      assert.equal((await call(who, postRoute("scope"))).status, 404);
      assert.deepEqual((await call(who, "/agreements?q=convocatoria")).data.agreements, []);
    } else {
      assert.equal(r.data.minute.id, "scope-manual");
      assert.deepEqual(r.data.result, a.result);
      assert.equal(
        (await call(who, postRoute("scope"), "POST", payload("scope-manual"))).status,
        403,
      );
    }
  }
  const permissions = db.prepare("SELECT permisos FROM roles WHERE nombre='user'").get().permisos;
  const changeRole = db.prepare("UPDATE roles SET permisos=? WHERE nombre='user'");
  changeRole.run(JSON.stringify([...JSON.parse(permissions), "comm:publicar"]));
  try {
    assert.equal((await call("publisher", postRoute("scope"))).status, 200);
    assert.equal(
      (await call("publisher", postRoute("scope"), "POST", payload("scope-manual"))).status,
      403,
    );
  } finally {
    changeRole.run(permissions);
  }
});

test("las correcciones son anexos; mover no filtra el origen y el borrado normal conserva actas y acuerdos", async () => {
  const post = meeting("transfer");
  await publishFile("transfer");
  const correctionId = file("transfer", "generated");
  const archived = await register("transfer");
  const route = `/agreements/${archived.id}`;
  const corrections = `${route}/minute-corrections`;
  const body = { minuteId: correctionId, note: "Se corrige la numeración de páginas" };
  assert.equal((await call("invitee", corrections, "POST", body)).status, 403);
  const corrected = await call("manager", corrections, "POST", body);
  assert.equal(corrected.status, 201);
  assert.equal(corrected.data.minute.id, "transfer-manual");
  assert.deepEqual(corrected.data.result, archived.result);
  assert.equal(corrected.data.corrections[0].minuteId, correctionId);
  assert.equal((await call("manager", corrections, "POST", body)).status, 409);
  assert.equal(
    db
      .prepare(
        "SELECT actorId FROM access_audit WHERE action='communications.agreement-minute-corrected' AND resourceId=?",
      )
      .get(archived.id).actorId,
    "manager",
  );
  // La cascada actualiza tanto la columna como la comunidad dentro del post.
  const move = (community) =>
    db
      .prepare("UPDATE communication_posts SET communityId=?,data=? WHERE id='transfer'")
      .run(community, JSON.stringify({ ...post, communityId: community }));
  move("destination");
  assert.equal((await call("elsewhere", route)).status, 404);
  const moved = (await call("elsewhere", postRoute("transfer"))).data;
  assert.deepEqual(moved.agreements, []);
  assert.deepEqual(moved.publishedMinutes, []);
  assert.equal(moved.registration, null);
  assert.equal(
    (await call("elsewhere", postRoute("transfer"), "POST", payload(correctionId))).status,
    409,
  );
  move("origin");
  assert.equal((await call("manager", route)).data.meeting, undefined);
  assert.equal((await call("manager", route)).data.result, undefined);
  assert.equal((await call("manager", corrections, "POST", body)).status, 409);
  assert.equal((await call("manager", "/posts/transfer", "DELETE")).status, 409);
  assert.equal((await call("manager", route)).data.id, archived.id);
  assert.equal(
    db.prepare("SELECT minuteId,originPostId FROM meeting_agreements WHERE id=?").get(archived.id)
      .minuteId,
    "transfer-manual",
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS n FROM meeting_agreement_corrections WHERE agreementId=?")
      .get(archived.id).n,
    1,
  );

  meeting("delete");
  await publishFile("delete", "generated");
  const deleted = await register("delete", "manager", payload("delete-generated"));
  const postDetails = (await call("manager", "/posts/delete")).data;
  assert.equal(postDetails.canDelete, false);
  assert.equal(
    (await call("manager", "/posts/delete", "PUT", { ...postDetails, type: "event" })).status,
    409,
  );
  assert.equal((await call("manager", "/posts/delete", "DELETE")).status, 409);
  const kept = db
    .prepare("SELECT postId,originPostId,minuteId FROM meeting_agreements WHERE id=?")
    .get(deleted.id);
  assert.equal(kept.postId, "delete");
  assert.equal(kept.originPostId, "delete");
  assert.equal(kept.minuteId, "delete-generated");
  assert.equal(
    db.prepare("SELECT final FROM communication_files WHERE id=?").get(kept.minuteId).final,
    1,
  );
  meeting("no-final");
  // El bloqueo por votos se prueba en communications; aquí solo se comprueba
  // que un acta en borrador no impide el borrado normal.
  db.prepare("DELETE FROM communication_ballots WHERE postId='no-final'").run();
  file("no-final", "draft", { final: 0 });
  assert.equal((await call("manager", "/posts/no-final", "DELETE")).status, 200);
  assert.equal(
    db.prepare("SELECT 1 FROM communication_files WHERE postId='no-final'").get(),
    undefined,
  );
});

test("reabrir y cambiar el recuento excluye el acta anterior sin modificar el acuerdo previo", async () => {
  const post = meeting("recount");
  const first = await publishFile("recount");
  const original = await register("recount");
  const minutes = "/posts/recount/minutes";
  const draft = await call("manager", minutes, "POST", { baseVersion: 0 });
  assert.equal(draft.status, 201, JSON.stringify(draft.data));
  const route = postRoute("recount");
  const update = db.prepare("UPDATE communication_posts SET data=? WHERE id='recount'");
  update.run(
    JSON.stringify({
      ...post,
      poll: { ...post.poll, closed: false, closesAt: "2099-01-01T00:00:00Z" },
    }),
  );
  assert.equal((await call("manager", route, "POST", payload(first))).status, 409);
  db.prepare(
    `INSERT INTO communication_ballots (postId,userId,choices,createdAt,weight,weightFrozen)
    VALUES ('recount','neighbour','[2]',?,10,1)`,
  ).run(now);
  update.run(JSON.stringify(post));
  const blocked = (await call("manager", route)).data;
  assert.equal(blocked.registration, null);
  assert.deepEqual(
    blocked.publishedMinutes.map((minute) => minute.id),
    [first],
  );
  assert.equal((await call("manager", route, "POST", payload(first))).status, 409);
  const edited = await call("manager", `${minutes}/1`, "PUT", { body: "Texto revisado" });
  assert.equal(edited.status, 201, JSON.stringify(edited.data));
  assert.equal((await call("manager", `${minutes}/2/publish`, "POST")).status, 409);
  const regenerated = await call("manager", minutes, "POST", { baseVersion: 2 });
  assert.equal(regenerated.status, 201, JSON.stringify(regenerated.data));
  const published = await call("manager", `${minutes}/3/publish`, "POST");
  assert.equal(published.status, 201, JSON.stringify(published.data));
  const second = published.data.fileId;
  assert.deepEqual((await call("manager", route)).data.registration.minuteIds, [second]);
  const fresh = await register("recount", "manager", payload(second));
  assert.equal(fresh.result.totals.for.votes, 2);
  const retained = (await call("manager", `/agreements/${original.id}`)).data;
  assert.equal(retained.minute.id, first);
  assert.deepEqual(retained.result, original.result);
});
