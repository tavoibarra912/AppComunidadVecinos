import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const html = readFileSync("public/index.html", "utf8");
const adminSource = readFileSync("public/js/features/administracion.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\r?\n/gm, "")
  .replace(/^export \{[^}]*\};?\r?\n?/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");

function fixture(t) {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  // administracion.js arma controles al cargarse: necesita estos globals del navegador.
  Object.assign(w, {
    state: { settings: {}, communities: [], users: [], roles: [], currentUserId: "u1" },
    refreshState: async () => {},
    hasPermission: () => true,
    requirePermission: () => true,
    DEFAULT_TENANT_AUTHORIZATIONS: {},
    sanitizeHtml: (value) => String(value ?? ""),
    toast: () => {},
    showValidationErrors: () => {},
    armarGuardia: () => {},
    limpiarGuardia: () => {},
    hayCambiosSinGuardar: () => false,
    intentarCerrar: () => true,
    makeSelectSearchable: () => {},
    createDataTable: () => ({ render() {} }),
    aplicarFilasPorPagina: () => {},
    createExportDropdown: () => null,
    textosDe: () => ({}),
    renderAudit: () => {},
    renderProvidersPanel: () => {},
    applyBrand: () => {},
    applyPublicSettings: () => {},
    effectiveBrand: () => ({}),
    readInjectedBrand: () => ({}),
    PERMISOS_CATALOGO: {},
  });
  w.api = {
    privacyAcceptances: async () => ({
      current: { version: 1, publishedAt: "2026-12-01T09:00:00Z" },
      accepted: 2,
      total: 3,
      pending: 1,
      accounts: [
        {
          id: "u1",
          usuario: "super_admin",
          email: "admin@penarrubia.es",
          acceptedAt: "2026-11-20T10:00:00Z",
        },
        { id: "u2", usuario: "urucpci1", email: "urucpci1@example.com", acceptedAt: "" },
        { id: "u3", usuario: "", email: "sin.usuario@example.com", acceptedAt: null },
      ],
    }),
  };
  vm.runInContext(
    `${adminSource}\nwindow.adminTest={renderPrivacyPanel};`,
    dom.getInternalVMContext(),
  );
  return { w };
}

test("aceptaciones: la tabla muestra cuenta, badge y fecha de cada registro", async (t) => {
  const { w } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  const rows = [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows.length, 3, "una fila por cuenta");
  assert.equal(w.document.querySelector("#privacy-acceptance-table").hidden, false);
  assert.equal(w.document.querySelector("#privacy-acceptance-wrap").hidden, false);
  assert.match(
    w.document.querySelector("#privacy-notice-admin-summary").textContent,
    /2 de 3 cuentas han aceptado/,
  );

  const [accepted, pending, onlyEmail] = rows;

  // Aceptada: usuario + correo en la primera celda, badge verde y fecha.
  const accountCell = accepted.cells[0];
  assert.equal(accountCell.querySelector("strong").textContent, "super_admin");
  assert.equal(
    accountCell.querySelector(".privacy-acceptance-account span").textContent,
    "admin@penarrubia.es",
  );
  const acceptedBadge = accepted.cells[1].querySelector(".status-badge");
  assert.match(acceptedBadge.className, /doc-approved/);
  assert.equal(acceptedBadge.textContent, "Aceptada");
  assert.equal(accepted.cells[2].textContent, "20/11/2026");

  // Pendiente: badge de pendiente y sin fecha.
  const pendingBadge = pending.cells[1].querySelector(".status-badge");
  assert.match(pendingBadge.className, /doc-pending-admin/);
  assert.equal(pendingBadge.textContent, "Pendiente");
  assert.equal(pending.cells[2].textContent, "—");

  // Sin usuario: el correo no se repite como segunda línea.
  assert.equal(onlyEmail.cells[0].querySelector("strong").textContent, "sin.usuario@example.com");
  assert.equal(onlyEmail.cells[0].querySelectorAll(".privacy-acceptance-account span").length, 0);
  assert.equal(onlyEmail.cells[1].querySelector(".status-badge").textContent, "Pendiente");
});

test("aceptaciones: sin versión publicada no queda la tabla a la vista", async (t) => {
  const { w } = fixture(t);
  w.api.privacyAcceptances = async () => ({
    current: null,
    accepted: 0,
    total: 0,
    pending: 0,
    accounts: [],
  });
  await w.adminTest.renderPrivacyPanel();
  assert.equal(
    w.document.querySelector("#privacy-notice-admin-summary").textContent,
    "No hay ninguna versión del aviso publicada.",
  );
  assert.equal(w.document.querySelector("#privacy-acceptance-table").hidden, true);
  assert.equal(w.document.querySelector("#privacy-acceptance-wrap").hidden, true);
});
