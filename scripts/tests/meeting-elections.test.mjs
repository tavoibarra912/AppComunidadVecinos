import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-elections-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
const { passwordRecord } = await import("../../src/auth.js");
const { electionResultsForMinutes } = await import("../../src/meeting-elections.js");
const { default: router } = await import("../../src/routes/index.js");

let server, base;
const clients = {};
const people = ["a", "b", "c", "d", "guest", "outside", "manager"];
const username = (person) => `elections-${person}`;
const now = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
const ownerId = (id, person) => `${id}-owner-${person}`;
const catalog = (id) => `/communications/communities/${id}/election-roles`;
const mandates = (id) => `/communications/communities/${id}/election-mandates`;
const byMeeting = (post) => `/communications/posts/${post.id}/elections`;

function client() {
  let cookie;
  return async (url, method = "GET", data) => {
    const res = await fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (res.headers.get("set-cookie")) cookie = res.headers.get("set-cookie").split(";")[0];
    return { status: res.status, data: await res.json() };
  };
}
async function expectRequest(status, who, ...args) {
  const res = await clients[who](...args);
  assert.equal(res.status, status, JSON.stringify(res.data));
  return res.data;
}

before(async () => {
  seedIfEmpty();
  const password = "elecciones-test-123";
  const hash = passwordRecord(password);
  for (const person of people) {
    const user = username(person);
    db.prepare(
      `INSERT INTO users (id,nombre,usuario,email,rol,activo,passwordHash) VALUES (?,?,?,?,?,1,?)`,
    ).run(
      user,
      user,
      user,
      `${user}@example.test`,
      person === "manager" ? "community_admin" : "user",
      hash,
    );
  }
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  clients.anonymous = client();
  for (const person of [...people, "admin"]) {
    const user = person === "admin" ? "super_admin" : username(person);
    clients[person] = client();
    await expectRequest(200, person, "/auth/signin", "POST", {
      usuario: user,
      password: person === "admin" ? user : password,
    });
  }
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function community(id, { association = false, suspended = [] } = {}) {
  db.prepare(
    "INSERT INTO communities (id,name,nif,legalConfig,adminUserId) VALUES (?,?,?,?,?)",
  ).run(
    id,
    id,
    id,
    JSON.stringify({ regimen: association ? "asociacion" : "lph" }),
    username("manager"),
  );
  const insertOwner = db.prepare(
    "INSERT INTO owners (id,name,surname,dni,communityId,userId,isMember,votingRights) VALUES (?,?,?,?,?,?,?,?)",
  );
  for (const person of ["a", "b", "c", "d"])
    insertOwner.run(
      ownerId(id, person),
      `Vocal ${person.toUpperCase()}`,
      "Prueba",
      `${id}-${person}`,
      id,
      username(person),
      Number(association),
      suspended.includes(person) ? "suspended" : "active",
    );
  if (!association) {
    const insertProperty = db.prepare(
      "INSERT INTO properties (id,communityId,ownerIds,ownerPercentages,participationCoef) VALUES (?,?,?,?,?)",
    );
    const [a, b, c, d] = ["a", "b", "c", "d"].map((person) => ownerId(id, person));
    insertProperty.run(
      `${id}-p1`,
      id,
      JSON.stringify([a, b]),
      JSON.stringify({ [a]: 25, [b]: 75 }),
      "60",
    );
    insertProperty.run(`${id}-p2`, id, JSON.stringify([c, d]), "{}", "40");
    db.prepare("INSERT INTO tenants (id,propertyId,name,surname,userId) VALUES (?,?,?,?,?)").run(
      `${id}-tenant`,
      `${id}-p1`,
      "Invitada",
      "Prueba",
      username("guest"),
    );
  }
  return id;
}

async function meeting(communityId, extra = {}) {
  return expectRequest(201, "admin", "/communications/posts", "POST", {
    communityId,
    type: "meeting",
    title: "Junta electoral",
    body: "Elección de los cargos de la prueba.",
    status: "published",
    priority: "normal",
    publishAt: now(-20),
    startsAt: now(-15),
    endsAt: now(30),
    archiveAt: "",
    audience: { mode: "all", ownerIds: [], tenantIds: [], propertyIds: [] },
    channels: [],
    meeting: { location: "Sala", agenda: "Elecciones", tasks: [] },
    ...extra,
  });
}
const addRole = (id, name, seats = 1) =>
  expectRequest(201, "manager", catalog(id), "POST", { name, seats });
const electionInput = (role, extra) => ({
  roleId: role.id,
  method: "plurality",
  tieRule: "pending",
  termStart: "2027-01-01",
  termEnd: "2027-12-31",
  weightUnit: "account",
  ...extra,
});
const nominate = (url, id, person, status = 200, extra = {}) =>
  expectRequest(status, person, `${url}/candidacy`, "POST", {
    ownerId: ownerId(id, person),
    accepted: true,
    ...extra,
  });
const roundAction = (url, operation, round, status = 200) =>
  expectRequest(status, "manager", `${url}/${operation}`, "POST", { round });
const vote = (url, who, round, candidateId, status = 200) =>
  expectRequest(status, who, `${url}/ballot`, "POST", { round, candidateId });
async function dto(post, election, who = "manager") {
  return (await expectRequest(200, who, byMeeting(post))).elections.find(
    ({ id }) => id === election.id,
  );
}

test("permisos, aceptación, límites y aislamiento entre reuniones y comunidades", async () => {
  const id = community("election-permissions");
  const other = community("election-other");
  const post = await meeting(id, { startsAt: now(10) });
  const another = await meeting(other);
  const pres = await addRole(id, "Presidencia");
  const vocal = await addRole(id, "Vocalía", 2);
  const otherRole = await addRole(other, "Presidencia");
  await expectRequest(401, "anonymous", catalog(id));
  await expectRequest(403, "a", catalog(id), "POST", { name: "Cargo no permitido", seats: 1 });
  await expectRequest(403, "a", byMeeting(post), "POST", electionInput(pres));
  await expectRequest(404, "outside", byMeeting(post));
  await expectRequest(404, "outside", mandates(id));
  await expectRequest(404, "manager", byMeeting(post), "POST", electionInput(otherRole));
  await expectRequest(409, "manager", catalog(id), "POST", { name: "  PRESIDENCIA ", seats: 1 });
  await expectRequest(
    400,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(pres, { termEnd: "2027-02-31" }),
  );
  await expectRequest(
    400,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(vocal, { method: "absolute" }),
  );
  const election = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(pres),
  );
  const url = `${byMeeting(post)}/${election.id}`;
  await expectRequest(409, "manager", byMeeting(post), "POST", electionInput(pres));
  await expectRequest(404, "manager", `${byMeeting(another)}/${election.id}/open`, "POST", {
    round: 1,
  });
  await nominate(url, id, "a", 403, { ownerId: ownerId(id, "b") });
  await nominate(url, id, "a", 403, { userId: username("b") });
  await nominate(url, id, "guest", 403);
  await nominate(url, id, "manager", 403, { ownerId: ownerId(id, "a") });
  await nominate(url, id, "a", 400, { accepted: false });
  await nominate(url, id, "a");
  await nominate(url, id, "a", 409);
  await expectRequest(200, "a", `${url}/candidacy`, "DELETE");
  await nominate(url, id, "a");
  await roundAction(url, "open", 1, 409);
  const guest = await dto(post, election, "guest");
  assert.equal(guest.self, undefined);
  assert.equal(guest.candidates[0].name, "Vocal A Prueba");
  assert.equal(guest.candidates[0].userId, undefined);
  assert.equal(guest.candidates[0].ownerId, undefined);
  assert.deepEqual(electionResultsForMinutes(post.id), []);
});

test("los pesos, identidades y suspensiones proceden de la publicación, no de fichas vivas", async () => {
  const id = community("election-frozen", { suspended: ["d"] });
  const post = await meeting(id);
  db.prepare("UPDATE properties SET ownerPercentages='{}',participationCoef='90' WHERE id=?").run(
    `${id}-p1`,
  );
  db.prepare("UPDATE owners SET votingRights='active',name='Nombre cambiado' WHERE id=?").run(
    ownerId(id, "d"),
  );
  const role = await addRole(id, "Secretaría");
  const election = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(role, { weightUnit: "coefficient" }),
  );
  const url = `${byMeeting(post)}/${election.id}`;
  await nominate(url, id, "d", 403);
  await nominate(url, id, "a");
  await nominate(url, id, "b");
  assert.equal((await dto(post, election, "a")).self.weight, 15);
  assert.equal((await dto(post, election, "b")).self.weight, 45);
  assert.equal((await dto(post, election, "c")).self.weight, 20);
  await roundAction(url, "open", 1);
  const [a, b] = (await dto(post, election)).candidates;
  await vote(url, "a", 1, a.id);
  await vote(url, "b", 1, b.id);
  await vote(url, "c", 1, a.id);
  await vote(url, "d", 1, a.id, 403);
  assert.equal((await dto(post, election)).result, null);
  await roundAction(url, "close", 1);
  const result = await dto(post, election);
  assert.deepEqual(result.result.elected, [b.id]);
  assert.deepEqual(
    result.result.rounds[0].candidates.map((c) => c.weight),
    [45, 35],
  );
  assert.equal(
    db
      .prepare("SELECT weight FROM meeting_election_ballots WHERE electionId=? AND userId=?")
      .get(election.id, username("b")).weight,
    45000000,
  );
});

