import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

// En la aplicación Express sirve este módulo en /vendor; aquí se usa el paquete local.
const loader = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "/vendor/dompurify.mjs" ? "dompurify" : specifier, context);
  },
});
const { mountAgreementCatalogue, mountMeetingAgreements } =
  await import("../../public/js/features/meeting-agreements.js").finally(() => loader.deregister());

function fixture(t) {
  const { window } = new JSDOM("<section></section>", { url: "http://localhost" });
  t.after(() => window.close());
  const host = window.document.querySelector("section");
  return {
    host,
    submit: (form) =>
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })),
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const file = { id: "final-1", name: "<Acta>.pdf", createdAt: "2025-01-03T08:00:00Z" };
const agreement = {
  id: "a1",
  communityId: "c1",
  date: "2025-01-02",
  text: "<img src=x onerror=alert(1)>",
  status: "pending",
  type: "maintenance",
  version: 1,
};

test("catálogo: filtros, enlaces autorizados y texto escapado", async (t) => {
  const { host, submit } = fixture(t);
  const paths = [];
  const links = [];
  await mountAgreementCatalogue(host, {
    request: async (path) => {
      paths.push(path);
      return {
        communities: [{ id: "c1", name: "Vecinos" }],
        agreements: [
          agreement,
          { ...agreement, id: "a2", meeting: { id: "p1", title: "<Reunión>" }, minute: file },
        ],
      };
    },
    isCurrent: () => true,
    openMeeting: async (key) => links.push(key),
  });
  assert.equal(host.querySelectorAll("img").length, 0);
  assert.equal(host.querySelectorAll("[data-agreement-post]").length, 1);
  assert.equal(host.querySelectorAll("a[download]").length, 1);
  assert.equal(host.querySelector("a[download]").textContent, "<Acta>.pdf");
  assert.equal(host.querySelector("[data-agreement-edit]"), null);
  host.querySelector("[data-agreement-post]").click();
  assert.deepEqual(links, ["p1"]);
  const form = host.querySelector("form");
  for (const [field, value] of Object.entries({
    status: "archived",
    from: "2025-01-01",
    q: "portal",
    communityId: "c1",
  }))
    form.elements.namedItem(field).value = value;
  submit(form);
  await settle();
  const query = new URL(paths[1], "http://localhost").searchParams;
  assert.equal(query.get("status"), "archived");
  assert.equal(query.get("from"), "2025-01-01");
  assert.equal(query.get("communityId"), "c1");
  assert.equal(query.get("q"), "portal");
});

test("detalle: alta con posiciones y acta seleccionada; actualización de seguimiento", async (t) => {
  const { host, submit } = fixture(t);
  const calls = [];
  let saved = null;
  await mountMeetingAgreements(host, {
    postId: "p1",
    isCurrent: () => true,
    request: async (path, method, data) => {
      calls.push({ path, method, data });
      if (method === "POST") saved = { ...agreement, canManage: true };
      if (method === "PATCH") saved.status = data.status;
      return {
        agreements: saved ? [saved] : [],
        canManage: true,
        publishedMinutes: [{ ...file, id: "older" }, file],
        registration: {
          options: ["No", "Sí"],
          positions: ["against", "for"],
          date: "2025-01-02",
          minuteIds: [file.id],
        },
      };
    },
  });
  const form = host.querySelector("[data-agreement-create]");
  assert.equal(form.querySelector('option[value="older"]'), null);
  assert.equal(form.elements.namedItem("position1").value, "for");
  form.elements.namedItem("text").value = "Reparar el portal";
  form.elements.namedItem("minuteId").value = file.id;
  submit(form);
  await settle();
  assert.deepEqual(calls[1], {
    path: "/posts/p1/agreements",
    method: "POST",
    data: {
      text: "Reparar el portal",
      type: "general",
      minuteId: file.id,
      date: "2025-01-02",
      targetDate: "",
      responsible: "",
      positions: ["against", "for"],
    },
  });
  const edit = host.querySelector("[data-agreement-edit]");
  edit.elements.namedItem("status").value = "in_progress";
  submit(edit);
  await settle();
  assert.equal(calls[3].path, "/agreements/a1");
  assert.equal(calls[3].method, "PATCH");
  assert.equal(calls[3].data.version, 1);
  assert.equal(host.querySelector(".comm-tag").textContent, "En curso");
});

test("no renderiza la respuesta de otra sesión", async (t) => {
  const { host } = fixture(t);
  let active = true;
  const pending = mountAgreementCatalogue(host, {
    request: async () => {
      active = false;
      return { agreements: [agreement], communities: [] };
    },
    isCurrent: () => active,
  });
  await pending;
  assert.equal(host.querySelector("article"), null);
});
