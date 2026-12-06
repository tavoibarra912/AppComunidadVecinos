import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "meeting-attendance-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { audit, materialize, postById } = await import("../../src/communication-store.js");
const { readMeetingAttendance } = await import("../../src/meeting-attendance.js");
const { default: router } = await import("../../src/routes/communications.js");
let server, origin;

const putRole = db.prepare("INSERT INTO roles(id,nombre,permisos) VALUES (?,?,?)");
putRole.run("test-moderator", "community_admin", JSON.stringify(["comm:moderar"]));
putRole.run("test-publisher", "publisher", JSON.stringify(["comm:publicar"]));
putRole.run("test-manager", "manager", JSON.stringify(["community:manage"]));
const addAccount = (id, role) =>
  db
    .prepare("INSERT INTO users(id,nombre,usuario,rol) VALUES (?,?,?,?)")
    .run(id, `Cuenta ${id}`, id, role);
const account = (id) => db.prepare("SELECT * FROM users WHERE id=?").get(id);
addAccount("publisher", "test-publisher");
addAccount("manager", "test-manager");

before(async () => {
  const app = express();
  app.use(express.json());
  // Session identities are fixtures; the real router and permission checker enforce scope.
  app.use((req, res, next) => {
    req.user = account(req.get("x-test-user") || "");
    if (!req.user) return res.sendStatus(401);
    next();
  });
  app.use(router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

async function request(actor, route, method = "GET", data, expected = 200) {
  const response = await fetch(origin + route, {
    method,
    headers: { "x-test-user": actor, "content-type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

const at = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
const payload = (communityId, extra = {}) => ({
  communityId,
  type: "meeting",
  title: "Junta de prueba",
  body: "Convocatoria de prueba",
  status: "published",
  publishAt: at(-3),
  startsAt: at(-2),
  endsAt: at(-1),
  priority: "normal",
  channels: [],
  audience: { mode: "all" },
  meeting: { location: "Salón", agenda: "Presupuesto anual", tasks: [] },
  ...extra,
});
const create = (communityId, extra) =>
  request("publisher", "/posts", "POST", payload(communityId, extra), 201);
const details = (post, actor) => request(actor, `/posts/${post.id}`);
const quorum = (post, actor, method, data, status) =>
  request(actor, `/posts/${post.id}/quorum`, method, data, status);
const mark = (post, actor, data, status) =>
  request(actor, `/posts/${post.id}/attendance`, "POST", data, status);
const act = (participantId, mode, representation) => ({ participantId, mode, representation });
const entries = (post) =>
  db.prepare("SELECT * FROM meeting_attendance_entries WHERE postId=?").all(post.id);
const record = {
  call: "second",
  matter: "Presupuesto anual",
  thresholds: {
    first: { peoplePercent: 80, coefficientPercent: 90 },
    second: { peoplePercent: 75, coefficientPercent: 100 },
  },
};

function community(key, regime = "lph") {
  const moderator = `${key}-moderator`;
  const neighbor = `${key}-neighbor`;
  const guest = `${key}-guest`;
  addAccount(moderator, "test-moderator");
  addAccount(neighbor, "user");
  addAccount(guest, "user");
  db.prepare("INSERT INTO communities(id,name,nif,legalConfig,adminUserId) VALUES (?,?,?,?,?)").run(
    key,
    `Comunidad ${key}`,
    key,
    JSON.stringify({ regimen: regime }),
    moderator,
  );
  const owner = (suffix, userId = "", isMember = true) => {
    const id = `${key}-${suffix}`;
    db.prepare(
      "INSERT INTO owners(id,name,surname,dni,communityId,userId,isMember) VALUES (?,?,?,?,?,?,?)",
    ).run(id, `Titular ${id}`, "", id, key, userId, Number(isMember));
    return `owner:${id}`;
  };
  const property = (suffix, coefficient, ...owners) => {
    const id = `${key}-${suffix}`;
    db.prepare(
      "INSERT INTO properties(id,communityId,plot,participationCoef,ownerIds) VALUES (?,?,?,?,?)",
    ).run(id, key, id, coefficient, JSON.stringify(owners.map((p) => p.slice("owner:".length))));
    return id;
  };
  const resident = (propertyId, userId = guest, suffix = "tenant") =>
    db
      .prepare("INSERT INTO tenants(id,name,surname,propertyId,userId) VALUES (?,?,?,?,?)")
      .run(`${key}-${suffix}`, "Invitado", "", propertyId, userId);
  return { moderator, neighbor, guest, owner, property, resident };
}

test("censo comunitario congelado: titularidad y coeficientes sin sumar doble, incluso sin cuenta", async () => {
  const f = community("frozen");
  const a = f.owner("a", f.neighbor);
  const b = f.owner("b");
  const c = f.owner("c");
  const d = f.owner("d");
  const shared = f.property("shared", "60", a, b, d, b);
  f.resident(shared);
  f.resident(shared, "", "offline");
  f.property("c-only", "25", c);
  f.property("a-only", "15", a);
  const post = await create("frozen");
  const initial = await quorum(post, f.moderator);
  assert.equal(initial.censusStatus, "frozen");
  assert.ok(initial.capturedAt);
  assert.equal(initial.totals.people.total, 4);
  assert.equal(initial.totals.people.pending, 4);
  assert.equal(initial.participants.find((p) => p.id === b).userId, null);
  assert.equal(initial.participants.find((p) => p.id === `user:${f.guest}`).kind, "guest");
  assert.equal(initial.participants.find((p) => p.id === "tenant:frozen-offline").userId, null);

  db.prepare(
    "UPDATE properties SET ownerIds='[]',participationCoef='23' WHERE communityId='frozen'",
  ).run();
  db.prepare("UPDATE owners SET name='Nombre nuevo',userId='' WHERE communityId='frozen'").run();
  db.prepare(
    "UPDATE communities SET legalConfig='{\"regimen\":\"asociacion\"}' WHERE id='frozen'",
  ).run();
  f.owner("late");
  materialize();
  const guestId = `user:${f.guest}`;
  await mark(post, f.moderator, act(a, "in_person"));
  await mark(post, f.moderator, act(guestId, "remote"));
  await mark(post, f.moderator, act("tenant:frozen-offline", "in_person"));
  await mark(post, f.moderator, act(b, "represented", { representativeId: guestId }));
  await mark(
    post,
    f.moderator,
    act(c, "represented", { representativeId: a, reference: "Documento 2" }),
  );
  await mark(post, f.moderator, act(d, "absent"));
  const report = await quorum(post, f.moderator);
  assert.equal(report.capturedAt, initial.capturedAt);
  assert.equal(report.regime, "lph");
  assert.deepEqual(report.totals.people, {
    total: 4,
    present: 1,
    represented: 2,
    absent: 1,
    pending: 0,
    percent: 75,
  });
  assert.deepEqual(report.totals.coefficients, {
    total: 100,
    present: 75,
    represented: 25,
    percent: 100,
    missing: 0,
    unassigned: 0,
  });
  assert.equal(report.totals.guests, 2);
  assert.equal(report.participants.find((p) => p.id === a).name, "Titular frozen-a");
  assert.deepEqual(report.participants.find((p) => p.id === c).representation, {
    representativeId: a,
    reference: "Documento 2",
  });
  assert.equal(
    db.prepare("SELECT count(*) n FROM communication_ballots WHERE postId=?").get(post.id).n,
    0,
  );

  await quorum(post, f.moderator, "POST", record);
  await mark(post, f.moderator, act(c, "absent"));
  const changed = await quorum(post, f.moderator);
  assert.equal(changed.totals.people.percent, 50);
  assert.equal(changed.recordedQuorum.call, "second");
  assert.deepEqual(changed.recordedQuorum.thresholds, record.thresholds);
  assert.deepEqual(changed.recordedQuorum.totals, report.totals);
  assert.deepEqual(changed.recordedQuorum.participants, report.participants);
  assert.deepEqual(changed.recordedQuorum.comparison, { people: true, coefficients: true });
  assert.deepEqual(readMeetingAttendance(postById(post.id), account(f.moderator)), changed);
  assert.match(changed.notice, /No certifica/);
});

test("permisos: moderación en su comunidad; censo fuera del listado y del detalle sin permiso", async () => {
  const f = community("permissions");
  const outside = community("outside");
  const ownerId = f.owner("a", f.neighbor);
  f.property("p", "100", ownerId);
  const post = await create("permissions");
  assert.equal(post.attendance, undefined);
  assert.equal(post.recipients.find((row) => row.userId === f.neighbor).attended, undefined);
  assert.equal(post.canRecordAttendance, false);
  assert.equal((await details(post, f.neighbor)).attendance, undefined);
  assert.equal((await details(post, f.moderator)).attendance.censusStatus, "frozen");
  assert.equal((await details(post, f.moderator)).canManage, false);
  assert.equal((await details(post, "manager")).canRecordAttendance, true);
  const list = await request(f.moderator, "/posts");
  assert.ok(list.some((p) => p.id === post.id && p.attendance === undefined));
  for (const actor of [f.neighbor, outside.moderator, "publisher"]) {
    await quorum(post, actor, "GET", undefined, 404);
    await quorum(post, actor, "POST", record, 404);
    await mark(post, actor, act(ownerId, "remote"), 404);
  }
  assert.equal(readMeetingAttendance(postById(post.id), account(f.neighbor)), null);
  assert.equal(entries(post).length, 0);
});

test("una programada congela el estado al distribuir, no al guardarse ni según la audiencia", async () => {
  const f = community("scheduled");
  const a = f.owner("a", f.neighbor);
  f.property("first", "40", a);
  const post = await create("scheduled", {
    publishAt: at(1),
    startsAt: at(2),
    endsAt: at(3),
    audience: { mode: "selected", ownerIds: [a.slice("owner:".length)] },
  });
  assert.equal((await quorum(post, f.moderator)).censusStatus, "pending");
  const second = f.owner("second");
  f.property("late", "60", second);
  materialize(Date.parse(post.publishAt) + 1);
  const distributed = await quorum(post, f.moderator);
  assert.equal(distributed.censusStatus, "frozen");
  assert.deepEqual(distributed.participants.map((p) => p.id).sort(), [a, second].sort());
  assert.equal(distributed.participants.find((p) => p.id === second).invited, false);
  assert.equal(distributed.totals.coefficients.total, 100);
});

test("la segunda convocatoria admite quórum justo al comenzar y no antes", async (t) => {
  const f = community("second-call");
  const ownerId = f.owner("a", f.neighbor);
  f.property("p", "100", ownerId);
  const start = Date.now() - 10 * 60000;
  const second = start + 30 * 60000;
  const post = await create("second-call", {
    startsAt: new Date(start).toISOString(),
    endsAt: at(1),
    meeting: {
      ...payload("second-call").meeting,
      notice: { type: "urgent", secondCallMinutes: 30 },
    },
  });
  const report = await quorum(post, f.moderator);
  assert.equal(report.secondCallAt, new Date(second).toISOString());
  assert.equal(report.canRecordSecondCall, false);
  await quorum(post, f.moderator, "POST", { ...record, call: "first" });
  const initial = (await quorum(post, f.moderator)).recordedQuorum;
  try {
    const now = t.mock.method(Date, "now", () => second - 1);
    await quorum(post, f.moderator, "POST", record, 409);
    assert.deepEqual((await quorum(post, f.moderator)).recordedQuorum, initial);
    assert.ok(
      db
        .prepare("SELECT 1 FROM communication_audit WHERE postId=? AND action='quorum-blocked'")
        .get(post.id),
    );
    now.mock.mockImplementation(() => second);
    assert.equal((await quorum(post, f.moderator)).canRecordSecondCall, true);
    await quorum(post, f.moderator, "POST", record);
    assert.equal((await quorum(post, f.moderator)).recordedQuorum.call, "second");
  } finally {
    t.mock.restoreAll();
  }
  await request("publisher", `/posts/${post.id}`, "DELETE", undefined, 409);
});

test("registro tradicional: usa la cuenta invitada; fichas compartidas necesitan identificación individual", async () => {
  const f = community("shared");
  const a = f.owner("a", f.neighbor);
  const b = f.owner("b", f.neighbor);
  f.property("p", "100", a, b);
  const post = await create("shared");
  await mark(post, f.moderator, { userId: f.neighbor, attended: true });
  let report = await quorum(post, f.moderator);
  assert.equal(report.participants.find((p) => p.kind === "shared_account").mode, "unspecified");
  assert.equal(report.totals.people.percent, 0);
  await mark(post, f.moderator, { userId: f.neighbor, mode: "remote" }, 400);
  await mark(post, f.moderator, act(a, "remote"));
  await mark(post, f.moderator, { userId: f.neighbor, attended: false });
  report = await quorum(post, f.moderator);
  assert.equal(report.totals.people.percent, 50);
  assert.equal(report.totals.coefficients.percent, 100);
  assert.equal((await details(post, f.neighbor)).recipient.attended, 1);
  await mark(post, f.moderator, act(a, "absent"));
  assert.equal((await details(post, f.neighbor)).recipient.attended, 0);
});

test("asociación: incluye al socio sin inmueble y no toma coeficientes ni titulares ajenos al censo", async () => {
  const f = community("association", "asociacion");
  const a = f.owner("a", f.neighbor);
  const b = f.owner("b");
  const nonMember = f.owner("other", "", false);
  f.property("p", "100", nonMember);
  const post = await create("association", {
    audience: { mode: "selected", ownerIds: [a.slice("owner:".length)] },
  });
  db.prepare("UPDATE communication_recipients SET attended=1 WHERE postId=? AND userId=?").run(
    post.id,
    f.neighbor,
  );
  assert.equal(
    (await quorum(post, f.moderator)).participants.find((p) => p.id === a).mode,
    "unspecified",
  );
  await mark(post, f.moderator, { userId: f.neighbor, attended: true });
  await mark(post, f.moderator, act(b, "remote"));
  await mark(post, f.moderator, act(nonMember, "remote"), 404);
  await quorum(post, f.moderator, "POST", {
    ...record,
    call: "first",
    thresholds: { first: { peoplePercent: 100, coefficientPercent: null } },
  });
  const report = await quorum(post, f.moderator);
  assert.deepEqual(report.participants.map((p) => p.id).sort(), [a, b].sort());
  assert.equal(report.totals.people.percent, 100);
  assert.equal(report.totals.coefficients, null);
  assert.deepEqual(report.recordedQuorum.comparison, { people: true, coefficients: null });
});

test("histórico sin foto: conserva el booleano, no reconstruye el censo ni produce quórum", async () => {
  const f = community("legacy");
  f.property("p", "100", f.owner("current", f.neighbor));
  const id = "legacy-post";
  db.prepare(
    "INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
  ).run(id, "legacy", JSON.stringify(payload("legacy")), "manager", at(-3), at(-3));
  db.prepare("INSERT INTO communication_recipients(postId,userId,attended) VALUES (?,?,1)").run(
    id,
    f.neighbor,
  );
  audit(id, "manager", "published");
  const post = { id };
  const original = await quorum(post, f.moderator);
  assert.equal(original.censusStatus, "legacy_unavailable");
  assert.equal(original.capturedAt, null);
  assert.equal(original.participants.length, 1);
  assert.equal(original.participants[0].ownerId, undefined);
  assert.equal(original.participants[0].identitySource, "current_account");
  assert.equal(original.participants[0].mode, "unspecified");
  assert.equal(original.participants[0].recordedAt, null);
  await mark(post, f.moderator, { userId: f.neighbor, attended: false });
  await quorum(post, f.moderator, "POST", record);
  const updated = await quorum(post, f.moderator);
  assert.equal(updated.totals, null);
  assert.equal(updated.recordedQuorum.totals, null);
  assert.equal(updated.recordedQuorum.participants, null);
  assert.deepEqual(updated.recordedQuorum.comparison, { people: null, coefficients: null });
  assert.equal((await details(post, f.neighbor)).recipient.attended, 0);
  assert.equal(
    db.prepare("SELECT 1 FROM meeting_attendance_census WHERE postId=?").get(id),
    undefined,
  );
  db.prepare(
    "INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
  ).run("legacy-unmarked", "legacy", JSON.stringify(payload("legacy")), "manager", at(-3), at(-3));
  db.prepare("INSERT INTO communication_recipients(postId,userId,attended) VALUES (?,?,1)").run(
    "legacy-unmarked",
    f.neighbor,
  );
  assert.equal(
    (await quorum({ id: "legacy-unmarked" }, f.moderator)).censusStatus,
    "legacy_unavailable",
  );
});

test("bloqueos auditados, representación verificable, cuotas incompletas y protección al trasladar", async () => {
  const f = community("guards");
  const destination = community("destination");
  const a = f.owner("a", f.neighbor);
  const b = f.owner("b");
  f.property("unknown", "", a);
  f.property("known", "55", b);
  for (const extra of [
    { status: "draft" },
    { status: "cancelled" },
    { publishAt: at(1), startsAt: at(2), endsAt: at(3) },
    { startsAt: at(1), endsAt: at(2) },
  ]) {
    const post = await create("guards", extra);
    await mark(post, f.moderator, act(a, "remote"), 409);
    await quorum(post, f.moderator, "POST", record, 409);
    assert.deepEqual(
      db
        .prepare(
          "SELECT action FROM communication_audit WHERE postId=? AND action LIKE '%-blocked' ORDER BY action",
        )
        .all(post.id)
        .map((row) => row.action),
      ["attendance-blocked", "quorum-blocked"],
    );
    assert.equal(entries(post).length, 0);
  }
  const post = await create("guards");
  for (const representation of [undefined, { representativeId: a }, { representativeId: b }])
    await mark(post, f.moderator, act(a, "represented", representation), 400);
  await mark(post, f.moderator, act(b, "remote"));
  await mark(post, f.moderator, act(a, "represented", { representativeId: "user:foreign" }), 400);
  await mark(post, f.moderator, act(a, "represented", { representativeId: b }));
  await mark(post, f.moderator, act(b, "absent"), 409);
  const report = await quorum(post, f.moderator);
  assert.equal(report.totals.coefficients.percent, null);
  assert.equal(report.totals.coefficients.missing, 1);
  await quorum(
    post,
    f.moderator,
    "POST",
    {
      ...record,
      thresholds: { second: { peoplePercent: 101 } },
    },
    400,
  );
  await quorum(post, f.moderator, "POST", record);
  assert.equal((await quorum(post, f.moderator)).recordedQuorum.comparison.coefficients, null);
  db.prepare("UPDATE communication_posts SET communityId='destination' WHERE id=?").run(post.id);
  assert.equal((await details(post, destination.moderator)).attendance, undefined);
  await quorum(post, destination.moderator, "GET", undefined, 404);
  await mark(post, destination.moderator, act(a, "remote"), 409);
  await request("manager", `/posts/${post.id}`, "DELETE");
  for (const table of [
    "meeting_attendance_census",
    "meeting_attendance_entries",
    "meeting_quorum_records",
    "meeting_attendance_transfers",
  ])
    assert.equal(db.prepare(`SELECT 1 FROM ${table} WHERE postId=?`).get(post.id), undefined);
});