test("mayoría estricta con blanco, segunda vuelta separada y mandato inmutable", async () => {
  const id = community("election-runoff", { association: true });
  const post = await meeting(id);
  const role = await addRole(id, "Representación");
  await expectRequest(
    409,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(role, { weightUnit: "coefficient" }),
  );
  const election = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(role, { method: "absolute" }),
  );
  const url = `${byMeeting(post)}/${election.id}`;
  await roundAction(url, "open", 1, 409);
  for (const person of ["a", "b", "c"]) await nominate(url, id, person);
  await roundAction(url, "open", 1);
  await nominate(url, id, "d", 409);
  const [a, b, c] = (await dto(post, election)).candidates;
  await expectRequest(403, "a", `${url}/ballot`, "POST", {
    round: 1,
    candidateId: a.id,
    userId: username("c"),
  });
  const concurrent = await Promise.all([
    clients.a(`${url}/ballot`, "POST", { round: 1, candidateId: a.id }),
    clients.a(`${url}/ballot`, "POST", { round: 1, candidateId: a.id }),
  ]);
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409]);
  await vote(url, "b", 1, b.id);
  await vote(url, "c", 1, a.id);
  await vote(url, "d", 1, null);
  await expectRequest(403, "a", `${url}/close`, "POST", { round: 1 });
  await roundAction(url, "close", 1);
  let view = await dto(post, election);
  assert.equal(view.status, "runoff_pending");
  assert.equal(view.result.rounds[0].majorityOver, 2);
  assert.equal(view.result.rounds[0].blankWeight, 1);
  assert.deepEqual(view.result.runoff, [a.id, b.id]);
  assert.deepEqual(electionResultsForMinutes(post.id), []);
  await roundAction(url, "open", 2);
  await vote(url, "a", 1, a.id, 409);
  await vote(url, "a", 2, c.id, 400);
  await vote(url, "a", 2, b.id);
  await vote(url, "b", 2, b.id);
  await vote(url, "c", 2, a.id);
  await roundAction(url, "close", 2);
  await roundAction(url, "close", 2, 409);
  await vote(url, "d", 2, b.id, 409);
  await expectRequest(200, "manager", `${catalog(id)}/${role.id}`, "PUT", {
    name: "Cargo renombrado",
    seats: 2,
    active: false,
  });
  view = await dto(post, election);
  assert.equal(view.roleName, "Representación");
  assert.equal(view.seats, 1);
  assert.deepEqual(view.result.elected, [b.id]);
  const [evidence] = electionResultsForMinutes(post.id);
  assert.equal(evidence.mandates[0].roleName, "Representación");
  assert.equal(evidence.mandates[0].startsOn, "2027-01-01");
  assert.equal(evidence.mandates[0].endsOn, "2027-12-31");
  assert.match(evidence.notice, /no declara.*validez/i);
  assert.deepEqual(await expectRequest(200, "b", mandates(id)), evidence.mandates);
  assert.deepEqual(await expectRequest(200, "a", mandates(id)), []);
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM meeting_election_audit WHERE electionId=? AND action='mandate-recorded'",
      )
      .get(election.id).n,
    1,
  );
});

