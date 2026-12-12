import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "junta-votos-"));
Object.assign(process.env, {
  APP_DATA_DIR: directory,
  APP_UPLOADS_DIR: path.join(directory, "uploads"),
  NODE_ENV: "test",
});
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
const { passwordRecord } = await import("../../src/auth.js");
const { default: api } = await import("../../src/routes/index.js");

const community = "vote-test-community";
const names = ["junta-ana", "junta-bea", "junta-celia"];
const participants = [...names, "sin-cuenta"];
const password = "test-fixture-vote-2026";
const clients = {};
let server, base;

function client() {
  let cookie;
  return async (url, method = "GET", data) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const nextCookie = response.headers.get("set-cookie");
    if (nextCookie) cookie = nextCookie.split(";")[0];
    return { status: response.status, data: await response.json() };
  };
}

before(async () => {
  seedIfEmpty();
  db.prepare("INSERT INTO communities (id,name,nif,legalConfig) VALUES (?,?,?,?)").run(
    community,
    "Comunidad de pruebas — votación",
    "H00000000",
    JSON.stringify({
      regimen: "lph",
      votaciones: {
        unidad: "coeficiente",
        mayoriaOrdinaria: "absoluta",
        copropiedad: "representante",
      },
    }),
  );
  const hash = passwordRecord(password);
  for (const [i, id] of participants.entries()) {
    if (i < names.length)
      db.prepare(
        `
        INSERT INTO users (id,nombre,usuario,email,rol,activo,passwordHash) VALUES (?,?,?,?,'user',1,?)
      `,
      ).run(id, id, id, `${id}@example.test`, hash);
    db.prepare(
      "INSERT INTO owners (id,name,surname,dni,communityId,userId) VALUES (?,?,?,'',?,?)",
    ).run(`owner-${id}`, id, "Test", community, i < names.length ? id : "");
    db.prepare(
      "INSERT INTO properties (id,communityId,plot,ownerIds,participationCoef) VALUES (?,?,?,?,?)",
    ).run(
      `property-${id}`,
      community,
      id,
      JSON.stringify([`owner-${id}`]),
      String([40, 35, 15, 10][i]),
    );
  }
  const app = express();
  app.use(express.json());
  app.use("/api", api);
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const id of ["super_admin", ...names, "uruci1"]) {
    const login = client();
    const response = await login("/auth/signin", "POST", {
      usuario: id,
      password: names.includes(id) ? password : id,
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    clients[id] = login;
  }
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const time = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
let sequence = 0;
const admin = (...args) => clients.super_admin(...args);
const postUrl = (p) => `/communications/posts/${p.id}`;
async function createMeeting(start = -5) {
  const response = await admin("/communications/posts", "POST", {
    communityId: community,
    type: "meeting",
    title: `Votación de junta ${++sequence}`,
    body: "Texto de prueba.",
    status: "published",
    priority: "normal",
    publishAt: time(-60),
    startsAt: time(start),
    endsAt: time(60),
    audience: { mode: "all" },
    meeting: { agenda: "Propuesta", location: "Sala de pruebas" },
    poll: {
      type: "vote",
      electorate: "owners",
      question: "¿Se acepta el presupuesto?",
      options: ["A favor", "En contra", "Abstención"],
      closesAt: time(120),
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  return response.data;
}

test("voto en sala y en línea se consolidan sobre el censo congelado; el primero prevalece", async () => {
  const meeting = await createMeeting();
  const url = postUrl(meeting);
  const [ana, bea] = names.map((id) => clients[id]);
  const room = (id, choices) => admin(`${url}/room-ballot`, "POST", { voterId: id, choices });
  const stranger = await clients.uruci1(url);
  assert.equal(stranger.status, 404);
  assert.equal(
    (await bea(`${url}/room-ballot`, "POST", { voterId: names[0], choices: [0] })).status,
    403,
  );
  const concurrent = await Promise.all([
    ana(`${url}/ballot`, "POST", { choices: [0] }),
    room(names[0], [0]),
  ]);
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 409]);
  db.prepare("UPDATE properties SET participationCoef='99' WHERE id=?").run(`property-${names[1]}`);
  try {
    assert.equal((await room(names[1], [1])).status, 201);
    assert.equal((await room("profile:owner-sin-cuenta", [2])).status, 201);
    assert.equal((await bea(`${url}/ballot`, "POST", { choices: [0] })).status, 409);
    assert.equal((await bea(url)).data.meetingVote.stats, null);
    assert.equal((await bea(url)).data.meetingVote.channels, undefined);
    const p = (await admin(url)).data;
    const closed = await admin(url, "PUT", { ...p, poll: { ...p.poll, closed: true } });
    assert.equal(closed.status, 200, JSON.stringify(closed.data));
    const results = (await bea(url)).data.meetingVote.stats;
    assert.deepEqual(results.counts, [40, 35, 10]);
    assert.equal(results.censusTotal, 100);
    assert.equal(results.majority.denominator, 100);
    assert.equal(results.majority.threshold, 50);
    assert.equal(results.majority.meetsThreshold, false);
    const final = (await admin(url)).data;
    assert.equal(final.meetingVote.channels.length, 3);
    assert.equal(final.history.filter((r) => r.action === "meeting-vote-duplicate").length, 2);
  } finally {
    db.prepare("UPDATE properties SET participationCoef='35' WHERE id=?").run(
      `property-${names[1]}`,
    );
  }
});

test("delegación propia y revocación, aviso de acumulación y peso del delegante", async () => {
  const meeting = await createMeeting(5);
  const url = postUrl(meeting);
  const [ana, bea, celia] = names.map((id) => clients[id]);
  assert.equal(
    (await admin(`${url}/room-ballot`, "POST", { voterId: names[0], choices: [0] })).status,
    409,
  );
  assert.equal(
    (
      await admin(`${url}/proxy-policy`, "PUT", {
        warningLimit: 1,
        allowOtherInvitees: false,
      })
    ).status,
    200,
  );
  assert.equal(
    (await ana(`${url}/proxies`, "POST", { principalId: names[1], proxyId: names[2] })).status,
    403,
  );
  const first = await ana(`${url}/proxies`, "POST", { proxyId: names[2], reference: "V-001" });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.warning, "");
  const second = await bea(`${url}/proxies`, "POST", { proxyId: names[2] });
  assert.equal(second.status, 201);
  assert.match(second.data.warning, /supera el límite/);
  assert.equal((await celia(url)).data.meetingVote.proxies.length, 2);
  assert.equal((await celia(`${url}/proxies/${first.data.id}`, "DELETE")).status, 403);
  assert.equal((await ana(`${url}/proxies/${first.data.id}`, "DELETE")).status, 200);
  const voteProxy = (id) => celia(`${url}/proxy-ballot`, "POST", { voterId: id, choices: [0] });
  assert.equal((await voteProxy(names[0])).status, 403);
  assert.equal((await voteProxy(names[1])).status, 201);
  assert.equal((await bea(`${url}/ballot`, "POST", { choices: [1] })).status, 409);
  const detail = (await admin(url)).data;
  assert.deepEqual(
    detail.meetingVote.channels.map(({ channel, weight }) => ({ channel, weight })),
    [{ channel: "proxy", weight: 35 }],
  );
  // Con votos emitidos la reunión se conserva: no se puede borrar el escrutinio.
  const proxiesBefore = db
    .prepare("SELECT COUNT(*) AS n FROM meeting_vote_proxies WHERE postId=?")
    .get(meeting.id).n;
  const channelsBefore = db
    .prepare("SELECT COUNT(*) AS n FROM meeting_ballot_channel WHERE postId=?")
    .get(meeting.id).n;
  assert.equal((await admin(url, "DELETE")).status, 409);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM meeting_vote_proxies WHERE postId=?").get(meeting.id).n,
    proxiesBefore,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM meeting_ballot_channel WHERE postId=?").get(meeting.id).n,
    channelsBefore,
  );
});
