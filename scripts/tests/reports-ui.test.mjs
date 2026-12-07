import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const html = readFileSync("public/index.html", "utf8");
const source = readFileSync("public/js/features/informes.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");

const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

function fixture(rows, permissions = null) {
  const dom = new JSDOM(html, { url: "http://localhost/informes", runScripts: "outside-only" }),
    w = dom.window,
    root = w.document.querySelector("#informes-page"),
    fetched = [],
    builderRoots = [];
  assert.ok(root, "Falta #informes-page en index.html");
  Object.assign(w, {
    state: { communities: [{ id: "c1", name: "Comunidad Uno" }], currentUserId: "u1" },
    getCurrentUser: () => ({ id: "u1", nombre: "Prueba", rol: "super_admin" }),
    hasPermission: (permission) => !permissions || permissions.has(permission),
    openCustomReportsBuilder: async (target) => builderRoots.push(target),
    createExportDropdown: () => {
      const node = w.document.createElement("button");
      node.textContent = "Exportar";
      return node;
    },
    createDataTable: () => ({
      refresh() {},
      setExportControl() {},
      getExportState: () => ({}),
    }),
    fetch: async (url) => {
      fetched.push(url);
      return { ok: true, json: async () => ({ rows }) };
    },
  });
  vm.runInContext(
    source + "\nwindow.reportsTest={renderInformesPage};",
    dom.getInternalVMContext(),
  );
  return { dom, w, root, fetched, builderRoots };
}

test("informes UI: el gráfico de suministros cuenta las facturas de cada comunidad", async () => {
  const f = fixture([
    { communityName: "Comunidad Uno", billAmount: 10000 },
    { communityName: "Comunidad Uno", billAmount: 5000 },
    { communityName: "Comunidad Dos", billAmount: 2000 },
  ]);
  try {
    f.w.reportsTest.renderInformesPage();
    await flush();
    const tab = [...f.root.querySelectorAll(".reports-tab-btn")].find((b) =>
      /Suministros/.test(b.textContent),
    );
    assert.ok(tab, "Falta la pestaña de suministros");
    tab.click();
    await flush();
    const bars = [...f.root.querySelectorAll(".reports-bar-row")];
    assert.equal(bars.length, 2);
    assert.match(bars[0].title, /Comunidad Uno/);
    assert.match(bars[0].title, /2 facturas/);
    assert.match(bars[1].title, /1 factura\b/);
    assert.equal(
      bars.some((bar) => /undefined/.test(bar.title)),
      false,
    );
    assert.equal(f.root.querySelectorAll(".reports-insights-error").length, 0);
  } finally {
    f.dom.window.close();
  }
});

test("informes UI: filtra las nuevas vistas por permiso y envía el periodo al servidor", async () => {
  const f = fixture([]);
  try {
    f.w.reportsTest.renderInformesPage();
    await flush();
    const titles = [...f.root.querySelectorAll(".reports-tab-btn")].map((tab) => tab.textContent);
    assert.ok(titles.some((title) => /Comunicaciones/.test(title)));
    assert.ok(titles.some((title) => /Censo, contratos/.test(title)));
    assert.ok(titles.some((title) => /Incidencias/.test(title)));
    assert.ok(titles.some((title) => /Actividad de auditoría/.test(title)));

    const incidentTab = [...f.root.querySelectorAll(".reports-tab-btn")].find((tab) =>
      /Incidencias/.test(tab.textContent),
    );
    incidentTab.click();
    await flush();
    const period = f.root.querySelector('input[type="month"]');
    assert.ok(period, "El informe de incidencias ofrece un filtro mensual");
    period.value = "2026-11";
    period.dispatchEvent(new f.w.Event("change", { bubbles: true }));
    await flush();
    assert.ok(f.fetched.some((url) => /report_incidents/.test(url) && /period=2026-11/.test(url)));
  } finally {
    f.dom.window.close();
  }
});

test("informes UI: conecta el constructor de informes al botón de la barra", async () => {
  const f = fixture([]);
  try {
    f.w.reportsTest.renderInformesPage();
    await flush();
    const button = [...f.root.querySelectorAll("button")].find((item) =>
      /Constructor de informes/.test(item.textContent),
    );
    assert.ok(button, "El botón del constructor está disponible");
    button.click();
    await flush();
    assert.deepEqual(f.builderRoots, [f.root]);
  } finally {
    f.dom.window.close();
  }
});

test("informes UI: imprimir requiere permiso general y específico de exportación", async () => {
  const readOnly = fixture([], new Set(["reports:read"]));
  try {
    readOnly.w.reportsTest.renderInformesPage();
    await flush();
    assert.equal(readOnly.root.querySelector(".reports-print-btn"), null);
  } finally {
    readOnly.dom.window.close();
  }

  const exportable = fixture([], new Set(["reports:read", "export:read", "reports:export"]));
  try {
    exportable.w.reportsTest.renderInformesPage();
    await flush();
    assert.ok(exportable.root.querySelector(".reports-print-btn"));
  } finally {
    exportable.dom.window.close();
  }

  const communications = fixture(
    [],
    new Set(["reports:read", "export:read", "reports:export", "comm:moderar"]),
  );
  try {
    communications.w.reportsTest.renderInformesPage();
    await flush();
    const tab = [...communications.root.querySelectorAll(".reports-tab-btn")].find((item) =>
      /Comunicaciones/.test(item.textContent),
    );
    assert.ok(tab);
    tab.click();
    await flush();
    assert.equal(communications.root.querySelector(".reports-print-btn"), null);
  } finally {
    communications.dom.window.close();
  }

  const communicationsExportable = fixture(
    [],
    new Set(["comm:moderar", "export:read", "comm:export"]),
  );
  try {
    let printCalls = 0;
    communicationsExportable.w.print = () => printCalls++;
    communicationsExportable.w.reportsTest.renderInformesPage();
    await flush();
    const printButton = communicationsExportable.root.querySelector(".reports-print-btn");
    assert.ok(printButton);
    printButton.click();
    assert.equal(printCalls, 1);
    assert.equal(
      communicationsExportable.w.document.querySelector(".reports-print-sheet h1")?.textContent,
      "Comunicaciones y participación",
    );
  } finally {
    communicationsExportable.dom.window.close();
  }
});
