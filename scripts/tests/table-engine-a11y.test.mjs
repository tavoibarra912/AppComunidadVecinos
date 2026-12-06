import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

// El paginador compartido se carga en el window para que use su DOM.
const paginationSource = readFileSync("public/js/pagination.js", "utf8").replace(
  /\bexport (?=(async )?function)/g,
  "",
);

const source = readFileSync("public/js/table.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\r?\n/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");

function fixture(t, rows) {
  const dom = new JSDOM('<input id="search"><div id="table"></div>', {
    url: "http://localhost/",
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.state = { settings: {} };
  w.sanitizeHtml = (value) => value;
  w.eval(paginationSource + "\n" + source + "\nwindow.createDataTable=createDataTable;");
  const table = w.createDataTable({
    mount: w.document.querySelector("#table"),
    searchInput: w.document.querySelector("#search"),
    getRows: () => rows,
    columns: [
      { key: "name", label: "Nombre", defaultVisible: true, value: (row) => row.name },
      { key: "score", label: "Puntos", defaultVisible: true, value: (row) => row.score },
      { key: "actions", label: "Acciones", hideable: false, value: () => "" },
    ],
  });
  return { w, table };
}

test("tablas: el paginador se limita a una ventana con elipsis y marca la página actual", (t) => {
  const rows = Array.from({ length: 60 }, (_, index) => ({
    id: String(index),
    name: `Persona ${index}`,
    score: index,
  }));
  const { w } = fixture(t, rows);
  const pages = [...w.document.querySelectorAll(".pager-page")];
  assert.ok(pages.length <= 7, "no se pinta un botón por cada página");
  assert.equal(pages[0].textContent, "1");
  assert.equal(pages.at(-1).textContent, "12");
  assert.ok(w.document.querySelector(".pager-ellipsis"), "las páginas lejanas se resumen");
  assert.equal(w.document.querySelector(".pager-page.active").getAttribute("aria-current"), "page");
  w.document.querySelectorAll(".pager-page")[1].click();
  assert.equal(w.document.querySelector(".pager-page.active").getAttribute("aria-current"), "page");
  assert.equal(
    w.document.activeElement,
    w.document.querySelector(".pager-page.active"),
    "el foco se queda en la página nueva",
  );
  const next = w.document.querySelector('[aria-label="Página siguiente"]');
  assert.ok(next, "el botón de página siguiente llega al DOM");
  next.click();
  assert.equal(w.document.querySelector(".pager-page.active").textContent, "3");
});

test("tablas: aria-sort sigue al orden y el menú de columnas se cierra con Escape", (t) => {
  const { w } = fixture(t, [{ id: "1", name: "Ana", score: 2 }]);
  const head = () => w.document.querySelector('th[data-col="name"]');
  assert.equal(head().getAttribute("aria-sort"), "none");
  head().querySelector("button").click();
  assert.equal(head().getAttribute("aria-sort"), "ascending");
  assert.equal(
    w.document.activeElement,
    head().querySelector("button"),
    "ordenar no pierde el foco",
  );
  head().querySelector("button").click();
  assert.equal(head().getAttribute("aria-sort"), "descending");

  const columnsButton = w.document.querySelector(".table-columns-btn");
  const menu = w.document.querySelector(".table-columns-menu");
  assert.equal(columnsButton.getAttribute("aria-expanded"), "false");
  columnsButton.click();
  assert.equal(columnsButton.getAttribute("aria-expanded"), "true");
  assert.equal(menu.hidden, false);
  w.document
    .querySelector(".table-columns-wrap")
    .dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(menu.hidden, true);
  assert.equal(columnsButton.getAttribute("aria-expanded"), "false");
});

test("tablas: las columnas se reordenan con botones, sin depender del arrastre", (t) => {
  const { w } = fixture(t, [{ id: "1", name: "Ana", score: 2 }]);
  w.document.querySelector(".table-columns-btn").click();
  const scoreItem = [...w.document.querySelectorAll(".table-column-item")].find((item) =>
    item.textContent.includes("Puntos"),
  );
  scoreItem.querySelectorAll(".table-column-move")[0].click();
  assert.equal(w.document.querySelector("th").dataset.col, "score");
});

test("tablas: el selector compacto comparte orden, cabecera y exportación", (t) => {
  const { w, table } = fixture(t, [
    { id: "1", name: "Ana", score: 2 },
    { id: "2", name: "Beatriz", score: 3 },
  ]);
  const sort = w.document.querySelector(".table-compact-sort select");
  const head = () => w.document.querySelector('th[data-col="name"]');
  sort.focus();
  sort.value = "desc:name";
  sort.dispatchEvent(new w.Event("change"));
  assert.equal(w.document.activeElement, sort);
  assert.equal(head().getAttribute("aria-sort"), "descending");
  assert.equal(w.document.querySelector("tbody tr td").textContent, "Beatriz");
  assert.deepEqual([...table.getExportState().itemIds], ["2", "1"]);
  assert.equal(table.getExportState().sort.dir, "desc");
  head().querySelector("button").click();
  assert.equal(sort.value, "");
  assert.equal(table.getExportState().sort, null);
});

test("tablas: sin filas se oculta la tabla y queda el estado vacío", (t) => {
  const { w } = fixture(t, []);
  assert.equal(w.document.querySelector(".table-wrap").classList.contains("is-empty"), true);
  assert.equal(w.document.querySelector(".empty-state").hidden, false);
  assert.equal(
    w.document.querySelector(".empty-state h2").textContent,
    "No hay registros que mostrar",
  );
});

test("tablas: una búsqueda sin resultados no finge que la tabla está vacía", (t) => {
  const { w } = fixture(t, [{ id: "1", name: "Ana", score: 2 }]);
  const search = w.document.querySelector("#search");
  search.value = "no-existe";
  search.dispatchEvent(new w.Event("input"));
  assert.equal(w.document.querySelector(".empty-state h2").textContent, "No hay coincidencias");
  assert.match(w.document.querySelector(".empty-state p").textContent, /otra búsqueda/);
  search.value = "";
  search.dispatchEvent(new w.Event("input"));
  assert.equal(w.document.querySelector(".empty-state").hidden, true);
});
