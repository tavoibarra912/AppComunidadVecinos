import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import express from "express";
import { JSDOM } from "jsdom";
import { noticeTiming } from "../../public/js/features/meeting-notice-rules.js";
import {
  bindMeetingNoticeEditor,
  meetingNoticeCallout,
  meetingNoticeEditorFields,
} from "../../public/js/features/meeting-notice-ui.js";

const directory = mkdtempSync(path.join(tmpdir(), "meeting-notice-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.APP_REQUIRE_EXISTING_DB = "false";
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { default: api } = await import("../../src/routes/index.js");
const { materialize, profiles } = await import("../../src/communication-store.js");
const { processCommunications } = await import("../../src/communication-worker.js");

const communityId = "com-seed-1";
const hour = 3600000;
const time = (hours = 0) => new Date(Date.now() + hours * hour).toISOString();
let server, base, admin, owner, outsider, scoped, ownerId, unlinkedId;

function client() {
  let cookie = "";
  return async (url, method = "GET", data, pdf = false) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(data instanceof FormData ? {} : { "Content-Type": "application/json" }),
      },
      body: data === undefined || data instanceof FormData ? data : JSON.stringify(data),
    });
    if (response.headers.get("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return {
      status: response.status,
      headers: response.headers,
      data: pdf && response.ok ? Buffer.from(await response.arrayBuffer()) : await response.json(),
    };
  };
}
const posts = "/communications/posts";
const distribution = (id) => `${posts}/${id}/meeting-notice/distribution`;
const pdf = (id) => `${posts}/${id}/meeting-notice.pdf`;
function meeting(notice = { type: "ordinary" }) {
  return {
    communityId,
    type: "meeting",
    title: "Junta de presupuestos",
    body: "Se ruega puntualidad.",
    priority: "normal",
    status: "published",
    publishAt: time(-1),
    startsAt: time(48),
    endsAt: time(51),
    audience: { mode: "owners" },
    channels: [],
    receiptRequired: true,
    meeting: {
      location: "Salón municipal",
      url: "https://example.test/junta",
      agenda: "1. Aprobación del presupuesto.\n2. Renovación de cargos.",
      tasks: [],
      ...(notice ? { notice } : {}),
    },
  };
}
async function create(payload) {
  const result = await admin(posts, "POST", payload);
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}
const update = (post, changes) => admin(`${posts}/${post.id}`, "PUT", { ...post, ...changes });
async function attachment(id, name, kind = "attachment") {
  const form = new FormData();
  form.append("kind", kind);
  form.append("file", new Blob(["%PDF-1.4\n%%EOF\n"], { type: "application/pdf" }), name);
  const result = await admin(`${posts}/${id}/files`, "POST", form);
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.id;
}
function pdfText(bytes) {
  const streams = [
    ...bytes.toString("latin1").matchAll(/\r?\nstream\r?\n([\s\S]*?)\r?\nendstream/g),
  ];
  return streams
    .flatMap(([, data]) => {
      try {
        const source = inflateSync(Buffer.from(data, "latin1")).toString("latin1");
        return [...source.matchAll(/\[([^\]]*)\]\s*TJ/g)].map(([, line]) =>
          [...line.matchAll(/<([0-9a-f]+)>/gi)]
            .map(([, hex]) => Buffer.from(hex, "hex").toString("latin1"))
            .join(""),
        );
      } catch {
        return [];
      }
    })
    .join("\n");
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", api);
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  [admin, owner, outsider, scoped] = [client(), client(), client(), client()];
  for (const [access, name] of [
    [admin, "super_admin"],
    [owner, "urucp1"],
    [outsider, "uruci1"],
    [scoped, "ca2"],
  ]) {
    assert.equal(
      (await access("/auth/signin", "POST", { usuario: name, password: name })).status,
      200,
    );
  }
  ownerId = db.prepare("SELECT id FROM users WHERE usuario='urucp1'").get().id;
  const unlinked = profiles(communityId).owners.find((o) => o.userId !== ownerId);
  unlinkedId = unlinked.id;
  db.prepare("UPDATE owners SET userId='' WHERE id=?").run(unlinkedId);
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("plazo en días naturales de Madrid, incluidos cambios de hora y medianoche", () => {
  assert.equal(noticeTiming("2027-03-29T22:30:00Z", "2027-03-24T00:45:00Z", 6).days, 6);
  assert.equal(noticeTiming("2027-03-29T22:30:00Z", "2027-03-24T00:45:00Z", 6).warning, false);
  assert.equal(noticeTiming("2027-03-29T21:59:00Z", "2027-03-24T00:45:00Z", 6).warning, true);
  assert.equal(noticeTiming("2027-03-29T21:59:00Z", "2027-03-29T22:10:00Z", 0).warning, true);
});

