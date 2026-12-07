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

function fixture(permissions = null) {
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
    hasPermission: (permission) => !permissions || permissions.has(permission),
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
        if (path.startsWith("/metrics?")) {
          const filters = Object.fromEntries(new w.URLSearchParams(path.split("?")[1]));
          return {
            filters,
            totals: { incidents: 1, open: 1, overdue: 0 },
            byCategory: [],
            byState: [],
            recurrence: [],
            openByAssignee: [],
            timingsHours: {
              firstResponse: { average: null, count: 0 },
              assignment: { average: null, count: 0 },
              resolution: { average: null, count: 0 },
            },
          };
        }
        throw new Error(`Unexpected incidents API path: ${path}`);
      },
    },
  });
  return { dom, w, root: w.document.querySelector("#incidents-page") };
}

test("incidencias UI: organiza el seguimiento y usa los botones comunes de la app", async () => {
  const f = fixture();
  try {
    vm.runInContext(
      source + "\nwindow.incidentsTest = { renderIncidentsPage };",
      f.dom.getInternalVMContext(),
    );
    await f.w.incidentsTest.renderIncidentsPage();
    await flush();

    const root = f.root;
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
    f.dom.window.close();
  }
});

test("incidencias UI: esconde las métricas y exportaciones sin sus permisos", async () => {
  const noReportRead = fixture(new Set(["community:read", "community:manage"]));
  try {
    vm.runInContext(
      source + "\nwindow.incidentsTest = { renderIncidentsPage };",
      noReportRead.dom.getInternalVMContext(),
    );
    await noReportRead.w.incidentsTest.renderIncidentsPage();
    assert.equal(noReportRead.root.querySelector('[data-action="metrics"]'), null);
  } finally {
    noReportRead.dom.window.close();
  }

  const noReportExport = fixture(
    new Set(["community:read", "community:manage", "reports:read", "export:read"]),
  );
  try {
    vm.runInContext(
      source + "\nwindow.incidentsTest = { renderIncidentsPage };",
      noReportExport.dom.getInternalVMContext(),
    );
    await noReportExport.w.incidentsTest.renderIncidentsPage();
    const form = noReportExport.root.querySelector('[data-action="metrics"]');
    assert.ok(form, "Las métricas siguen visibles para quien tiene lectura de informes");
    form.dispatchEvent(new noReportExport.w.Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    assert.equal(noReportExport.root.querySelector(".incident-metrics-footer"), null);
  } finally {
    noReportExport.dom.window.close();
  }
});
