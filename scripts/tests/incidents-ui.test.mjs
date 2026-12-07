import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const source = readFileSync("public/js/features/incidents.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");

const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

test("incidencias UI: organiza el seguimiento y usa los botones comunes de la app", async () => {
  const dom = new JSDOM('<main id="incidents-page"></main>', {
      url: "http://localhost/#incidencias",
      runScripts: "outside-only",
    }),
    w = dom.window,
    incident = {
      id: "i1",
      communityId: "c1",
      propertyId: null,
      reporterId: "u1",
      assignedTo: null,
      category: "ruido",
      priority: "high",
      state: "in_progress",
      title: "Ruido en zona común",
      description: "Ruido persistente por la noche.",
      createdAt: "2026-03-01T10:00:00.000Z",
      dueAt: null,
      rejectionReason: null,
      comments: [],
      attachments: [],
      events: [],
    };

  Object.assign(w, {
    state: {
      communities: [{ id: "c1", name: "Comunidad Uno" }],
      properties: [],
      users: [],
      currentUserId: "u1",
    },
    hasPermission: () => true,
    escapeHtml: (value) =>
      String(value ?? "").replace(/[&<>"']/g, (character) => {
        const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
        return entities[character];
      }),
    api: {
      incidents: async (path) => {
        if (path === "/") return [incident];
        if (path === "/notifications") return [];
        if (path === "/assignees/c1") return [];
        throw new Error(`Unexpected incidents API path: ${path}`);
      },
    },
  });

  try {
    vm.runInContext(
      source + "\nwindow.incidentsTest = { renderIncidentsPage };",
      dom.getInternalVMContext(),
    );
    await w.incidentsTest.renderIncidentsPage();
    await flush();

    const root = w.document.querySelector("#incidents-page");
    assert.ok(root.querySelector(".incident-page-heading"));
    assert.ok(root.querySelector(".incident-overview"));
    assert.ok(root.querySelector(".incident-card--in_progress"));
    assert.ok(root.querySelector(".incident-management-form"));
    assert.ok(root.querySelector(".incident-comment-form"));

    const buttons = [...root.querySelectorAll("button")];
    assert.ok(buttons.length > 0);
    assert.ok(
      buttons.every((button) => button.matches(".primary-button, .secondary-button")),
      "Todos los botones usan los componentes comunes",
    );
    assert.equal(root.querySelectorAll(".btn-primary, .btn-secondary").length, 0);
  } finally {
    dom.window.close();
  }
});