test("cada comunidad propone plazos por tipo sin cambiar los valores ya guardados", async () => {
  const communityUrl = `/communities/${communityId}`;
  const original = (await admin(communityUrl)).data;
  const setConfig = async (patch, expected = 200) => {
    const current = (await admin(communityUrl)).data;
    const result = await admin(communityUrl, "PUT", {
      version: current.version,
      legalConfig: patch,
    });
    assert.equal(result.status, expected, JSON.stringify(result.data));
    return result.data;
  };
  const draft = await create({ ...meeting(), status: "draft" });
  assert.equal(draft.meeting.notice.minimumDays, 6);
  try {
    const configured = { ordinary: 12, extraordinary: 4, urgent: 2 };
    const saved = await setConfig({ convocatorias: configured });
    assert.deepEqual(saved.legalConfig.convocatorias, configured);
    const metadata = (await admin("/communications/metadata")).data;
    assert.deepEqual(
      metadata.communities.find((c) => c.id === communityId).convocatorias,
      configured,
    );
    assert.equal(metadata.communities.find((c) => c.id === "com-seed-2").convocatorias, undefined);
    const readerMetadata = (await owner("/communications/metadata")).data;
    assert.equal(
      readerMetadata.communities.find((c) => c.id === communityId).convocatorias,
      undefined,
    );
    for (const [type, days] of Object.entries(configured)) {
      const post = await create({ ...meeting({ type }), status: "draft" });
      assert.equal(post.meeting.notice.minimumDays, days);
    }

    const published = await create(meeting());
    assert.equal(published.meeting.notice.minimumDays, 12);
    assert.equal(published.meeting.notice.timing.warning, true);
    const override = await create(meeting({ type: "ordinary", minimumDays: 6 }));
    assert.equal(override.meeting.notice.minimumDays, 6);
    const other = await create({
      ...meeting({ type: "extraordinary" }),
      communityId: "com-seed-2",
    });
    assert.equal(other.meeting.notice.minimumDays, 0);
    assert.match(
      (await setConfig({ convocatorias: { ordinary: 5 } }, 400)).error,
      /ordinaria.*entre 6 y 365/,
    );
    const changed = await setConfig({ convocatorias: { ordinary: 15, urgent: null } });
    assert.deepEqual(changed.legalConfig.convocatorias, { ordinary: 15, extraordinary: 4 });
    assert.equal((await create(meeting({ type: "urgent" }))).meeting.notice.minimumDays, 0);

    const draftPublished = await update(draft, {
      status: "published",
      meeting: { ...draft.meeting, notice: { type: "ordinary" } },
    });
    assert.equal(draftPublished.status, 200, JSON.stringify(draftPublished.data));
    assert.equal(draftPublished.data.meeting.notice.minimumDays, 6);
    const cancelled = await update(published, { status: "cancelled" });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.meeting.notice.minimumDays, 12);
    assert.match(
      pdfText((await admin(pdf(published.id), "GET", undefined, true)).data),
      /plazo de referencia: 12/,
    );

    const association = await setConfig({
      regimen: "asociacion",
      convocatorias: { ordinary: null, extraordinary: "" },
    });
    assert.equal(association.legalConfig.convocatorias, undefined);
    assert.equal((await create(meeting())).meeting.notice.minimumDays, 0);
    await setConfig({ convocatorias: { ordinary: 3 } });
    assert.equal((await create(meeting())).meeting.notice.minimumDays, 3);
  } finally {
    await setConfig({
      ...original.legalConfig,
      convocatorias: { ordinary: null, extraordinary: null, urgent: null },
    });
  }
});

