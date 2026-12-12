import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import * as meetingNotice from "../../public/js/features/meeting-notice-ui.js";
import * as meetingVotes from "../../public/js/features/meeting-votes.js";

const html = readFileSync("public/index.html", "utf8");
const source = readFileSync("public/js/features/communication.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");
const censusSource = readFileSync("public/js/coefficient-census.js", "utf8").replace(
  /\bexport (?=(async )?function)/g,
  "",
);
const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const post = (id = "p1", readAt = "") => ({
  id,
  title: `Publicación ${id}`,
  body: "Aviso general",
  communityId: "c1",
  communityName: "Comunidad",
  phase: "active",
  type: "notice",
  updatedAt: "2026-11-18T12:00:00Z",
  publishAt: "2026-11-18T12:00:00Z",
  recipient: { readAt },
  audience: { mode: "all" },
  priority: "normal",
});
function fixture(t) {
  const dom = new JSDOM(html, { url: "http://localhost", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window,
    calls = [];
  Object.assign(w, meetingNotice, meetingVotes);
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.setInterval = () => 0;
  w.state = { currentUserId: "u1" };
  w.hasPermission = () => true;
  w.h = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");
  w.createExportDropdown = () => null;
  w.toast = () => {};
  w.fieldLabel = () => "";
  w.mensajeDeValidez = () => "";
  w.validateDocumentFiles = () => null;
  let rows = [post()],
    load = null,
    meta = {
      communities: [{ id: "c1", name: "Comunidad", canManage: true }],
      selectors: [],
    };
  w.api = {
    communication: async (route, method, payload) => {
      calls.push({ route, method, payload, user: w.state.currentUserId });
      if (route === "/metadata") return structuredClone(meta);
      if (route === "/posts") return load ? load() : structuredClone(rows);
      if (route === "/inbox/read-all") {
        rows = rows.map((p) => ({ ...p, recipient: { readAt: "2026-11-18T12:30:00Z" } }));
        return { readAt: "2026-11-18T12:30:00Z" };
      }
      throw new Error(`Ruta inesperada: ${route}`);
    },
  };
  w.eval(
    censusSource +
      "\n" +
      source +
      "\nwindow.inboxTest={refreshCommunication,getCommunicationSnapshot,openEditor,validateEditorStep};",
  );
  return {
    w,
    calls,
    badge: () => w.document.querySelector("[data-comm-unread]"),
    rows: (value) => {
      rows = value;
    },
    load: (value) => {
      load = value;
    },
    metadata: (value) => {
      meta = value;
    },
    refresh: () => w.inboxTest.refreshCommunication(),
  };
}
test("comunicaciones: el contador usa los datos y se oculta al marcar todo como leído", async (t) => {
  const f = fixture(t);
  f.rows([post("p1"), post("p2"), post("p3", "leído")]);
  await f.refresh();
  assert.equal(f.badge().textContent, "2");
  assert.equal(f.badge().hidden, false);
  f.w.document.querySelector("#comm-inbox-link").click();
  await flush();
  assert.match(f.w.document.querySelector("#comm-dialog").textContent, /documentación y cuotas/);
  f.w.document.querySelector("#comm-inbox-read-all").click();
  await flush();
  assert.equal(f.badge().textContent, "0");
  assert.equal(f.badge().hidden, true);
  assert.ok(f.calls.some((c) => c.route === "/inbox/read-all" && c.method === "POST"));
});
test("comunicaciones: el selector de estado muestra el histórico al cambiar de opción", async (t) => {
  const f = fixture(t);
  f.rows([post(), { ...post("junta"), type: "meeting", phase: "finished" }]);
  await f.refresh();
  const { document, Event } = f.w;
  assert.equal(document.querySelector('[data-open-post="junta"]'), null);
  const filter = document.querySelector("#comm-filter");
  filter.value = "all";
  filter.dispatchEvent(new Event("change", { bubbles: true }));
  assert.ok(document.querySelector('[data-open-post="junta"]'));
});

test("comunicaciones: una respuesta anterior no restaura el contador después de leer", async (t) => {
  const f = fixture(t);
  await f.refresh();
  f.w.document.querySelector("#comm-inbox-link").click();
  await flush();
  const slow = deferred();
  f.load(() => slow.promise);
  const refreshing = f.refresh();
  f.w.document.querySelector("#comm-inbox-read-all").click();
  await flush();
  assert.equal(f.badge().hidden, true);
  slow.resolve([post()]);
  await refreshing;
  assert.equal(f.badge().hidden, true);
  assert.equal(f.badge().textContent, "0");
});
test("comunicaciones: cambiar de cuenta descarta respuestas y contadores de la anterior", async (t) => {
  const f = fixture(t);
  await f.refresh();
  const slow = deferred();
  f.load(() => slow.promise);
  const old = f.refresh();
  f.w.state.currentUserId = "u2";
  f.load(() => Promise.resolve([]));
  await f.refresh();
  assert.equal(f.badge().hidden, true);
  slow.resolve([post("antigua")]);
  await old;
  assert.equal(f.badge().hidden, true);
  assert.equal(f.w.inboxTest.getCommunicationSnapshot().posts.length, 0);
});

test("copropiedad UI: muestra la advertencia sin exponer HTML ni bloquear el registro de respuesta", (t) => {
  const f = fixture(t);
  f.w.eval(
    "window.inboxTest.participationView=participationView;window.inboxTest.meetingView=meetingView;",
  );
  const p = {
    ...post(),
    poll: {
      type: "vote",
      question: "¿Se aprueba?",
      closesAt: "2099-01-01T00:00:00Z",
      electorate: "owners",
      options: ["Sí", "No"],
    },
    ballot: [],
    pollOpen: true,
    canVote: true,
    comments: [],
    commentsEnabled: false,
    representationNotice: "Otro cotitular ya respondió. <img src=x onerror=alert(1)>",
  };
  const root = f.w.document.createElement("div");
  root.innerHTML = f.w.inboxTest.participationView(p);
  assert.match(root.querySelector("[role=status]").textContent, /Otro cotitular/);
  assert.equal(root.querySelector("img"), null);
  assert.ok(root.querySelector("#comm-ballot"));
  const meeting = {
    ...post(),
    meeting: { location: "Salón", agenda: "Orden del día", tasks: [] },
    files: [],
    canManage: true,
    canRecordAttendance: false,
    attendance: {
      censusStatus: "legacy_unavailable",
      participants: [
        {
          id: "user:u1",
          kind: "legacy_recipient",
          name: "Socia",
          userId: "u1",
          invited: true,
          rsvp: "accepted",
        },
      ],
    },
  };
  root.innerHTML = f.w.inboxTest.meetingView(meeting);
  assert.equal(root.querySelector("[data-attendance]"), null);
  assert.match(root.textContent, /La asistencia se habilita al comenzar/);
  root.innerHTML = f.w.inboxTest.meetingView({ ...meeting, canRecordAttendance: true });
  assert.equal(root.querySelector("[data-attendance] select").disabled, false);
});

test("comunicación UI: al faltar un campo lo marca, enfoca y no duplica el punto final", async (t) => {
  const f = fixture(t);
  await f.refresh();
  f.w.fieldLabel = (el) => (el.name === "title" ? "Título" : el.name);
  f.w.mensajeDeValidez = () => "completa este campo";
  f.w.inboxTest.openEditor();
  const form = f.w.document.querySelector("#comm-editor");
  const title = form.elements.title;

  assert.equal(f.w.inboxTest.validateEditorStep(), false);
  assert.equal(title.getAttribute("aria-invalid"), "true");
  assert.ok(title.closest("label").classList.contains("field-error"));
  assert.equal(
    f.w.document.querySelector("#comm-error").textContent,
    "Título: completa este campo.",
  );
  assert.equal(f.w.document.activeElement, title);

  f.w.mensajeDeValidez = () => "El título no es válido.";
  f.w.inboxTest.validateEditorStep();
  assert.equal(
    f.w.document.querySelector("#comm-error").textContent,
    "Título: El título no es válido.",
  );
  assert.equal(f.w.document.querySelector("#comm-error").textContent.includes(".."), false);

  title.value = "Aviso";
  title.dispatchEvent(new f.w.Event("input", { bubbles: true }));
  assert.equal(title.hasAttribute("aria-invalid"), false);
  assert.equal(title.closest("label").classList.contains("field-error"), false);
  assert.equal(f.w.document.querySelector("#comm-error").textContent, "");
});

test("comunicación UI: el editor no preselecciona una comunidad solo de lectura", async (t) => {
  const f = fixture(t);
  f.metadata({
    communities: [
      { id: "c1", name: "Gestionable", canManage: true, regimen: "lph" },
      { id: "c2", name: "Solo lectura", canManage: false, regimen: "asociacion" },
    ],
    selectors: [],
  });
  await f.refresh();
  f.w.document.querySelector("#comm-community").value = "c2";
  f.w.inboxTest.openEditor();
  const form = f.w.document.querySelector("#comm-editor");
  assert.equal(form.elements.communityId.value, "c1");
  assert.equal(
    [...form.elements.communityId.options].some((option) => option.value === "c2"),
    false,
  );
});

test("comunicación UI: el formulario se adapta al tipo y filtra los destinatarios", async (t) => {
  const f = fixture(t);
  f.metadata({
    communities: [{ id: "c1", name: "Comunidad", canManage: true, regimen: "lph" }],
    selectors: [
      {
        communityId: "c1",
        owners: [
          { id: "o1", name: "Ana Pérez" },
          { id: "o2", name: "Bruno Díaz" },
        ],
        tenants: [{ id: "t1", name: "Carla Ruiz" }],
        properties: [
          { id: "p1", name: "Comunidad · Calle 1" },
          { id: "p2", name: "Comunidad · Calle 2" },
        ],
      },
    ],
  });
  await f.refresh();
  f.w.inboxTest.openEditor();
  const { document, Event } = f.w;
  const form = document.querySelector("#comm-editor");
  const startField = form.elements.startsAt.closest("label");
  assert.equal(startField.hidden, true, "un aviso no muestra fechas de evento");
  assert.equal(document.querySelector("#comm-meeting-fields").hidden, true);

  form.elements.type.value = "event";
  form.elements.type.dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(startField.hidden, false, "un evento muestra el horario");
  assert.equal(document.querySelector("#comm-meeting-fields").hidden, true);

  form.elements.type.value = "meeting";
  form.elements.type.dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(startField.hidden, false);
  assert.equal(document.querySelector("#comm-meeting-fields").hidden, false);

  form.elements.audienceMode.value = "selected";
  form.elements.audienceMode.dispatchEvent(new Event("change", { bubbles: true }));
  const search = form.querySelector('[data-audience-search="ownerIds"]');
  assert.ok(search, "la lista de propietarios tiene buscador");
  const labels = [
    ...form.querySelectorAll('[data-audience-list="ownerIds"] .comm-selector-list label'),
  ];
  const ana = labels.find((label) => label.textContent.includes("Ana"));
  const bruno = labels.find((label) => label.textContent.includes("Bruno"));
  const empty = form.querySelector('[data-audience-list="ownerIds"] [data-audience-empty]');

  search.value = "bruno";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(ana.hidden, true);
  assert.equal(bruno.hidden, false);
  assert.equal(empty.hidden, true);

  search.value = "sin coincidencias";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(bruno.hidden, true);
  assert.equal(empty.hidden, false);
});

test("comunicación UI: la consulta anuncia como obligatorios los campos que bloquean el avance", async (t) => {
  const f = fixture(t);
  await f.refresh();
  f.w.inboxTest.openEditor();
  const form = f.w.document.querySelector("#comm-editor");
  form.elements.hasPoll.checked = true;
  form.elements.hasPoll.dispatchEvent(new f.w.Event("change"));
  for (const name of ["pollQuestion", "pollOptions", "pollClosesAt"]) {
    const control = form.elements[name];
    const label = control.closest("label")?.textContent || "";
    assert.equal(control.required, true, `${name} debe ser obligatorio`);
    assert.match(label, /\*/, `${name} debe mostrar el asterisco de obligatorio`);
    assert.doesNotMatch(label, /opcional/i, `${name} no debe anunciarse opcional`);
  }
});