test("una segunda vuelta por empate solo disputa los puestos que quedan", async () => {
  const id = community("election-tie-runoff");
  const post = await meeting(id);
  const role = await addRole(id, "Vocalías", 2);
  const election = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(role, { tieRule: "runoff" }),
  );
  const url = `${byMeeting(post)}/${election.id}`;
  for (const person of ["a", "b", "c"]) await nominate(url, id, person);
  await roundAction(url, "open", 1);
  const [a, b, c] = (await dto(post, election)).candidates;
  for (const [person, candidate] of [
    ["a", a],
    ["b", b],
    ["c", c],
    ["d", a],
  ])
    await vote(url, person, 1, candidate.id);
  await roundAction(url, "close", 1);
  const first = await dto(post, election);
  assert.deepEqual(first.result.elected, [a.id]);
  assert.deepEqual(first.result.runoff, [b.id, c.id]);
  assert.deepEqual(await expectRequest(200, "manager", mandates(id)), []);
  await roundAction(url, "open", 2);
  await vote(url, "a", 2, a.id, 400);
  await vote(url, "b", 2, b.id);
  await vote(url, "c", 2, c.id);
  await roundAction(url, "close", 2);
  const final = await dto(post, election);
  assert.deepEqual(final.result.elected, [a.id]);
  assert.deepEqual(final.result.tied, [b.id, c.id]);
  assert.equal(final.result.vacantSeats, 1);
  assert.deepEqual(final.result.runoff, []);
  assert.equal((await expectRequest(200, "manager", mandates(id)))[0].candidateId, a.id);
});