test("la segunda convocatoria debe quedar estrictamente antes del fin programado", async () => {
  const gap = 30;
  const startsAt = time(48);
  const second = Date.parse(startsAt) + gap * 60000;
  const ends = (offset) => new Date(second + offset).toISOString();
  const payload = {
    ...meeting({ type: "ordinary", secondCallMinutes: gap }),
    status: "draft",
    startsAt,
  };
  for (const offset of [-1, 0]) {
    const request = { ...payload, endsAt: ends(offset) };
    for (const url of [posts, "/communications/preview"]) {
      const result = await admin(url, "POST", request);
      assert.equal(result.status, 400);
      assert.match(result.data.error, /segunda convocatoria.*anterior.*fin programada/);
    }
  }
  const valid = await create({ ...payload, endsAt: ends(1) });
  assert.equal((await update(valid, { endsAt: ends(0) })).status, 400);
  assert.equal((await admin(`${posts}/${valid.id}`)).data.endsAt, ends(1));
  const informal = await create({ ...payload, endsAt: ends(-1), meeting: meeting(null).meeting });
  assert.equal(informal.meeting.notice, undefined);
});

test("la convocatoria formal se materializa con el plazo real; la informativa no la lleva", async () => {
  const normal = await create(meeting(null));
  assert.equal(normal.meeting.notice, undefined);
  assert.equal((await admin(pdf(normal.id))).status, 404);
  const ordinary = await create(meeting());
  assert.equal(ordinary.meeting.notice.minimumDays, 6);
  assert.equal(ordinary.meeting.notice.secondCallMinutes, 30);
  assert.equal(ordinary.meeting.notice.timing.warning, true);
  assert.ok(
    Date.parse(ordinary.meeting.notice.timing.effectiveAt) > Date.parse(ordinary.publishAt),
  );
  const urgent = await create(meeting({ type: "urgent", secondCallMinutes: 45 }));
  assert.equal(urgent.meeting.notice.minimumDays, 0);
  assert.equal(urgent.meeting.notice.secondCallMinutes, 45);
  assert.equal(urgent.meeting.notice.timing.warning, false);
  assert.equal(
    (await admin(posts, "POST", meeting({ type: "ordinary", minimumDays: 2 }))).status,
    400,
  );
  assert.equal(
    (await admin(posts, "POST", meeting({ type: "urgent", secondCallMinutes: 15 }))).status,
    400,
  );
  assert.equal((await admin(posts, "POST", meeting({ type: ["ordinary"] }))).status, 400);
  assert.equal((await admin(posts, "POST", { ...meeting(), type: "event" })).status, 400);
  assert.equal((await owner(posts, "POST", meeting())).status, 403);
  assert.equal((await scoped(posts, "POST", meeting())).status, 403);

  const scheduled = await create({
    ...meeting({ type: "ordinary", minimumDays: 8 }),
    publishAt: time(24),
    startsAt: time(24 * 10),
    endsAt: time(24 * 10 + 3),
  });
  assert.equal(scheduled.distributed, false);
  assert.equal(scheduled.meeting.notice.timing.warning, false);
  assert.equal((await admin(pdf(scheduled.id))).status, 404);
  const late = time(24 * 4);
  materialize(Date.parse(late));
  const published = (await admin(`${posts}/${scheduled.id}`)).data;
  assert.equal(published.meeting.notice.timing.warning, true);
  assert.equal(published.meeting.notice.timing.effectiveAt, late);
  assert.equal((await admin(distribution(scheduled.id))).data.publishedAt, late);
});

