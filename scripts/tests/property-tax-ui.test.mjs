import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const source = readFileSync("public/js/property-tax.js", "utf8")
  .replace(/^import[^\n]*\n/gm, "")
  .replace(/\bexport (?=(const|function))/g, "");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const year = String(new Date().getFullYear());

function fixture(t, { canWrite = true, canDelete = true, folders = [], documents = [] } = {}) {
  const dom = new JSDOM(
    '<select id="year"></select><div id="cards"></div><span id="count"></span>',
    { url: "http://localhost/", runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const w = dom.window;
  const calls = [];
  const property = {
    id: "p1",
    documentFolders: folders,
    taxDocuments: documents,
  };
  w.toast = () => {};
  w.validateDocumentFiles = () => [];
  w.confirm = () => true;
  w.api = {
    createDocumentFolder: async (payload) => {
      calls.push({ folder: payload });
      const row = { id: `folder-${payload.name}`, ...payload };
      folders.push(row);
      return row;
    },
    uploadDocuments: async (files, entityType, entityId, options = {}) => {
      calls.push({
        upload: { entityType, entityId, ...options, names: [...files].map((file) => file.name) },
      });
      return [...files].map((file, index) => {
        const row = {
          id: `doc-${index}`,
          fileName: file.name,
          folderId: options.folderId,
          fileSize: file.size,
          uploadedAt: `${year}-01-01T00:00:00.000Z`,
          category: "tax",
          url: `/api/documents/doc-${index}/download`,
        };
        documents.push(row);
        return row;
      });
    },
    deleteDocument: async (id) => {
      calls.push({ delete: id });
      const index = documents.findIndex((doc) => doc.id === id);
      if (index >= 0) documents.splice(index, 1);
    },
  };
  w.eval(`${source}\nwindow.propertyTaxUI={createPropertyTaxSection,PROPERTY_TAX_TYPES};`);
  const section = w.propertyTaxUI.createPropertyTaxSection({
    container: w.document.querySelector("#cards"),
    yearSelect: w.document.querySelector("#year"),
    countEl: "#count",
    getProperty: () => property,
    canWrite: typeof canWrite === "function" ? canWrite : () => canWrite,
    canDelete: typeof canDelete === "function" ? canDelete : () => canDelete,
    getSettings: () => ({}),
    refresh: async () => {},
  });
  return { w, section, calls, folders, documents, property };
}

test("impuestos: cuatro tarjetas, ejercicio y subida a la carpeta del año", async (t) => {
  const f = fixture(t);
  f.section.setEntity("p1");
  const cards = f.w.document.querySelectorAll("[data-tax-card]");
  assert.equal(cards.length, 4);
  assert.deepEqual(
    [...cards].map((card) => card.dataset.taxCard),
    ["ibi", "plusvalia", "basura", "otros"],
  );
  assert.equal(
    f.w.document.querySelectorAll("#year option").length,
    new Date().getFullYear() - 2000 + 1,
  );
  assert.equal(f.w.document.querySelector("#year").value, year);
  assert.equal(f.w.document.querySelector("#count").textContent, "0");
  assert.match(cards[0].textContent, /Todavía no cargaste este recibo/);

  const input = cards[0].querySelector('[data-tax-upload="ibi"]');
  const file = new f.w.File(["%PDF-1.4"], "IBI_2026.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new f.w.Event("change", { bubbles: true }));
  for (let i = 0; i < 8; i += 1) await flush();

  const yearFolder = f.calls.find((call) => call.folder?.name === year)?.folder;
  const typeFolder = f.calls.find((call) => call.folder?.name === "IBI")?.folder;
  assert.equal(yearFolder.parentId, "");
  assert.equal(yearFolder.category, "tax");
  assert.equal(typeFolder.parentId, `folder-${year}`);
  const upload = f.calls.find((call) => call.upload);
  assert.ok(upload, "la subida debe llegar a la API");
  assert.equal(upload.upload.folderId, `folder-IBI`);
  assert.equal(upload.upload.category, "tax");
  assert.deepEqual(upload.upload.names, ["IBI_2026.pdf"]);
  const ibiCard = () => f.w.document.querySelector('[data-tax-card="ibi"]');
  assert.match(ibiCard().textContent, /IBI_2026\.pdf/);
  assert.equal(f.w.document.querySelector("#count").textContent, "1");

  f.w.document.querySelector("#year").value = String(Number(year) - 1);
  f.w.document.querySelector("#year").dispatchEvent(new f.w.Event("change"));
  assert.doesNotMatch(ibiCard().textContent, /IBI_2026\.pdf/);
  assert.match(ibiCard().textContent, /Todavía no cargaste este recibo del ejercicio 2025/);
});

test("impuestos: cada permiso habilita solo su tarjeta", (t) => {
  const f = fixture(t, {
    canWrite: (type) => type.key === "ibi",
    canDelete: (type) => type.key === "ibi",
  });
  f.section.setEntity("p1");
  const hasUpload = (key) =>
    !!f.w.document.querySelector(`[data-tax-card="${key}"] [data-tax-upload]`);
  assert.equal(hasUpload("ibi"), true);
  for (const key of ["plusvalia", "basura", "otros"]) assert.equal(hasUpload(key), false);
});

test("impuestos: elimina el recibo con confirmación", async (t) => {
  const folders = [
    { id: "year-folder", name: year, parentId: "", category: "tax" },
    { id: "ibi-folder", name: "IBI", parentId: "year-folder", category: "tax" },
  ];
  const documents = [
    {
      id: "doc-ibi",
      fileName: "IBI.pdf",
      folderId: "ibi-folder",
      fileSize: 1200,
      uploadedAt: `${year}-01-01T00:00:00.000Z`,
      category: "tax",
      url: "/api/documents/doc-ibi/download",
    },
  ];
  const f = fixture(t, { folders, documents });
  f.section.setEntity("p1");
  const card = f.w.document.querySelector('[data-tax-card="ibi"]');
  assert.match(card.textContent, /IBI\.pdf/);
  card.querySelector("[data-tax-delete]").click();
  await flush();
  await flush();
  assert.equal(f.calls.find((call) => call.delete)?.delete, "doc-ibi");
  assert.doesNotMatch(
    f.w.document.querySelector('[data-tax-card="ibi"]').textContent,
    /IBI\.pdf/,
  );
});
