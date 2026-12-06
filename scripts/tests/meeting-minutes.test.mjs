import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { inflateSync } from "node:zlib";
import createDOMPurify from "dompurify";
import express from "express";
import { JSDOM } from "jsdom";
import { verifyExistingData } from "../../deploy/verify-existing-data.mjs";

const directory = mkdtempSync(path.join(tmpdir(), "meeting-minutes-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.APP_DEMO_DATA = "true";
process.env.APP_REQUIRE_EXISTING_DB = "false";
process.env.NODE_ENV = "test";
let db, store, attendance, minutes, server, base, manager, owner, outsider;
const communityId = "com-seed-1";
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const knownTask = "Revisar el presupuesto del tejado";

before(async () => {
  ({ db } = await import("../../src/db.js"));
  const { seedIfEmpty } = await import("../../src/seed.js");
  seedIfEmpty();
  store = await import("../../src/communication-store.js");
  attendance = await import("../../src/meeting-attendance.js");
  minutes = await import("../../src/meeting-minutes.js");
  const { default: router } = await import("../../src/routes/communications.js");
  const user = db.prepare("SELECT * FROM users WHERE usuario=?");
  manager = user.get("super_admin");
  owner = user.get("urucp1");
  outsider = { id: "unrelated-fixture", activo: 1, rol: owner.rol };
  assert.ok(manager && owner);
  const actors = { manager, owner, outsider };
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, _res, next) => {
    req.user = actors[req.get("x-test-actor")] || outsider;
    next();
  });
  app.use(router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db?.close();
  rmSync(directory, { recursive: true, force: true });
});

async function request(url, method = "GET", data, actor = "manager") {
  const multipart = data instanceof FormData;
  const response = await fetch(base + url, {
    method,
    headers: {
      "X-Test-Actor": actor,
      ...(multipart ? {} : { "Content-Type": "application/json" }),
    },
    body: data === undefined || multipart ? data : JSON.stringify(data),
  });
  const mime = response.headers.get("content-type");
  return {
    status: response.status,
    body: mime?.startsWith("application/json")
      ? await response.json()
      : Buffer.from(await response.arrayBuffer()),
    mime,
  };
}

function insertMeeting(extra = {}, { historical = false } = {}) {
  const id = randomUUID();
  const post = {
    type: "meeting",
    title: "Junta del edificio",
    body: "Convocatoria de prueba",
    status: "published",
    publishAt: ago(48),
    startsAt: ago(3),
    endsAt: ago(2),
    archiveAt: "",
    channels: ["sms"],
    audience: { mode: "owners", ownerIds: [], tenantIds: [], propertyIds: [] },
    meeting: {
      location: "Salón vecinal",
      agenda: "1. Reparar el tejado",
      tasks: [
        { title: knownTask, dueAt: ago(-200), responsible: "Ana", done: false },
        { title: "Una tarea que ya se cerró", done: true },
      ],
    },
    poll: null,
    ...extra,
  };
  db.prepare(
    `INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt)
     VALUES (?,?,?,?,?,?)`,
  ).run(id, communityId, JSON.stringify(post), manager.id, ago(48), ago(48));
  if (historical) {
    store.audit(id, manager.id, "published");
    db.prepare(
      "INSERT INTO communication_recipients(postId,userId,rsvp) VALUES (?,?,'accepted')",
    ).run(id, owner.id);
  } else store.materialize();
  return store.postById(id);
}

const pathFor = (post) => `/posts/${post.id}/minutes`;
const filePath = (post, fileId) => `/posts/${post.id}/files/${fileId}`;
const richBody = (content) => ({ body: { format: "html", content } });
function count(table, postId, filter = "") {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE postId=? ${filter}`).get(postId).n;
}

function pdfText(pdf) {
  return [...pdf.toString("latin1").matchAll(/\bstream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map(([, stream]) => inflateSync(Buffer.from(stream, "latin1")).toString("latin1"))
    .flatMap((stream) =>
      [...stream.matchAll(/\[(.*?)\] TJ/g)].map(([, line]) =>
        [...line.matchAll(/<([a-f0-9]+)>/gi)]
          .map(([, hex]) => Buffer.from(hex, "hex").toString("latin1"))
          .join(""),
      ),
    )
    .join(" ");
}

test("genera el borrador con convocatoria, asistencia, quórum, votos consolidados y tareas pendientes", async () => {
  const post = insertMeeting({
    meeting: {
      location: "Salón vecinal",
      agenda: "1. Reparar el tejado",
      notice: { type: "ordinary", minimumDays: 6, secondCallMinutes: 30 },
      tasks: [
        { title: knownTask, responsible: "Ana", done: false },
        { title: "Ya ejecutada", done: true },
      ],
    },
    poll: {
      type: "vote",
      question: "¿Se repara el tejado?",
      options: ["A favor", "En contra", "Abstención"],
      electorate: "owners",
      closesAt: ago(1),
      votingRule: { censo: "propietarios", unidad: "cuenta", mayoriaOrdinaria: "simple" },
    },
  });
  const data = attendance.readMeetingAttendance(post, manager);
  const [present, represented] = data.participants.filter((p) => p.ownerId);
  attendance.saveMeetingAttendance(
    post,
    { participantId: present.id, mode: "in_person" },
    manager.id,
  );
  attendance.saveMeetingAttendance(
    post,
    {
      participantId: represented.id,
      mode: "represented",
      representation: {
        representativeId: present.id,
        reference: "Documento interno que no se publica",
      },
    },
    manager.id,
  );
  attendance.saveMeetingQuorum(
    post,
    {
      call: "second",
      matter: "Reparación",
      thresholds: { second: { peoplePercent: 25, coefficientPercent: 40 } },
    },
    manager.id,
  );
  const census = store.votingCensus(post);
  const [online, room] = [...new Set(census.owners.map((p) => p.userId))];
  const vote = db.prepare(
    `INSERT INTO communication_ballots(postId,userId,choices,createdAt,weight,weightFrozen)
     VALUES (?,?,?,?,1,1)`,
  );
  vote.run(post.id, online, "[0]", ago(2));
  vote.run(post.id, room, "[1]", ago(2));
  db.prepare(
    "INSERT INTO meeting_ballot_channel(postId,voterId,channel,actorId) VALUES (?,?,'room',?)",
  ).run(post.id, room, manager.id);

  const generated = await request(pathFor(post), "POST", {});
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  assert.equal(generated.body.version, 1);
  assert.equal(generated.body.format, "plain");
  assert.equal(generated.body.createdBy, manager.id);
  for (const fragment of [
    "Tipo: Ordinaria",
    "Segunda convocatoria prevista",
    "Reparar el tejado",
    `${present.name} (presencial)`,
    `${represented.name} (representada por ${present.name})`,
    "constitución registrada: segunda",
    "Umbral registrado para cuotas: 40 %",
    "Votos registrados: 2",
    "en línea 1, en sala 1",
    "Denominador: 2",
    "Peso a favor: 1; en contra: 1; abstención: 0",
    knownTask,
  ])
    assert.ok(generated.body.body.includes(fragment), fragment);
  assert.doesNotMatch(
    generated.body.body,
    /Ya ejecutada|Documento interno|acuerdo adoptado|válida la constitución/i,
  );
  const edited = await request(`${pathFor(post)}/1`, "PUT", richBody("<p>Redacción aprobada</p>"));
  assert.equal(edited.status, 201, JSON.stringify(edited.body));
  assert.equal((await request(`${pathFor(post)}/2/publish`, "POST", {})).status, 201);
});

test("los datos históricos no se convierten en evidencia inexistente; solo se generan actas de juntas cerradas", async () => {
  const historical = insertMeeting({}, { historical: true });
  const result = await request(pathFor(historical), "POST", {});
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.match(result.body.body, /No consta asistencia registrada/);
  assert.match(result.body.body, /No consta un censo congelado/);
  assert.match(result.body.body, /No consta ninguna votación/);
  const future = insertMeeting({ endsAt: ago(-2) });
  assert.equal((await request(pathFor(future), "POST", {})).status, 409);
  const openPoll = insertMeeting({
    poll: { type: "vote", electorate: "recipients", options: ["Sí", "No"], closesAt: ago(-3) },
  });
  assert.equal((await request(pathFor(openPoll), "POST", {})).status, 409);
  const cancelled = insertMeeting({ status: "cancelled" });
  assert.equal((await request(pathFor(cancelled), "POST", {})).status, 409);
});

test("versiones append-only, permisos, publicación atómica, carrera y corrección de un PDF publicado", async () => {
  const post = insertMeeting({}, { historical: true });
  const url = pathFor(post);
  const generated = await request(url, "POST", {});
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  for (const actor of ["owner", "outsider"]) {
    assert.equal((await request(url, "GET", undefined, actor)).status, 403);
    assert.equal((await request(`${url}/1`, "GET", undefined, actor)).status, 403);
    assert.equal((await request(url, "POST", {}, actor)).status, 403);
    assert.equal((await request(`${url}/1`, "PUT", { body: "sin permiso" }, actor)).status, 403);
    assert.equal((await request(`${url}/1/publish`, "POST", {}, actor)).status, 403);
  }
  assert.equal((await request(`${url}/1`, "PUT", { body: "a\u0000b" })).status, 400);
  const literal = "<b>Texto literal</b>\nEdición del acta.";
  const edited = await request(`${url}/1`, "PUT", { body: literal });
  assert.equal(edited.status, 201, JSON.stringify(edited.body));
  assert.equal(edited.body.body, literal);
  assert.equal(edited.body.format, "plain");
  assert.equal(edited.body.version, 2);
  assert.equal((await request(`${url}/1`)).body.body, generated.body.body);
  assert.equal((await request(`${url}/1`, "PUT", { body: "edición atrasada" })).status, 409);
  assert.equal((await request(`${url}/1/publish`, "POST", {})).status, 409);
  const postVersion = store.postById(post.id).version;
  const marked = ago(1);
  db.prepare("UPDATE communication_recipients SET readAt=? WHERE postId=?").run(marked, post.id);

  db.exec(`CREATE TEMP TRIGGER fail_minutes_queue BEFORE INSERT ON communication_outbox
    WHEN NEW.kind='minutes' BEGIN SELECT RAISE(ABORT,'fallo simulado al encolar'); END;`);
  try {
    assert.equal((await request(`${url}/2/publish`, "POST", {})).status, 500);
  } finally {
    db.exec("DROP TRIGGER fail_minutes_queue");
  }
  assert.equal(count("communication_files", post.id), 0);
  assert.equal(count("communication_audit", post.id, "AND action='minutes-published'"), 0);
  assert.equal(store.postById(post.id).version, postVersion);
  assert.equal(
    db.prepare("SELECT readAt FROM communication_recipients WHERE postId=?").get(post.id).readAt,
    marked,
  );
  assert.equal((await request(`${url}/2`)).body.fileId, null);

  const results = await Promise.all([
    request(`${url}/2/publish`, "POST", {}),
    request(`${url}/2/publish`, "POST", {}),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const published = results.find((r) => r.status === 201).body;
  assert.equal(published.publishedBy, manager.id);
  const file = filePath(post, published.fileId);
  const pdf = await request(file, "GET", undefined, "owner");
  assert.equal(pdf.status, 200);
  assert.equal(pdf.mime, "application/pdf");
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdfText(pdf.body).includes("<b>Texto literal</b>"));
  assert.match(pdfText(pdf.body), /No certifica la constitución/);
  assert.equal((await request(file, "GET", undefined, "outsider")).status, 404);
  assert.equal((await request(file, "DELETE")).status, 409);
  assert.equal((await request(`${file}/final`, "POST")).status, 409);
  assert.equal(store.postById(post.id).version, postVersion + 1);
  assert.equal(count("communication_outbox", post.id, "AND kind='minutes'"), 1);
  assert.equal(
    db.prepare("SELECT readAt FROM communication_recipients WHERE postId=?").get(post.id).readAt,
    "",
  );
  const ref = minutes.getPublishedMinutesReference(post.id, published.fileId, owner);
  assert.ok(ref);
  assert.equal(ref.fileId, published.fileId);
  assert.equal(ref.version, 2);
  assert.equal(minutes.getPublishedMinutesReference(post.id, published.fileId, outsider), null);

  const correction = await request(`${url}/2`, "PUT", { body: "Corrección al acta" });
  assert.equal(correction.status, 201, JSON.stringify(correction.body));
  assert.equal(correction.body.version, 3);
  const next = await request(`${url}/3/publish`, "POST", {});
  assert.equal(next.status, 201, JSON.stringify(next.body));
  assert.notEqual(next.body.fileId, published.fileId);
  assert.deepEqual((await request(file)).body, pdf.body);
  assert.equal((await request(`${url}/2`)).body.body, literal);
  assert.equal(count("communication_outbox", post.id, "AND kind='minutes'"), 2);
  assert.deepEqual(
    (await request(url)).body.versions.map((r) => r.version),
    [3, 2, 1],
  );
  assert.equal((await request(`/posts/${post.id}`, "DELETE")).status, 409);
  assert.equal(count("meeting_minutes_versions", post.id), 3);
});

test("la migración mantiene el texto literal y los PDF de la instalación anterior", async () => {
  const post = insertMeeting({}, { historical: true });
  const url = pathFor(post);
  const literal = "Acta antigua con texto <b>literal</b> y &amp; sin interpretar";
  assert.equal((await request(url, "POST", {})).status, 201);
  assert.equal((await request(`${url}/1`, "PUT", { body: literal })).status, 201);
  const published = await request(`${url}/2/publish`, "POST", {});
  assert.equal(published.status, 201);
  const file = filePath(post, published.body.fileId);
  const pdf = (await request(file)).body;

  // Solo en el fixture temporal: simula la tabla del esquema anterior.
  db.exec("ALTER TABLE meeting_minutes_versions DROP COLUMN format");
  const result = await verifyExistingData({
    dataDir: directory,
    loadDatabase: () => import("../../src/db.js?oldMinutesFormat"),
  });
  assert.equal(result.status, "ok");
  assert.deepEqual((await request(`${url}/2`)).body, published.body);
  assert.deepEqual((await request(file)).body, pdf);
});

test("sanea las versiones HTML y renderiza los bloques y el énfasis en el PDF", async () => {
  const post = insertMeeting({}, { historical: true });
  const url = pathFor(post);
  assert.equal((await request(url, "POST", {})).status, 201);
  for (const invalid of [
    "<p>&nbsp;&#8203;<br></p>",
    "<script>Solo script</script>",
    "<p>&#11;</p>",
    "a".repeat(200_001),
  ]) {
    assert.equal((await request(`${url}/1`, "PUT", richBody(invalid))).status, 400);
  }
  assert.equal(
    (await request(`${url}/1`, "PUT", { body: { format: "markdown", content: "Otro formato" } }))
      .status,
    400,
  );
  const edited = await request(
    `${url}/1`,
    "PUT",
    richBody(`<h3 style="color:red">Decisiones &amp; próximos pasos</h3>
      <p>Primer párrafo con <strong>énfasis <em>combinado</em></strong>.</p>
      <div>Segundo bloque<br>Continúa con &lt;tres&gt; firmas.</div>
      <ol><li>Primer punto</li><li>Segundo punto<ul><li>Subpunto</li></ul></li></ol>
      <!-- texto no visible --><script>Contenido de script</script><img src="x" onerror="alert(1)">
      <p><a href="jav&#97;script:alert(1)">Enlace sin destino</a></p>`),
  );
  assert.equal(edited.status, 201, JSON.stringify(edited.body));
  const { body, format, version } = edited.body;
  assert.equal(format, "html");
  assert.equal(version, 2);
  assert.match(body, /<h3>Decisiones &amp; próximos pasos<\/h3>/);
  assert.match(body, /<ol><li>Primer punto<\/li><li>Segundo punto<ul><li>Subpunto<\/li><\/ul>/);
  assert.match(body, /<strong>énfasis <em>combinado<\/em><\/strong>/);
  assert.doesNotMatch(body, /script|onerror|<img|style=|no visible|<a[ >]/i);
  assert.equal((await request(`${url}/2`, "PUT", richBody(body))).status, 400);
  assert.equal((await request(`${url}/2`)).body.body, body);
  assert.deepEqual(
    (await request(url)).body.versions.map((r) => r.format),
    ["html", "plain"],
  );

  const published = await request(`${url}/2/publish`, "POST", {});
  assert.equal(published.status, 201, JSON.stringify(published.body));
  const file = await request(filePath(post, published.body.fileId), "GET", undefined, "owner");
  assert.equal(file.status, 200);
  const rendered = pdfText(file.body);
  assert.match(rendered, /Decisiones & próximos pasos/);
  assert.match(rendered, /Primer párrafo con\s+énfasis\s+combinado/);
  assert.match(rendered, /Segundo bloque Continúa con <tres> firmas\./);
  assert.match(rendered, /1\.\s+Primer punto 2\.\s+Segundo punto \x95\s+Subpunto/);
  assert.match(rendered, /Enlace sin destino/);
  assert.doesNotMatch(rendered, /<\/?(?:h3|p|div|li|strong|em)\b|script|no visible/i);
  assert.match(file.body.toString("latin1"), /\/BaseFont \/Helvetica-BoldOblique/);
  assert.equal(
    db.prepare("SELECT name FROM communication_files WHERE id=?").get(published.body.fileId).name,
    "Acta - versión 2.pdf",
  );
  assert.equal(
    minutes.getPublishedMinutesReference(post.id, published.body.fileId, owner).version,
    2,
  );
});

test("un acta PDF manual publicada conserva su flujo y sirve como referencia para acuerdos", async () => {
  const post = insertMeeting({}, { historical: true });
  const form = new FormData();
  form.append("kind", "minutes");
  form.append("file", new Blob(["%PDF-1.4\n%%EOF"], { type: "application/pdf" }), "acta.pdf");
  const uploaded = await request(`/posts/${post.id}/files`, "POST", form);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const fileId = uploaded.body.id;
  assert.equal(minutes.getPublishedMinutesReference(post.id, fileId, owner), null);
  assert.equal((await request(filePath(post, fileId), "GET", undefined, "owner")).status, 404);
  assert.equal((await request(`${filePath(post, fileId)}/final`, "POST", {})).status, 200);
  const ref = minutes.getPublishedMinutesReference(post.id, fileId, owner);
  assert.equal(ref.fileId, fileId);
  assert.equal(ref.version, null);
  assert.equal(ref.publishedAt, null);
});

test("un traslado de comunidad no comparte los borradores ni los PDF generados con el nuevo ámbito", async () => {
  const post = insertMeeting({}, { historical: true });
  const url = pathFor(post);
  assert.equal((await request(url, "POST", {})).status, 201);
  const published = await request(`${url}/1/publish`, "POST", {});
  assert.equal(published.status, 201);
  const fileId = published.body.fileId;
  assert.equal((await request(filePath(post, fileId))).status, 200);
  db.prepare("UPDATE communication_posts SET communityId=? WHERE id=?").run("com-seed-2", post.id);
  const moved = await request(url);
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.body.versions, []);
  assert.equal((await request(`${url}/1`)).status, 404);
  assert.equal((await request(filePath(post, fileId))).status, 404);
  assert.equal(minutes.getPublishedMinutesReference(post.id, fileId, manager), null);
});

test("el panel distingue texto plano de HTML, edita con formato, consulta el histórico y publica", async (t) => {
  const literal = 'Convocatoria <img src="x"><b>Texto literal</b>\nOtra línea';
  const post = insertMeeting({ body: literal }, { historical: true });
  const dom = new JSDOM("<dialog open></dialog>", { runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  const pending = [];
  const opened = [];
  const commands = [];
  Object.assign(w, {
    dialog: w.document.querySelector("dialog"),
    DOMPurify: createDOMPurify(w),
    state: { currentUserId: manager.id },
    date: () => "fecha",
    confirm: () => true,
    action: (fn) => pending.push(fn()),
    request: async (...args) => {
      const response = await request(...args);
      assert.ok(response.status < 400, JSON.stringify(response.body));
      return response.body;
    },
    refreshCommunication: async () => {},
    openPost: async (...args) => opened.push(args),
    toast: () => {},
  });
  w.document.execCommand = (...args) => commands.push(args);
  const source = (module) =>
    readFileSync(new URL(`../../public/js/${module}.js`, import.meta.url), "utf8")
      .replace(/^import .*;\r?\n/gm, "")
      .replace(/^export /gm, "");
  w.eval(`${source("html")}\n${source("rich-text")}\nwindow.h = escapeHtml;`);
  const js = readFileSync(
    new URL("../../public/js/features/communication.js", import.meta.url),
    "utf8",
  );
  const start = js.indexOf("function filesView(");
  const bindStart = js.indexOf("function bindGeneratedMinutes(");
  assert.ok(bindStart > start && start >= 0);
  w.eval(js.slice(start, js.indexOf("\n}", bindStart) + 2));
  assert.doesNotMatch(w.filesView({ files: [], canManage: false }, "minutes"), /data-open-minutes/);
  w.dialog.innerHTML = w.filesView({ ...post, files: [], canManage: true }, "minutes");
  w.bindGeneratedMinutes({ ...post, history: [] });
  const select = (selector) => w.dialog.querySelector(selector);
  select("[data-open-minutes]").click();
  await pending.shift();
  select("[data-generate-minutes]").click();
  await pending.shift();
  const bodyField = () => select("[data-minutes-body]");
  assert.equal(bodyField().getAttribute("contenteditable"), "true");
  assert.ok(bodyField().textContent.includes(literal.replace("\n", "")));
  assert.ok(bodyField().querySelector("br"));
  assert.equal(select("img, b"), null);
  select('[data-rich-value="h3"]').click();
  assert.deepEqual(commands.at(-1), ["formatBlock", false, "h3"]);
  bodyField().innerHTML =
    '<h3>Encabezado</h3><div><strong>Texto editado</strong></div><img src="x">';
  bodyField().dispatchEvent(new w.Event("input", { bubbles: true }));
  select("[data-publish-generated-minutes]").click();
  await assert.rejects(pending.shift(), /Guarda el texto/);
  select("[data-minutes-editor]").requestSubmit();
  await pending.shift();
  assert.equal(bodyField().querySelector("h3").textContent, "Encabezado");
  assert.equal(bodyField().querySelector("strong").textContent, "Texto editado");
  assert.equal(select("img"), null);
  assert.equal((await request(`${pathFor(post)}/2`)).body.format, "html");
  assert.equal(select("[data-minutes-version]").value, "2");

  for (const version of ["1", "2"]) {
    const history = select("[data-minutes-version]");
    history.value = version;
    history.dispatchEvent(new w.Event("change", { bubbles: true }));
    await pending.shift();
    assert.equal(bodyField().getAttribute("aria-readonly"), String(version === "1"));
    assert.equal(!!select(".rich-text-toolbar"), version === "2");
  }
  select("[data-publish-generated-minutes]").click();
  await pending.shift();
  assert.deepEqual(opened, [[post.id, "meeting"]]);
  assert.ok((await request(`${pathFor(post)}/2`)).body.fileId);
});