test("el PDF autorizado conserva datos y adjuntos referenciados al publicar", async () => {
  const draft = await create({ ...meeting(), status: "draft" });
  assert.equal((await admin(pdf(draft.id))).status, 404);
  assert.equal((await admin(distribution(draft.id))).status, 404);
  const fileId = await attachment(draft.id, "presupuesto.pdf");
  await attachment(draft.id, "borrador-acta.pdf", "minutes");
  const published = await update(draft, { status: "published" });
  assert.equal(published.status, 200);
  assert.equal((await client()(pdf(draft.id))).status, 401);
  assert.equal((await outsider(pdf(draft.id))).status, 404);
  assert.equal((await scoped(pdf(draft.id))).status, 404);
  const downloaded = await owner(pdf(draft.id), "GET", undefined, true);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("content-type"), "application/pdf");
  assert.match(downloaded.headers.get("content-disposition"), /attachment;.*convocatoria-junta/);
  assert.match(downloaded.headers.get("cache-control"), /no-store/);
  assert.equal(downloaded.data.subarray(0, 5).toString(), "%PDF-");
  const text = pdfText(downloaded.data);
  const { name } = db.prepare("SELECT name FROM communities WHERE id=?").get(communityId);
  for (const field of [
    name,
    draft.title,
    "Salón municipal",
    "https://example.test/junta",
    "Primera convocatoria",
    "Segunda convocatoria",
    "quórum",
    "Aprobación del presupuesto",
    "presupuesto.pdf",
    fileId,
    "Antelación",
    "Europe/Madrid",
  ])
    assert.ok(text.includes(field), field);
  assert.ok(!text.includes("borrador-acta.pdf"));

  assert.equal((await admin(`${posts}/${draft.id}/files/${fileId}`, "DELETE")).status, 200);
  await attachment(draft.id, "anexo-posterior.pdf");
  const later = await owner(pdf(draft.id), "GET", undefined, true);
  assert.deepEqual(later.data, downloaded.data);
});

test("constancia separa aviso, confirmación, estados externos y perfiles sin cuenta", async () => {
  assert.equal(
    (
      await owner("/communications/preferences", "PUT", {
        phone: "+34600111222",
        smsEnabled: true,
        whatsappEnabled: true,
      })
    ).status,
    200,
  );
  const post = await create({ ...meeting(), channels: ["sms", "whatsapp"] });
  assert.equal((await owner(distribution(post.id))).status, 404);
  assert.equal((await scoped(distribution(post.id))).status, 404);
  let evidence = (await admin(distribution(post.id))).data;
  const my = () => evidence.accounts.find((r) => r.userId === ownerId);
  const outside = () => evidence.withoutAccount.find((p) => p.profileId === unlinkedId);
  assert.equal(my().availableAt, evidence.publishedAt);
  assert.equal(my().readAt, "");
  assert.equal(my().receiptAt, "");
  assert.deepEqual(
    my().channels.map((d) => d.state),
    ["pending", "pending"],
  );
  assert.equal(outside().state, "outside_app_pending");
  assert.equal(outside().profileType, "owner");

  assert.equal((await owner(`${posts}/${post.id}/read`, "POST", {})).status, 200);
  const firstRead = (await admin(distribution(post.id))).data.accounts.find(
    (r) => r.userId === ownerId,
  ).readAt;
  assert.ok(firstRead);
  assert.equal((await owner(`${posts}/${post.id}/receipt`, "POST", {})).status, 200);
  await processCommunications(async (channel) => {
    if (channel === "whatsapp") throw new Error("respuesta no confirmada");
    return "aceptada-prueba";
  });

  // El flujo de actas puede reabrir el aviso de lectura para el documento
  // nuevo; no altera la primera constancia de la convocatoria.
  db.prepare("UPDATE communication_recipients SET readAt='' WHERE postId=? AND userId=?").run(
    post.id,
    ownerId,
  );
  assert.equal((await owner(`${posts}/${post.id}/read`, "POST", {})).status, 200);
  db.prepare("UPDATE owners SET userId=? WHERE id=?").run(ownerId, unlinkedId);
  try {
    evidence = (await admin(distribution(post.id))).data;
    assert.equal(my().readAt, firstRead);
    assert.ok(my().receiptAt);
    assert.deepEqual(
      my().channels.map((d) => d.state),
      ["accepted", "uncertain"],
    );
    assert.ok(my().channels.every((d) => d.updatedAt));
    assert.equal(outside().state, "outside_app_pending");
    assert.doesNotMatch(JSON.stringify(evidence), /\+34600111222|password|aceptada-prueba/);
  } finally {
    db.prepare("UPDATE owners SET userId='' WHERE id=?").run(unlinkedId);
  }
});

