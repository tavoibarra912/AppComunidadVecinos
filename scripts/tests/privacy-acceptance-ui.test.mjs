import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const html = readFileSync("public/index.html", "utf8");
// Los módulos compartidos se cargan en el propio window para que usen su DOM.
const paginationSource = readFileSync("public/js/pagination.js", "utf8").replace(
  /\bexport (?=(async )?function)/g,
  "",
);
const noticeTextSource = readFileSync("public/js/notice-text.js", "utf8").replace(
  /\bexport (?=(async )?function|const)/g,
  "",
);
const acceptanceSource = readFileSync("public/js/privacy-acceptance.js", "utf8").replace(
  /\bexport (?=(async )?function|const)/g,
  "",
);
const adminSource = readFileSync("public/js/features/administracion.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\r?\n/gm, "")
  .replace(/^export \{[^}]*\};?\r?\n?/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");

function fixture(t) {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  // jsdom no implementa el modo modal de <dialog>; basta con marcar el atributo.
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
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
    createExportDropdown: (options) => {
      exportCalls.push(options);
      return null;
    },
    textosDe: () => ({}),
    renderAudit: () => {},
    renderProvidersPanel: () => {},
    applyBrand: () => {},
    applyPublicSettings: () => {},
    effectiveBrand: () => ({}),
    readInjectedBrand: () => ({}),
    PERMISOS_CATALOGO: {},
  });
  const publishPayloads = [];
  const exportCalls = [];
  w.api = {
    privacyAcceptances: async () => ({
      current: { version: 1, publishedAt: "2026-12-01T09:00:00Z" },
      accepted: 1,
      total: 3,
      active: 3,
      pending: 2,
      activeAccepted: 1,
      activePending: 2,
      inactive: 0,
      accounts: [
        {
          id: "u1",
          usuario: "super_admin",
          email: "admin@penarrubia.es",
          activo: true,
          acceptedAt: "2026-11-20T10:00:00Z",
          origin: "registro",
          history: [
            {
              id: "acc-2",
              version: 2,
              acceptedAt: "2026-11-21T10:00:00Z",
              origin: "cambio-de-version",
            },
            {
              id: "acc-1",
              version: 1,
              acceptedAt: "2026-11-20T10:00:00Z",
              origin: "registro",
            },
          ],
        },
        {
          id: "u2",
          usuario: "urucpci1",
          email: "urucpci1@example.com",
          activo: true,
          acceptedAt: "",
          origin: "",
          history: [],
        },
        {
          id: "u3",
          usuario: "",
          email: "sin.usuario@example.com",
          activo: false,
          acceptedAt: null,
          origin: "",
          history: [],
        },
      ],
    }),
    privacyNoticeVersion: async (version) => ({
      notice: {
        version,
        publishedAt: "2026-12-01T09:00:00Z",
        sections: [{ title: "Qué datos tratamos", paragraphs: ["Texto vigente."], items: [] }],
      },
    }),
    privacyNotices: async () => ({ current: 1 }),
    publishPrivacyNotice: async (payload) => {
      publishPayloads.push(payload);
      return { notice: { version: 2 } };
    },
  };
  vm.runInContext(
    `${paginationSource}\n${noticeTextSource}\n${acceptanceSource}\n${adminSource}\nwindow.adminTest={renderPrivacyPanel};`,
    dom.getInternalVMContext(),
  );
  return { w, publishPayloads, exportCalls };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

