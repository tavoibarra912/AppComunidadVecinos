import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const html = readFileSync("public/index.html", "utf8");
const source = readFileSync("public/js/features/notificaciones.js", "utf8")
  .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
  .replace(/\bexport (?=(async )?function)/g, "");
const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

test("avisos: el propietario ve y marca todo lo de todos sus perfiles", async () => {
  const dom = new JSDOM(html, {
      url: "http://localhost/",
      runScripts: "outside-only",
    }),
    w = dom.window,
    ownIds = ["o1", "o2"],
    calls = [],
    notifications = [
      {
        id: "n1",
        ownerId: "o1",
        title: "Aviso del primer perfil",
        message: "Pendiente",
        type: "info",
        read: false,
        timestamp: 3,
        date: "03/11/2026",
      },
      {
        id: "n2",
        ownerId: "o2",
        title: "Aviso del segundo perfil",
        message: "Pendiente",
        type: "info",
        read: false,
        timestamp: 2,
        date: "02/11/2026",
      },
      {
        id: "n3",
        ownerId: "o3",
        title: "Aviso de otra persona",
        message: "No debe mostrarse",
        type: "info",
        read: false,
        timestamp: 1,
        date: "01/11/2026",
      },
    ];
  Object.assign(w, {
    createExportDropdown: () => null,
    state: {
      owners: [
        { id: "o1", userId: "u1" },
        { id: "o2", userId: "u1" },
        { id: "o3", userId: "u2" },
      ],
      ownerNotifications: notifications,
      adminEmails: [],
      settings: {},
    },
    getCurrentOwnerProfileId: () => "o1",
    hasPermission: (permission, resourceId = "") =>
      permission === "owner_notification:read" && (!resourceId || ownIds.includes(resourceId)),
    requirePermission: () => true,
    escapeHtml: (value) =>
      String(value ?? "").replace(
        /[&<>"']/g,
        (character) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[character],
      ),
    api: {
      markAllOwnerNotificationsRead: async (ownerId) => {
        calls.push(ownerId);
      },
    },
    toast: () => {},
    openOwnerDetail: () => {},
  });
  vm.runInContext(
    source + "\nwindow.notifTest={updateInboxBadge,renderOwnerInbox};",
    dom.getInternalVMContext(),
  );
  try {
    w.notifTest.updateInboxBadge();
    assert.equal(w.document.querySelector("#inbox-badge-count").textContent, "2");
    assert.equal(w.document.querySelector("#owner-tab-count").textContent, "2");
    assert.equal(w.document.querySelector("#inbox-badge-count").hidden, false);
    w.notifTest.renderOwnerInbox();
    const cards = [...w.document.querySelectorAll("#owner-inbox-list [data-notification-id]")];
    assert.deepEqual(cards.map((card) => card.dataset.notificationId).sort(), ["n1", "n2"]);
    assert.match(w.document.querySelector("#owner-inbox-list").textContent, /primer perfil/);
    assert.match(w.document.querySelector("#owner-inbox-list").textContent, /segundo perfil/);
    assert.doesNotMatch(w.document.querySelector("#owner-inbox-list").textContent, /otra persona/);
    const bulk = w.document.querySelector("#mark-all-owner-notifs-read-btn");
    assert.equal(bulk.getAttribute("aria-label"), "Marcar 2 avisos como leídos");
    bulk.click();
    await flush();
    assert.deepEqual(calls.sort(), ["o1", "o2"]);
    assert.deepEqual(
      notifications.filter((n) => ownIds.includes(n.ownerId)).map((n) => n.read),
      [true, true],
    );
    assert.equal(notifications.find((n) => n.id === "n3").read, false);
    assert.equal(
      w.document.querySelector("#owner-inbox-feedback").textContent,
      "2 avisos marcados como leídos.",
    );
    assert.equal(w.document.querySelector("#inbox-badge-count").hidden, true);
  } finally {
    dom.window.close();
  }
});

test("avisos: el propietario puede eliminar sus avisos y se actualiza el badge", async () => {
  const dom = new JSDOM(html, {
      url: "http://localhost/",
      runScripts: "outside-only",
    }),
    w = dom.window,
    ownIds = ["o1"],
    deleted = [],
    notifications = [
      {
        id: "n1",
        ownerId: "o1",
        title: "Aviso borrable",
        message: "Pendiente",
        type: "info",
        read: false,
        timestamp: 3,
        date: "03/11/2026",
      },
      {
        id: "n2",
        ownerId: "o1",
        title: "Otro aviso",
        message: "Leído",
        type: "info",
        read: true,
        timestamp: 2,
        date: "02/11/2026",
      },
    ];
  Object.assign(w, {
    createExportDropdown: () => null,
    state: {
      owners: [{ id: "o1", userId: "u1" }],
      ownerNotifications: notifications,
      adminEmails: [],
      settings: {},
    },
    getCurrentOwnerProfileId: () => "o1",
    hasPermission: (permission, resourceId = "") =>
      (permission === "owner_notification:read" || permission === "owner_notification:delete") &&
      (!resourceId || ownIds.includes(resourceId)),
    requirePermission: () => true,
    escapeHtml: (value) => String(value ?? ""),
    api: {
      deleteOwnerNotification: async (id) => {
        deleted.push(id);
      },
      markAllOwnerNotificationsRead: async () => {},
    },
    toast: () => {},
    openOwnerDetail: () => {},
    confirm: () => true,
  });
  vm.runInContext(
    source + "\nwindow.notifTest={updateInboxBadge,renderOwnerInbox};",
    dom.getInternalVMContext(),
  );
  try {
    w.notifTest.updateInboxBadge();
    w.notifTest.renderOwnerInbox();
    const card = w.document.querySelector('#owner-inbox-list [data-notification-id="n1"]');
    const deleteButton = card?.querySelector(".notification-delete-button");
    assert.ok(deleteButton, "debe existir el botón eliminar");
    assert.ok(
      card.querySelector(".notification-read-button"),
      "convive con el botón de marcar como leído",
    );
    deleteButton.click();
    await flush();
    assert.deepEqual(deleted, ["n1"]);
    assert.ok(
      !notifications.some((n) => n.id === "n1"),
      "el aviso eliminado desaparece del estado",
    );
    assert.equal(w.document.querySelector("#owner-inbox-feedback").textContent, "Aviso eliminado.");
    assert.equal(w.document.querySelector("#inbox-badge-count").hidden, true);
  } finally {
    dom.window.close();
  }
});

test("buzón: cada aviso se abre con el botón de ojo y anuncia «Ver detalle»", () => {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  const w = dom.window;
  Object.assign(w, {
    createExportDropdown: () => null,
    state: {
      adminEmails: [
        {
          id: "e1",
          subject: "Documentación pendiente",
          ownerName: "Ana Pérez",
          ownerCommunity: "Comunidad Peñarrubia",
          ownerPlot: "Parcela 143",
          read: true,
          date: "20/11/2026",
        },
      ],
      ownerNotifications: [],
      settings: {},
    },
    getCurrentOwnerProfileId: () => null,
    hasPermission: () => true,
    requirePermission: () => true,
    escapeHtml: (value) => String(value ?? ""),
    api: {},
    toast: () => {},
    openOwnerDetail: () => {},
  });
  vm.runInContext(source + "\nwindow.notifTest={renderAdminInbox};", dom.getInternalVMContext());
  try {
    w.notifTest.renderAdminInbox();
    const row = w.document.querySelector("#admin-inbox-list button.notification-admin-item");
    assert.ok(row, "la fila del buzón se renderiza");
    const label = row.querySelector(".notification-open-label");
    assert.ok(label, "la acción usa el botón de icono");
    assert.equal(label.getAttribute("aria-hidden"), "true");
    assert.ok(label.querySelector("svg"), "el icono es el ojo");
    assert.equal(label.textContent.trim(), "", "el icono no aporta texto a la fila");
    assert.equal(row.querySelector(".sr-only").textContent, "Ver detalle");
    assert.match(row.textContent.trim(), /Ver detalle$/);
    assert.doesNotMatch(row.textContent, /→/, "no queda la flecha del texto anterior");
  } finally {
    dom.window.close();
  }
});

test("buzones: una respuesta tardía de la cuenta A no se escribe en la sesión B", async (t) => {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const w = dom.window;
  let resolveA;
  const pendingA = new Promise((resolve) => {
    resolveA = resolve;
  });
  Object.assign(w, {
    state: {
      currentUserId: "A",
      adminEmails: [],
      ownerNotifications: [],
      owners: [],
      settings: {},
    },
    hasPermission: () => true,
    requirePermission: () => true,
    createExportDropdown: () => null,
    escapeHtml: (value) => String(value ?? ""),
    toast: () => {},
    openOwnerDetail: () => {},
    api: {
      adminEmails: () => (w.state.currentUserId === "A" ? pendingA : Promise.resolve([])),
      ownerNotifications: async () => [],
    },
  });
  vm.runInContext(source + "\nwindow.refreshInboxes=refreshInboxes;", dom.getInternalVMContext());
  const requestA = w.refreshInboxes();
  w.state.currentUserId = "B";
  const requestB = w.refreshInboxes();
  await requestB;
  await flush();
  resolveA([{ id: "aviso-de-A", read: false }]);
  await requestA;
  await flush();
  assert.deepEqual(w.state.adminEmails, [], "la sesión B conserva su propio buzón");
});

test("buzón: el aviso de documentación muestra el expediente y no el cambio de datos", async () => {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  const w = dom.window;
  // jsdom no implementa el modo modal de <dialog>.
  w.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  const docsNotice = {
    id: "d1",
    ownerId: "o1",
    ownerName: "Carlos Ruiz",
    ownerDni: "47895231P",
    ownerCommunity: "Residencial Los Olivos",
    ownerPlot: "Parcela 14",
    subject: "Documentación pendiente: Carlos Ruiz",
    date: "03/12/2026",
    timestamp: 1,
    read: true,
    // El servidor deriva este detalle de los documentos enviados.
    detalle: "Documentación enviada: DNI.",
    docs: [{ title: "DNI", fileName: "dni.pdf", validation: "Válido", legibilidad: "Buena" }],
  };
  Object.assign(w, {
    state: {
      settings: {},
      owners: [],
      adminEmails: [
        docsNotice,
        {
          id: "d2",
          ownerId: "o1",
          ownerName: "Carlos Ruiz",
          subject: "Aviso administrativo",
          date: "03/12/2026",
          timestamp: 2,
          read: true,
          detalle: "Nombre: Carlos → Juan",
          docs: [],
        },
      ],
    },
    hasPermission: () => true,
    requirePermission: () => true,
    createExportDropdown: () => null,
    escapeHtml: (value) => String(value ?? ""),
    toast: () => {},
    openOwnerDetail: () => {},
    api: { markAdminEmailRead: async () => ({}), adminEmails: async () => [] },
  });
  vm.runInContext(source + "\nwindow.openAdminEmail=openAdminEmail;", dom.getInternalVMContext());
  try {
    await w.openAdminEmail("d1");
    assert.equal(
      w.document.querySelector("#email-docs-body").hidden,
      false,
      "el expediente documental no puede ocultarse por el detalle derivado",
    );
    assert.equal(w.document.querySelector("#email-change-body").hidden, true);
    assert.equal(w.document.querySelectorAll("#email-docs-table-body tr").length, 1);

    await w.openAdminEmail("d2");
    assert.equal(w.document.querySelector("#email-docs-body").hidden, true);
    assert.equal(w.document.querySelector("#email-change-body").hidden, false);
    assert.equal(
      w.document.querySelector("#email-change-detail").textContent,
      "Nombre: Carlos → Juan",
    );
  } finally {
    dom.window.close();
  }
});