test("candado 409 auditado preserva invitación y permite sólo gestión y cancelación", async () => {
  const post = await create({
    ...meeting(),
    poll: {
      type: "survey",
      question: "¿Se aprueba el borrador?",
      options: ["Sí", "No"],
      electorate: "recipients",
      closesAt: time(20),
    },
  });
  for (const change of [
    { title: "" },
    { body: "Texto nuevo" },
    { startsAt: time(45) },
    { publishAt: time(-2) },
    { audience: { mode: "selected" } },
    { meeting: { ...post.meeting, agenda: "Cambiar el orden" } },
    { meeting: { ...post.meeting, notice: null } },
    { poll: { ...post.poll, question: "Otra pregunta" } },
    { status: "draft" },
  ]) {
    assert.equal((await update(post, change)).status, 409, JSON.stringify(change));
  }
  const current = (await admin(`${posts}/${post.id}`)).data;
  assert.equal(current.version, post.version);
  assert.equal(
    current.history.filter((entry) => entry.action === "meeting-notice-edit-blocked").length,
    9,
  );
  assert.equal((await admin(`${posts}/${post.id}`, "DELETE")).status, 409);

  await owner(`${posts}/${post.id}/receipt`, "POST", {});
  const managed = await update(current, {
    meeting: { ...post.meeting, tasks: [{ title: "Preparar acta" }] },
    poll: { ...post.poll, closed: true },
  });
  assert.equal(managed.status, 200);
  const cancelled = await update(managed.data, { status: "cancelled" });
  assert.equal(cancelled.status, 200);
  assert.ok(cancelled.data.recipients.find((row) => row.userId === ownerId).receiptAt);
  assert.equal((await admin(distribution(post.id))).data.status, "cancelled");
  assert.equal((await owner(pdf(post.id), "GET", undefined, true)).status, 200);
  assert.equal((await update(cancelled.data, { status: "published" })).status, 409);

  const legacy = await create(meeting(null));
  assert.equal((await update(legacy, { audience: { mode: "all" } })).status, 400);
  assert.equal(
    (await update(legacy, { meeting: { ...legacy.meeting, notice: { type: "urgent" } } })).status,
    409,
  );
  assert.equal(
    (await update(legacy, { body: "Una reunión genérica sigue siendo editable." })).status,
    200,
  );
});

test("editor muestra el aviso y plantillas editables; el callout diferencia permisos", () => {
  const dom = new JSDOM(`<form>
    <select name="type"><option value="meeting">Reunión</option></select>
    <select name="communityId"><option value="${communityId}">Comunidad</option></select>
    <input name="publishAt" value="${time()}"><input name="startsAt" value="${time(24)}">
    <input name="endsAt" value="${time(25)}">
    <textarea name="meetingAgenda"></textarea>
    ${meetingNoticeEditorFields({ community: { regimen: "lph" } })}
    </form>`);
  try {
    const form = dom.window.document.querySelector("form");
    bindMeetingNoticeEditor(form, () => ({ regimen: "lph" }));
    const warning = form.querySelector("[data-notice-timing-warning]");
    assert.equal(warning.hidden, true);
    form.elements.formalNotice.click();
    assert.match(warning.textContent, /informativo/);
    form.elements.noticeType.value = "urgent";
    form.elements.noticeType.dispatchEvent(new dom.window.Event("change"));
    assert.equal(form.elements.noticeMinimumDays.value, "0");
    assert.equal(warning.hidden, true);
    form.querySelector("[data-apply-notice-template]").click();
    assert.match(form.elements.meetingAgenda.value, /motivo de urgencia/);
    form.elements.meetingAgenda.value += "\n4. Anexo";
    assert.match(form.elements.meetingAgenda.value, /Anexo/);
    const post = { ...meeting(), id: "formal", distributed: true };
    post.meeting.notice.secondCallMinutes = 30;
    const escape = (text) => {
      const span = dom.window.document.createElement("span");
      span.textContent = text;
      return span.innerHTML;
    };
    assert.match(meetingNoticeCallout(post, true, escape), /Constancia de distribución/);
    assert.match(meetingNoticeCallout(post, false, escape), /Descargar PDF/);
    assert.doesNotMatch(meetingNoticeCallout(post, false, escape), /Constancia de distribución/);
  } finally {
    dom.window.close();
  }
});