test("aceptaciones: la tabla muestra cuenta, badge y fecha de cada registro", async (t) => {
  const { w } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  const rows = [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows.length, 3, "una fila por cuenta");
  assert.equal(w.document.querySelector("#privacy-acceptance-table").hidden, false);
  assert.equal(w.document.querySelector("#privacy-acceptance-wrap").hidden, false);
  assert.match(
    w.document.querySelector("#privacy-notice-admin-summary").textContent,
    /1 de 3 cuentas han aceptado/,
  );
  assert.match(
    w.document.querySelector("#privacy-notice-admin-summary").textContent,
    /2 pendientes/,
  );
  assert.equal(
    w.document.querySelector("#privacy-notice-acceptances tr").cells[1].textContent,
    "Aceptada",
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

test("aceptaciones: filtra pendientes y abre el historial completo de una cuenta", async (t) => {
  const { w, exportCalls } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  w.document.querySelector('[data-privacy-filter="pending"]').click();
  let rows = [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows.length, 2, "solo quedan las cuentas pendientes");
  assert.ok(rows.every((row) => row.cells[1].textContent.includes("Pendiente")));
  assert.equal(w.document.querySelector('[data-privacy-count="pending"]').textContent, "2");
  assert.equal(w.document.querySelector('[data-privacy-count="accepted"]').textContent, "1");

  w.document.querySelector('[data-privacy-filter="accepted"]').click();
  rows = [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows.length, 1);
  rows[0].querySelector(".privacy-acceptance-history-btn").click();
  const dialog = w.document.querySelector("#privacy-history-dialog");
  assert.equal(dialog.hasAttribute("open"), true);
  assert.match(w.document.querySelector("#privacy-history-account").textContent, /super_admin/);
  const entries = [...w.document.querySelectorAll("#privacy-history-list tr")];
  assert.equal(entries.length, 2, "el historial conserva las versiones anteriores");
  assert.match(entries[0].textContent, /Versión 2/);
  assert.match(entries[0].textContent, /Cambio de versión/);
  assert.match(entries[1].textContent, /Vigente/);
  assert.equal(w.document.querySelector("#privacy-history-empty").hidden, true);
  const historyExport = exportCalls
    .filter((call) => call.tableId === "privacy_acceptance_history")
    .at(-1);
  assert.ok(historyExport, "el historial se puede exportar desde la interfaz");
  assert.deepEqual(historyExport.getView().itemIds, ["acc-2", "acc-1"]);
});

test("aceptaciones: un fallo de carga se explica y se puede reintentar", async (t) => {
  const { w } = fixture(t);
  w.api.privacyAcceptances = async () => {
    throw new Error("Sin conexión con el servidor");
  };
  await w.adminTest.renderPrivacyPanel();
  assert.equal(w.document.querySelector("#privacy-notice-panel").hidden, false);
  assert.match(
    w.document.querySelector("#privacy-notice-admin-summary").textContent,
    /Sin conexión con el servidor/,
  );
  assert.equal(w.document.querySelector("#privacy-acceptance-retry").hidden, false);
});

test("publicación: manda la versión base y resume los cambios antes de publicar", async (t) => {
  const { w, publishPayloads } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  const form = w.document.querySelector("#privacy-publish-form");
  assert.match(w.document.querySelector("#privacy-publish-base").textContent, /versión 1/);
  form.elements.summary.value = "Cambio de prueba";
  form.elements.text.value = "## Nueva sección\nTexto nuevo.";
  form.elements.text.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.match(
    w.document.querySelector("#privacy-publish-diff").textContent,
    /Secciones nuevas: Nueva sección/,
  );
  w.document.querySelector("#privacy-preview-toggle").click();
  assert.match(w.document.querySelector("#privacy-preview").textContent, /Texto nuevo/);
  form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(publishPayloads.length, 1);
  assert.equal(publishPayloads[0].baseVersion, 1);
  assert.equal(publishPayloads[0].summary, "Cambio de prueba");
});

test("publicación: un borrador obsoleto no se re-basa ni se envía tras un 409", async (t) => {
  const { w, publishPayloads } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  const form = w.document.querySelector("#privacy-publish-form");
  form.elements.summary.value = "Borrador de la versión 1";
  form.elements.text.value = "## Nueva sección\nTexto del borrador.";
  w.api.publishPrivacyNotice = async (payload) => {
    publishPayloads.push(payload);
    if (publishPayloads.length === 1)
      throw Object.assign(new Error("El aviso cambió mientras editabas."), { status: 409 });
    return { notice: { version: 3 } };
  };
  // La siguiente consulta del panel ya ve una versión publicada por otra sesión.
  w.api.privacyAcceptances = async () => ({
    current: { version: 2, publishedAt: "2026-12-02T09:00:00Z" },
    accepted: 0,
    total: 3,
    active: 3,
    pending: 3,
    activePending: 3,
    inactive: 0,
    accounts: [],
  });
  form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(publishPayloads.length, 1);
  assert.equal(publishPayloads[0].baseVersion, 1);
  assert.match(w.document.querySelector("#privacy-publish-error").textContent, /cambió/);
  assert.match(
    w.document.querySelector("#privacy-publish-base").textContent,
    /borrador es de la versión 1.*vigente es la 2/,
  );

  // El segundo envío se bloquea en el cliente y no crea una versión nueva.
  form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(publishPayloads.length, 1, "no se reenvía el borrador obsoleto");
  assert.match(
    w.document.querySelector("#privacy-publish-error").textContent,
    /Carga la versión vigente/,
  );

  // Recuperación: cargar la versión vigente permite publicar con la base nueva.
  w.api.privacyNotices = async () => ({ current: 2 });
  w.document.querySelector("#privacy-reload-current").click();
  await flush();
  assert.match(w.document.querySelector("#privacy-publish-diff").textContent, /Sin cambios/);
  form.elements.summary.value = "Borrador actualizado a la versión 2";
  form.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(publishPayloads.length, 2);
  assert.equal(publishPayloads[1].baseVersion, 2);
});

test("publicación: el resumen detecta un cambio de orden sin líneas nuevas", async (t) => {
  const { w } = fixture(t);
  w.api.privacyNoticeVersion = async (version) => ({
    notice: {
      version,
      publishedAt: "2026-12-01T09:00:00Z",
      sections: [
        { title: "Qué datos tratamos", paragraphs: [], items: ["Primer dato", "Segundo dato"] },
      ],
    },
  });
  await w.adminTest.renderPrivacyPanel();
  const form = w.document.querySelector("#privacy-publish-form");
  form.elements.text.value = "## Qué datos tratamos\n- Segundo dato\n- Primer dato";
  form.elements.text.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.match(w.document.querySelector("#privacy-publish-diff").textContent, /cambia el orden/);
});

test("aceptaciones: pagina listados largos y reinicia la página al filtrar", async (t) => {
  const { w } = fixture(t);
  const accounts = Array.from({ length: 23 }, (_, index) => ({
    id: `u${index}`,
    usuario: `persona${index}`,
    nombre: "",
    apellido: "",
    email: "",
    activo: true,
    acceptedAt: "",
    origin: "",
    history: [],
  }));
  w.api.privacyAcceptances = async () => ({
    current: { version: 1, publishedAt: "2026-12-01T09:00:00Z" },
    accepted: 0,
    total: 23,
    active: 23,
    pending: 23,
    activeAccepted: 0,
    activePending: 23,
    inactive: 0,
    accounts,
  });
  await w.adminTest.renderPrivacyPanel();
  const rows = () => [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows().length, 10);
  assert.equal(w.document.querySelector("#privacy-acceptance-footer").hidden, false);
  assert.equal(
    w.document.querySelector("#privacy-acceptance-info").textContent,
    "Mostrando 1–10 de 23",
  );
  w.document.querySelector('[aria-label="Página 3"]').click();
  assert.equal(rows().length, 3);
  assert.equal(
    w.document.querySelector("#privacy-acceptance-info").textContent,
    "Mostrando 21–23 de 23",
  );
  assert.equal(
    w.document.querySelector("#privacy-acceptance-pager .pager-page.active").textContent,
    "3",
  );
  // Cambiar de filtro vuelve a la primera página.
  w.document.querySelector('[data-privacy-filter="pending"]').click();
  assert.equal(rows().length, 10);
  assert.equal(
    w.document.querySelector("#privacy-acceptance-info").textContent,
    "Mostrando 1–10 de 23",
  );
});

test("aceptaciones: una cuenta eliminada se muestra como histórico y no queda pendiente", async (t) => {
  const { w } = fixture(t);
  w.api.privacyAcceptances = async () => ({
    current: { version: 1, publishedAt: "2026-12-01T09:00:00Z" },
    accepted: 1,
    total: 1,
    active: 1,
    pending: 0,
    activeAccepted: 1,
    activePending: 0,
    inactive: 0,
    deleted: 1,
    deletedAccepted: 1,
    accounts: [
      {
        id: "deleted-acceptance-1",
        usuario: "",
        email: "",
        deleted: true,
        acceptedAt: "2026-11-20T10:00:00Z",
        origin: "registro",
        history: [
          {
            id: "acceptance-1",
            version: 1,
            acceptedAt: "2026-11-20T10:00:00Z",
            origin: "registro",
          },
        ],
      },
    ],
  });
  await w.adminTest.renderPrivacyPanel();
  const rows = () => [...w.document.querySelectorAll("#privacy-notice-acceptances tr")];
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].cells[0].querySelector("strong").textContent, "Cuenta eliminada");
  assert.equal(rows()[0].cells[1].textContent.trim(), "Aceptada");
  assert.match(w.document.querySelector("#privacy-notice-admin-summary").textContent, /eliminada/);
  w.document.querySelector('[data-privacy-filter="pending"]').click();
  assert.equal(rows().length, 0, "una cuenta eliminada no se puede marcar como pendiente");
  assert.equal(w.document.querySelector('[data-privacy-count="pending"]').textContent, "0");
  w.document.querySelector('[data-privacy-filter="all"]').click();
  assert.equal(rows().length, 1);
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

test("aceptaciones: el historial permite leer el texto aceptado de una versión", async (t) => {
  const { w } = fixture(t);
  await w.adminTest.renderPrivacyPanel();
  w.document.querySelector('[data-privacy-filter="accepted"]').click();
  w.document.querySelector(".privacy-acceptance-history-btn").click();
  const entries = [...w.document.querySelectorAll("#privacy-history-list tr")];
  const versionButton = entries[0].querySelector("button");
  assert.match(versionButton.textContent, /Versión 2/);
  assert.equal(
    w.document.querySelector("#privacy-history-text").hidden,
    true,
    "el texto no se abre hasta pedirlo",
  );
  versionButton.click();
  await flush();
  assert.equal(w.document.querySelector("#privacy-history-text").hidden, false);
  assert.match(w.document.querySelector("#privacy-history-text-title").textContent, /versión 2/);
  const body = w.document.querySelector("#privacy-history-text-body");
  assert.match(body.textContent, /Qué datos tratamos/);
  assert.match(body.textContent, /Texto vigente\./);
});