test("varios puestos, empate en el corte, sin censo legado y sin transferir resultados", async () => {
  const id = community("election-tie");
  const other = community("election-transfer");
  const post = await meeting(id);
  const legacy = await meeting(id);
  const late = await meeting(id, { endsAt: now(-5) });
  db.prepare("DELETE FROM meeting_attendance_census WHERE postId=?").run(legacy.id);
  const role = await addRole(id, "Vocalías", 2);
  await expectRequest(409, "manager", byMeeting(legacy), "POST", electionInput(role));
  await expectRequest(409, "manager", byMeeting(late), "POST", electionInput(role));
  assert.equal(
    db.prepare("SELECT 1 FROM meeting_attendance_census WHERE postId=?").get(legacy.id),
    undefined,
  );
  const election = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(role),
  );
  const url = `${byMeeting(post)}/${election.id}`;
  for (const person of ["a", "b", "c"]) await nominate(url, id, person);
  await roundAction(url, "open", 1);
  const [a, b, c] = (await dto(post, election)).candidates;
  await vote(url, "a", 1, a.id);
  await vote(url, "b", 1, b.id);
  await vote(url, "c", 1, c.id);
  await vote(url, "d", 1, a.id);
  await roundAction(url, "close", 1);
  const view = await dto(post, election);
  assert.deepEqual(view.result.elected, [a.id]);
  assert.deepEqual(view.result.tied, [b.id, c.id]);
  assert.equal(view.result.vacantSeats, 1);
  assert.deepEqual(view.result.runoff, []);
  for (const communityId of [other, id]) {
    db.prepare("UPDATE communication_posts SET communityId=? WHERE id=?").run(communityId, post.id);
    assert.deepEqual((await expectRequest(200, "manager", byMeeting(post))).elections, []);
    assert.deepEqual(electionResultsForMinutes(post.id), []);
  }
  assert.equal((await expectRequest(200, "manager", mandates(id)))[0].candidateId, a.id);
  assert.deepEqual(await expectRequest(200, "manager", mandates(other)), []);
});

test("la votación se cierra con la reunión salvo cierre manual", async () => {
  const id = community("election-close");
  const post = await meeting(id);
  const autoRole = await addRole(id, "Presidencia automática");
  const manualRole = await addRole(id, "Presidencia manual");
  const auto = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(autoRole),
  );
  const manual = await expectRequest(
    201,
    "manager",
    byMeeting(post),
    "POST",
    electionInput(manualRole, { manualClose: true }),
  );
  const autoUrl = `${byMeeting(post)}/${auto.id}`;
  const manualUrl = `${byMeeting(post)}/${manual.id}`;
  await nominate(autoUrl, id, "a");
  await nominate(manualUrl, id, "b");
  await roundAction(autoUrl, "open", 1);
  await roundAction(manualUrl, "open", 1);
  const row = db.prepare("SELECT data FROM communication_posts WHERE id=?").get(post.id);
  const data = JSON.parse(row.data);
  data.endsAt = now(-1);
  db.prepare("UPDATE communication_posts SET data=? WHERE id=?").run(JSON.stringify(data), post.id);
  await vote(autoUrl, "a", 1, null, 409);
  await vote(manualUrl, "b", 1, null);
  assert.equal((await dto(post, manual)).manualClose, true);
});