test("editor aplica el plazo configurado y conserva el de convocatorias ya guardadas", () => {
  const communities = {
    lph: { regimen: "lph", convocatorias: { ordinary: 12, urgent: 3 } },
    association: { regimen: "asociacion", convocatorias: { ordinary: 4 } },
  };
  const savedNotice = { type: "ordinary", minimumDays: 8, secondCallMinutes: 45 };
  for (const { notice, issued } of [
    {},
    { notice: savedNotice },
    { notice: savedNotice, issued: true },
  ]) {
    const dom = new JSDOM(`<form>
      <select name="type"><option value="meeting">Reunión</option></select>
      <select name="communityId"><option value="lph">Comunidad</option><option value="association">Asociación</option></select>
      <input name="publishAt" value="2027-03-28T07:00:00Z">
      <input name="startsAt" value="2027-03-28T10:00:00+02:00">
      <input name="endsAt" value="2027-03-28T08:30:00Z">
      ${meetingNoticeEditorFields({ notice, community: communities.lph, issued })}
      </form>`);
    try {
      const form = dom.window.document.querySelector("form");
      const fields = form.elements;
      const change = (name, value, event = "change") => {
        fields[name].value = value;
        fields[name].dispatchEvent(new dom.window.Event(event, { bubbles: true }));
      };
      bindMeetingNoticeEditor(form, () => communities[fields.communityId.value], {
        notice,
        issued,
      });
      assert.equal(fields.noticeMinimumDays.valueAsNumber, notice ? 8 : 12);
      assert.equal(fields.noticeMinimumDays.min, "6");
      if (!notice) fields.formalNotice.click();
      const warning = dom.window.document.querySelector("#comm-notice-second-call-error");
      assert.equal(warning.hidden, issued === true);
      if (!issued)
        assert.match(fields.noticeSecondCallMinutes.validationMessage, /anterior.*fin programada/);
      change("endsAt", "2027-03-28T09:00:00Z", "input");
      assert.equal(fields.noticeSecondCallMinutes.validationMessage, "");
      assert.equal(warning.hidden, true);

      change("communityId", "association");
      assert.equal(fields.noticeMinimumDays.valueAsNumber, notice ? 8 : 4);
      if (!issued) {
        assert.equal(fields.noticeMinimumDays.min, "0");
        change("communityId", "lph");
        change("noticeType", "urgent");
        assert.equal(fields.noticeMinimumDays.valueAsNumber, 3);
        change("noticeType", "ordinary");
        assert.equal(fields.noticeMinimumDays.valueAsNumber, notice ? 8 : 12);
        change("noticeMinimumDays", "7", "input");
        change("communityId", "association");
        assert.equal(fields.noticeMinimumDays.valueAsNumber, 7);
      }
    } finally {
      dom.window.close();
    }
  }
});

test("la junta exige convocatoria formal y la reunión informativa no la lleva", async () => {
  const junta = meeting(null);
  junta.meeting.kind = "junta";
  const missing = await admin(posts, "POST", junta);
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /junta requiere convocatoria formal/i);

  const formal = meeting();
  formal.meeting.kind = "junta";
  assert.equal((await create(formal)).meeting.kind, "junta");

  const informative = meeting(null);
  informative.meeting.kind = "informativa";
  assert.equal((await create(informative)).meeting.kind, "informativa");

  const wrong = meeting();
  wrong.meeting.kind = "informativa";
  const rejected = await admin(posts, "POST", wrong);
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /informativa no lleva convocatoria formal/i);
});
