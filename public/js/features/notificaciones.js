import { createExportDropdown } from "../export-client.js";
import { escapeHtml } from "../html.js";
import { api } from "../api.js";
import { state, getCurrentOwnerProfileId, hasPermission, requirePermission } from "../state.js";
import { toast } from "../utils.js";
import { openOwnerDetail } from "./propietarios.js";

const topbarInboxBtn = document.querySelector("#topbar-inbox-btn");
const inboxBadgeCount = document.querySelector("#inbox-badge-count");
const notificationsDialog = document.querySelector("#notifications-dialog");
const notificationsTabs = document.querySelector("#notifications-tabs");
const notificationTabButtons = [...document.querySelectorAll("[data-notification-tab]")];
const notificationPanes = [...document.querySelectorAll("[data-notification-pane]")];
const adminTabCount = document.querySelector("#admin-tab-count");
const ownerTabCount = document.querySelector("#owner-tab-count");
const adminInboxList = document.querySelector("#admin-inbox-list");
const adminEmailDialog = document.querySelector("#admin-email-dialog");
const emailGotoApprovalBtn = document.querySelector("#email-goto-approval-btn");
const emailMailtoLink = document.querySelector("#email-mailto-link");
const ownerInboxList = document.querySelector("#owner-inbox-list");
const closeNotificationsDialog = document.querySelector("#close-notifications-dialog");
const markAllOwnerNotifsReadBtn = document.querySelector("#mark-all-owner-notifs-read-btn");
const markAllAdminNotifsReadBtn = document.querySelector("#mark-all-admin-notifs-read-btn");
let activeInboxTab = "admin";
const inboxViews = {
  admin: { filter: "all", search: "" },
  owner: { filter: "all", search: "" },
};
let ownerBulkBusy = false;
let adminBulkBusy = false;
const ownerReadPending = new Set();
const ownerDeletePending = new Set();
const mailIcon =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/></svg>';
const checkIcon =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
const actionIcon = (size, paths) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const READ_ICON = actionIcon(17, '<path d="m5 12 4 4L19 6"/>');
const DELETE_ICON = actionIcon(
  17,
  '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
);
const VIEW_ICON = actionIcon(
  17,
  '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
);
function inboxSummary(kind, items) {
  const unread = items.filter((n) => !n.read).length;
  document.querySelector(`#${kind}-inbox-summary`).innerHTML =
    `<span class="notification-summary-icon">${unread ? mailIcon : checkIcon}</span><div><strong>${unread ? `${unread} ${unread === 1 ? "aviso sin leer" : "avisos sin leer"}` : "Estás al día"}</strong><span>${items.length} ${items.length === 1 ? "aviso en el historial" : "avisos en el historial"}</span></div>`;
  document
    .querySelectorAll(`[data-${kind}-inbox-filter]`)
    .forEach((button) =>
      button.setAttribute(
        "aria-pressed",
        String(button.dataset[`${kind}InboxFilter`] === inboxViews[kind].filter),
      ),
    );
  return unread;
}
function visibleInbox(kind, items, searchable) {
  const normalize = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLocaleLowerCase();
  const { filter, search } = inboxViews[kind];
  return items
    .filter(
      (n) =>
        (filter === "all" || (filter === "read" ? !!n.read : !n.read)) &&
        normalize(searchable(n)).includes(normalize(search.trim())),
    )
    .sort(
      (a, b) =>
        Number(!!a.read) - Number(!!b.read) ||
        (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0),
    );
}
function inboxResults(kind, visible, total) {
  document.querySelector(`#${kind}-inbox-results`).textContent = total
    ? `Mostrando ${visible} de ${total} ${total === 1 ? "aviso" : "avisos"}`
    : "";
}
function inboxEmpty(list, kind, total) {
  const { filter, search } = inboxViews[kind];
  const title = !total
    ? "Todavía no hay avisos"
    : search.trim()
      ? "No encontramos coincidencias"
      : filter === "unread"
        ? "No quedan avisos sin leer"
        : "No hay avisos leídos";
  const message = !total
    ? kind === "admin"
      ? "Las solicitudes y novedades de los propietarios aparecerán aquí, con su comunidad y documentación."
      : "Aquí vas a recibir las respuestas de administración y las novedades sobre tus documentos."
    : "Prueba con otra búsqueda o elige «Todos» para consultar el historial.";
  list.innerHTML = `<div class="notification-inbox-empty" role="listitem"><span>${filter === "unread" && !search.trim() ? checkIcon : mailIcon}</span><h3>${title}</h3><p>${message}</p></div>`;
}
function notificationDate(n) {
  return (
    n.date ||
    (n.timestamp
      ? new Date(n.timestamp).toLocaleString("es-ES", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "Fecha no disponible")
  );
}
function setOwnerFeedback(message, error = false) {
  const el = document.querySelector("#owner-inbox-feedback");
  el.textContent = message;
  el.classList.toggle("is-error", error);
}
// Ambos buzones comparten el mismo botón de «marcar todo como leído».
function syncBulkButton(node, unread, busy, pending) {
  if (!node) return;
  node.disabled = busy || pending > 0 || unread === 0;
  node.setAttribute(
    "aria-label",
    busy
      ? "Marcando los avisos como leídos…"
      : unread
        ? `Marcar ${unread} ${unread === 1 ? "aviso como leído" : "avisos como leídos"}`
        : "Todo está leído",
  );
  node.title = busy
    ? "Marcando los avisos como leídos…"
    : unread === 1
      ? "Marca como leído el aviso pendiente, incluso con filtros activos."
      : unread
        ? `Marca como leídos los ${unread} avisos pendientes, incluso con filtros activos.`
        : "No tienes avisos pendientes de lectura.";
}

export function getOwnerOverallDocStatus(owner) {
  const status = getOwnerDocStatus(owner);
  const labelMap = {
    approved: "Aprobada (3/3)",
    pending_admin: "Pendiente Admin (3/3)",
    incomplete: "Incompleta",
    rejected: "Rechazada",
    none: "Sin documentos",
  };
  return {
    status,
    label: labelMap[status] || status,
    class: getDocBadgeClass(status),
  };
}

export function getOwnerDocStatus(owner) {
  if (!owner || !owner.documents) return "none";
  const docs = owner.documents;
  const keys = ["dni", "bankReceipt", "propertyDeed"];
  const uploaded = keys.filter((k) => !!docs[k]);
  if (uploaded.length === 0) return "none";

  // Si algún documento ha sido rechazado por el Administrador
  const anyRejected = uploaded.some(
    (k) => docs[k].adminApproval && docs[k].adminApproval.status === "rejected",
  );
  if (anyRejected) return "rejected";

  // Si los 3 documentos están formalmente aprobados por el Administrador
  const allApproved = keys.every(
    (k) => docs[k] && docs[k].adminApproval && docs[k].adminApproval.status === "approved",
  );
  if (uploaded.length === 3 && allApproved) return "approved";

  // Si los 3 documentos están subidos y validados por el sistema (esperando resolución de admin)
  if (uploaded.length === 3) return "pending_admin";

  return "incomplete";
}

export function getDocBadgeClass(status) {
  switch (status) {
    case "approved":
      return "doc-approved";
    case "pending_admin":
      return "doc-pending-admin";
    case "incomplete":
      return "doc-incomplete";
    case "rejected":
      return "doc-rejected";
    default:
      return "doc-none";
  }
}

export function getDocBadgeText(status, owner) {
  const docs = (owner && owner.documents) || {};
  const count = ["dni", "bankReceipt", "propertyDeed"].filter((k) => !!docs[k]).length;
  switch (status) {
    case "approved":
      return "✓ Aprobada (3/3)";
    case "pending_admin":
      return "⏳ Pendiente Admin (3/3)";
    case "incomplete":
      return `⚠️ Incompleta (${count}/3)`;
    case "rejected":
      return "❌ Rechazada";
    default:
      return "⚪ Sin documentos (0/3)";
  }
}

function adminUnreadCount() {
  // Sin permiso no se muestra un recuento heredado de otra sesión o rol.
  if (!hasPermission("admin_notification:read")) return 0;
  return state.adminEmails.filter((n) => !n.read).length;
}
function ownerNotificationAllowed(notification) {
  return hasPermission("owner_notification:read", notification.ownerId);
}
function ownerVisibleNotifications() {
  return state.ownerNotifications.filter(ownerNotificationAllowed);
}
function ownerUnreadCount() {
  return ownerVisibleNotifications().filter((n) => !n.read).length;
}
function canOpenInbox(kind) {
  return kind === "admin"
    ? hasPermission("admin_notification:read")
    : hasPermission("owner_notification:read");
}
function setTabCount(element, count) {
  if (!element) return;
  element.textContent = count > 99 ? "99+" : String(count);
  element.hidden = !count;
}
function syncNotificationTabs() {
  const available = ["admin", "owner"].filter(canOpenInbox);
  if (notificationsTabs) notificationsTabs.hidden = available.length < 2;
  for (const button of notificationTabButtons) {
    const kind = button.dataset.notificationTab;
    button.hidden = !available.includes(kind);
    if (!available.includes(kind) && activeInboxTab === kind)
      activeInboxTab = available[0] || "admin";
  }
  const activeButton = notificationTabButtons.find(
    (button) => button.dataset.notificationTab === activeInboxTab,
  );
  for (const button of notificationTabButtons) {
    const active = button === activeButton;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
  for (const pane of notificationPanes)
    pane.hidden = pane.dataset.notificationPane !== activeInboxTab;
  return available;
}
function setInboxTab(kind) {
  if (!canOpenInbox(kind)) return;
  activeInboxTab = kind;
  syncNotificationTabs();
  if (kind === "admin") renderAdminInbox();
  else renderOwnerInbox();
}
function updateNotificationBadges() {
  setTabCount(adminTabCount, adminUnreadCount());
  setTabCount(ownerTabCount, ownerUnreadCount());
  const total = adminUnreadCount() + ownerUnreadCount();
  if (inboxBadgeCount) {
    inboxBadgeCount.textContent = total > 99 ? "99+" : String(total);
    inboxBadgeCount.hidden = !total;
  }
  if (notificationsDialog?.open) {
    const available = syncNotificationTabs();
    if (available.length) setInboxTab(activeInboxTab);
    else notificationsDialog.close();
  }
  window.dispatchEvent(new Event("notifications:updated"));
}
export function updateInboxBadge() {
  updateNotificationBadges();
}
export function updateOwnerInboxBadge() {
  updateNotificationBadges();
}

// Los buzones se refrescan solos en una sesión abierta: lo que llega desde otra
// cuenta aparece sin recargar la página, sin perder filtros ni búsqueda.
// Cada sondeo queda atado a la cuenta que lo inició: una respuesta tardía de A
// no puede escribir los avisos de A en el estado de B tras cambiar de sesión.
let inboxRefresh = null;
export function refreshInboxes() {
  const requestedUserId = state.currentUserId;
  if (!requestedUserId) return Promise.resolve();
  if (inboxRefresh?.userId === requestedUserId) return inboxRefresh.promise;
  let changed = false;
  const tasks = [];
  if (hasPermission("admin_notification:read"))
    tasks.push(
      api
        .adminEmails()
        .then((rows) => {
          if (state.currentUserId !== requestedUserId || !Array.isArray(rows)) return;
          if (JSON.stringify(state.adminEmails) === JSON.stringify(rows)) return;
          state.adminEmails = rows;
          changed = true;
        })
        .catch(() => {}),
    );
  if (hasPermission("owner_notification:read"))
    tasks.push(
      api
        .ownerNotifications()
        .then((rows) => {
          if (state.currentUserId !== requestedUserId || !Array.isArray(rows)) return;
          if (JSON.stringify(state.ownerNotifications) === JSON.stringify(rows)) return;
          state.ownerNotifications = rows;
          changed = true;
        })
        .catch(() => {}),
    );
  const promise = Promise.all(tasks).then(() => {
    if (state.currentUserId !== requestedUserId || !changed) return;
    // Sin datos nuevos no se repinta el buzón abierto ni se vuelve a pintar el
    // inicio: el sondeo de 30 s no debe reiniciar scroll, foco ni menús.
    updateNotificationBadges();
  });
  inboxRefresh = { userId: requestedUserId, promise };
  promise.finally(() => {
    if (inboxRefresh?.promise === promise) inboxRefresh = null;
  });
  return promise;
}
setInterval(() => {
  if (state.currentUserId && !document.hidden) void refreshInboxes();
}, 30000);
window.addEventListener("focus", () => {
  if (state.currentUserId) void refreshInboxes();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.currentUserId) void refreshInboxes();
});
export async function addOwnerNotification({ ownerId, title, type = "info", message }) {
  try {
    const result = await api.createOwnerNotification({
      ownerId: ownerId || getCurrentOwnerProfileId(),
      title,
      type,
      message,
    });
    state.ownerNotifications.unshift(result);
    updateOwnerInboxBadge();
    return result;
  } catch (error) {
    toast(error.message);
    return null;
  }
}
function openNotifications(kind = "") {
  const available = ["admin", "owner"].filter(canOpenInbox);
  if (!available.length) return;
  syncNotificationTabs();
  const selected =
    (available.includes(kind) && kind) ||
    (available.includes(activeInboxTab) && activeInboxTab) ||
    available[0];
  setInboxTab(selected);
  if (!notificationsDialog.open) notificationsDialog.showModal();
}
export function openOwnerInbox() {
  if (!requirePermission("owner_notification:read")) return;
  setOwnerFeedback("");
  openNotifications("owner");
}
export function renderOwnerInbox() {
  if (!ownerInboxList) return;
  ownerInboxList.replaceChildren();
  if (!hasPermission("owner_notification:read")) return;
  const notifications = ownerVisibleNotifications();
  const unread = inboxSummary("owner", notifications);
  syncBulkButton(markAllOwnerNotifsReadBtn, unread, ownerBulkBusy, ownerReadPending.size);
  ownerInboxList.setAttribute("aria-busy", String(ownerBulkBusy || ownerReadPending.size > 0));
  const visible = visibleInbox("owner", notifications, (n) => `${n.title} ${n.message}`);
  inboxResults("owner", visible.length, notifications.length);
  ownerInboxList.parentElement?.querySelector(".table-export-wrap")?.remove();
  const exportControl = createExportDropdown({
    tableId: "owner_notifications",
    permission: "owner:export",
    getView: () => ({
      itemIds: visible.map((n) => n.id),
      columns: null,
      filters: { query: inboxViews.owner.search, view: inboxViews.owner.filter },
    }),
  });
  if (exportControl) {
    const toolbar = ownerInboxList.parentElement?.querySelector(".notification-inbox-toolbar");
    (toolbar || ownerInboxList.parentElement)?.append(exportControl);
  }
  if (!visible.length) {
    inboxEmpty(ownerInboxList, "owner", notifications.length);
    return;
  }
  const labels = {
    info: "Información",
    success: "Gestión completada",
    warning: "Requiere atención",
    error: "Requiere atención",
  };
  for (const n of visible) {
    const canDelete = hasPermission("owner_notification:delete", n.ownerId);
    const card = document.createElement("article");
    card.className = `notification-message ${n.read ? "" : "unread"}`;
    card.setAttribute("role", "listitem");
    card.dataset.notificationId = n.id;
    card.innerHTML = `<div class="notification-message-header"><span class="notification-category">${escapeHtml(labels[n.type] || "Aviso")}</span><span class="notification-read-state ${n.read ? "" : "is-unread"}">${n.read ? "Leído" : "Sin leer"}</span></div><h3>${escapeHtml(n.title || "Aviso de administración")}</h3><p class="notification-message-body">${escapeHtml(n.message)}</p><div class="notification-message-footer"><span class="notification-date">${escapeHtml(notificationDate(n))}</span>${n.read ? "" : `<button type="button" class="icon-action-btn btn-info notification-read-button" aria-label="Marcar como leído" title="Marcar este aviso como leído">${READ_ICON}</button>`}${canDelete ? `<button type="button" class="icon-action-btn btn-delete notification-delete-button" aria-label="Eliminar aviso" title="Eliminar este aviso del buzón">${DELETE_ICON}</button>` : ""}</div>`;
    // Las acciones de cada aviso se agrupan abajo a la derecha.
    const footer = card.querySelector(".notification-message-footer");
    const actions = document.createElement("div");
    actions.className = "notification-actions";
    footer
      .querySelectorAll(".notification-read-button,.notification-delete-button")
      .forEach((button) => actions.append(button));
    footer.append(actions);
    const readButton = card.querySelector(".notification-read-button");
    if (readButton) {
      readButton.disabled = ownerBulkBusy || ownerReadPending.has(n.id);
      if (ownerReadPending.has(n.id)) {
        readButton.setAttribute("aria-label", "Marcando el aviso como leído…");
        readButton.title = "Marcando el aviso como leído…";
      }
      readButton.addEventListener("click", () => markOwnerRead(n.id));
    }
    const deleteButton = card.querySelector(".notification-delete-button");
    if (deleteButton) {
      deleteButton.disabled = ownerBulkBusy || ownerDeletePending.has(n.id);
      if (ownerDeletePending.has(n.id)) {
        deleteButton.setAttribute("aria-label", "Eliminando el aviso…");
        deleteButton.title = "Eliminando el aviso…";
      }
      deleteButton.addEventListener("click", () => deleteOwnerNotification(n.id));
    }
    ownerInboxList.append(card);
    if (n.feeReceiptId) {
      const receiptButton = document.createElement("button");
      receiptButton.type = "button";
      receiptButton.className = "icon-action-btn btn-info notification-receipt-button";
      receiptButton.setAttribute("aria-label", "Ver recibo de cuota");
      receiptButton.title = "Ver recibo de cuota";
      receiptButton.innerHTML = VIEW_ICON;
      receiptButton.addEventListener("click", () =>
        window.dispatchEvent(new CustomEvent("fees:receipt", { detail: { id: n.feeReceiptId } })),
      );
      card.querySelector(".notification-actions").append(receiptButton);
    }
  }
}
async function deleteOwnerNotification(id) {
  if (ownerBulkBusy || ownerDeletePending.has(id)) return;
  const notification = state.ownerNotifications.find((n) => n.id === id);
  if (!notification || !hasPermission("owner_notification:delete", notification.ownerId)) return;
  if (!window.confirm("¿Eliminar este aviso del buzón?")) return;
  ownerDeletePending.add(id);
  setOwnerFeedback("");
  renderOwnerInbox();
  try {
    await api.deleteOwnerNotification(id);
    const index = state.ownerNotifications.findIndex((n) => n.id === id);
    if (index >= 0) state.ownerNotifications.splice(index, 1);
    setOwnerFeedback("Aviso eliminado.");
  } catch (error) {
    setOwnerFeedback(error.message, true);
  } finally {
    ownerDeletePending.delete(id);
    updateOwnerInboxBadge();
  }
}
async function markOwnerRead(id) {
  if (ownerBulkBusy || ownerReadPending.has(id)) return;
  ownerReadPending.add(id);
  setOwnerFeedback("");
  renderOwnerInbox();
  try {
    await api.markOwnerNotificationRead(id);
    const notification = state.ownerNotifications.find((n) => n.id === id);
    if (notification) notification.read = true;
    setOwnerFeedback("Aviso marcado como leído.");
  } catch (error) {
    setOwnerFeedback(error.message, true);
  } finally {
    ownerReadPending.delete(id);
    updateOwnerInboxBadge();
    if (notificationsDialog?.open && activeInboxTab === "owner") {
      const card = [...ownerInboxList.children].find((el) => el.dataset.notificationId === id);
      const focus =
        card?.querySelector("button,h3") ||
        ownerInboxList.querySelector("button") ||
        document.querySelector('[data-owner-inbox-filter][aria-pressed="true"]');
      if (focus) {
        if (focus.tagName === "H3") focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
      }
    }
  }
}
export async function sendAdminEmailNotification(owner, docsMap) {
  const docs = Object.values(docsMap || {}).map((d) => ({
    key: d.key,
    title: d.title,
    fileName: d.fileName,
    validation: "Pendiente de revisión administrativa",
    legibility: "Revisión manual",
  }));
  const result = await api.createAdminEmail({
    // La identidad del expediente y el texto del aviso los completa el servidor
    // desde la base: aquí solo va el propietario y los documentos enviados.
    ownerId: owner.id || state.ui.editingOwnerId,
    docs,
  });
  state.adminEmails.unshift(result);
  updateInboxBadge();
  return result;
}
export function openAdminInbox() {
  if (!requirePermission("admin_notification:read")) return;
  openNotifications("admin");
}
export function renderAdminInbox() {
  if (!hasPermission("admin_notification:read")) return;
  adminInboxList.replaceChildren();
  const unread = inboxSummary("admin", state.adminEmails);
  syncBulkButton(markAllAdminNotifsReadBtn, unread, adminBulkBusy, 0);
  const visible = visibleInbox(
    "admin",
    state.adminEmails,
    (n) => `${n.subject} ${n.ownerName} ${n.ownerCommunity} ${n.ownerPlot}`,
  );
  inboxResults("admin", visible.length, state.adminEmails.length);
  adminInboxList.parentElement?.querySelector(".table-export-wrap")?.remove();
  const exportControl = createExportDropdown({
    tableId: "admin_notifications",
    permission: "owner:export",
    getView: () => ({
      itemIds: visible.map((n) => n.id),
      columns: null,
      filters: { query: inboxViews.admin.search, view: inboxViews.admin.filter },
    }),
  });
  if (exportControl) {
    const toolbar = adminInboxList.parentElement?.querySelector(".notification-inbox-toolbar");
    (toolbar || adminInboxList.parentElement)?.append(exportControl);
  }
  if (!visible.length) {
    inboxEmpty(adminInboxList, "admin", state.adminEmails.length);
    return;
  }
  for (const email of visible) {
    const row = document.createElement("div");
    row.setAttribute("role", "listitem");
    const item = document.createElement("button");
    item.type = "button";
    item.className = `notification-admin-item ${email.read ? "" : "unread"}`;
    const docs = Array.isArray(email.docs) ? email.docs : [];
    const context = [email.ownerCommunity, email.ownerPlot].filter(Boolean).join(" · ");
    const category = docs.length
      ? "Documentación"
      : email.detalle
        ? "Cambio de datos"
        : "Gestión administrativa";
    // El aviso de documentación ya resume los archivos en su propia línea: el
    // detalle del cambio de datos solo se muestra cuando no hay documentos.
    const firstChange = docs.length
      ? ""
      : String(email.detalle || "")
          .split("\n")[0]
          .trim();
    item.innerHTML = `<span class="notification-item-icon">${mailIcon}</span><span class="notification-item-content"><span class="notification-message-header"><span class="notification-category">${category}</span><span class="notification-read-state ${email.read ? "" : "is-unread"}">${email.read ? "Leído" : "Sin leer"}</span></span><strong class="notification-item-title">${escapeHtml(email.subject || "Aviso administrativo")}</strong><span class="notification-item-owner">${escapeHtml(email.ownerName || "Propietario sin identificar")}</span>${context ? `<span class="notification-item-context">${escapeHtml(context)}</span>` : ""}${firstChange ? `<span class="notification-item-detail">${escapeHtml(firstChange)}</span>` : ""}${docs.length ? `<span class="notification-item-docs">${docs.length} ${docs.length === 1 ? "documento" : "documentos"} · ${docs.map((d) => escapeHtml(d.title || d.fileName || "Documento")).join(" · ")}</span>` : ""}<span class="notification-message-footer"><span class="notification-date">${escapeHtml(notificationDate(email))}</span><span class="icon-action-btn btn-info notification-open-label" aria-hidden="true">${VIEW_ICON}</span><span class="sr-only">Ver detalle</span></span></span>`;
    item.addEventListener("click", () => openAdminEmail(email.id));
    row.append(item);
    adminInboxList.append(row);
  }
}
export async function openAdminEmail(id) {
  if (!requirePermission("admin_notification:read")) return;
  const email = state.adminEmails.find((e) => e.id === id);
  if (!email) return;
  for (const [selector, value] of [
    ["#email-date-display", email.date],
    ["#email-subject-display", email.subject],
    ["#email-owner-name", email.ownerName],
    ["#email-owner-dni", email.ownerDni],
    ["#email-owner-comm", email.ownerCommunity],
    ["#email-owner-plot", email.ownerPlot],
  ])
    document.querySelector(selector).textContent = value || "";
  const docsBody = document.querySelector("#email-docs-body");
  const changeBody = document.querySelector("#email-change-body");
  const changeDetail = document.querySelector("#email-change-detail");
  const docs = Array.isArray(email.docs) ? email.docs : [];
  // El expediente documental manda: el servidor deriva un `detalle` con los
  // archivos enviados, pero ese texto no convierte el aviso en un cambio de
  // datos. Solo un aviso sin documentos muestra el panel de cambios.
  const hasDocs = docs.length > 0;
  if (docsBody) docsBody.hidden = !hasDocs;
  if (changeBody) changeBody.hidden = hasDocs || !email.detalle;
  if (changeDetail) changeDetail.textContent = hasDocs ? "" : email.detalle || "";
  const body = document.querySelector("#email-docs-table-body");
  body.replaceChildren();
  for (const doc of docs) {
    const row = document.createElement("tr");
    for (const value of [doc.title, doc.fileName, doc.validation, doc.legibility]) {
      const cell = document.createElement("td");
      cell.textContent = value || "";
      row.append(cell);
    }
    body.append(row);
  }
  emailMailtoLink.href = `mailto:${encodeURIComponent(state.settings.emailContacto || "")}?subject=${encodeURIComponent(email.subject)}`;
  emailGotoApprovalBtn.onclick = () => {
    adminEmailDialog.close();
    notificationsDialog.close();
    if (email.feeReceiptId)
      window.dispatchEvent(new CustomEvent("fees:receipt", { detail: { id: email.feeReceiptId } }));
    else openOwnerDetail(email.ownerId);
  };
  emailGotoApprovalBtn.hidden = !email.feeReceiptId && !email.ownerId;
  emailGotoApprovalBtn.textContent = email.feeReceiptId
    ? "Ver recibo de cuota"
    : "Ir al expediente";
  const deleteButton = document.querySelector("#delete-admin-email-btn");
  if (deleteButton) {
    deleteButton.hidden = !hasPermission("admin_notification:delete");
    deleteButton.disabled = false;
    deleteButton.onclick = () => deleteAdminEmail(email.id);
  }
  // Se abre primero y se marca leído después: si el PATCH falla, el aviso sigue
  // abierto y continúa sin leer en el buzón.
  if (!adminEmailDialog.open) adminEmailDialog.showModal();
  if (email.read) return;
  try {
    await api.markAdminEmailRead(id);
    email.read = true;
    updateInboxBadge();
  } catch (error) {
    toast(error.message);
  }
}
async function deleteAdminEmail(id) {
  const email = state.adminEmails.find((e) => e.id === id);
  if (!email || !hasPermission("admin_notification:delete")) return;
  if (!window.confirm("¿Eliminar esta notificación del buzón del administrador?")) return;
  try {
    await api.deleteAdminEmail(id);
    const index = state.adminEmails.findIndex((e) => e.id === id);
    if (index >= 0) state.adminEmails.splice(index, 1);
    if (adminEmailDialog.open) adminEmailDialog.close();
    updateInboxBadge();
    toast("Notificación eliminada.");
  } catch (error) {
    toast(error.message);
  }
}
if (topbarInboxBtn)
  topbarInboxBtn.addEventListener("click", () => {
    const available = ["admin", "owner"].filter(canOpenInbox);
    if (!available.length) return;
    openNotifications(available.includes(activeInboxTab) ? activeInboxTab : available[0]);
  });
closeNotificationsDialog?.addEventListener("click", () => notificationsDialog.close());
notificationTabButtons.forEach((button) =>
  button.addEventListener("click", () => setInboxTab(button.dataset.notificationTab)),
);
notificationsTabs?.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const available = notificationTabButtons.filter((button) => !button.hidden);
  if (available.length < 2) return;
  event.preventDefault();
  const current = Math.max(
    0,
    available.findIndex((button) => button.dataset.notificationTab === activeInboxTab),
  );
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? available.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + available.length) % available.length;
  setInboxTab(available[next].dataset.notificationTab);
  available[next].focus();
});
for (const kind of ["admin", "owner"]) {
  const render = kind === "admin" ? renderAdminInbox : renderOwnerInbox;
  document.querySelectorAll(`[data-${kind}-inbox-filter]`).forEach((button) =>
    button.addEventListener("click", () => {
      inboxViews[kind].filter = button.dataset[`${kind}InboxFilter`];
      render();
    }),
  );
  document.querySelector(`#${kind}-inbox-search`).addEventListener("input", (event) => {
    inboxViews[kind].search = event.target.value;
    render();
  });
}
for (const id of ["#close-admin-email-dialog", "#close-admin-email-btn"])
  document.querySelector(id)?.addEventListener("click", () => adminEmailDialog.close());
markAllOwnerNotifsReadBtn?.addEventListener("click", async () => {
  if (ownerBulkBusy || ownerReadPending.size) return;
  if (!requirePermission("owner_notification:read")) return;
  const pending = ownerVisibleNotifications().filter((n) => !n.read);
  if (!pending.length) return;
  const ownerIds = [...new Set(pending.map((n) => n.ownerId))];
  ownerBulkBusy = true;
  setOwnerFeedback("");
  renderOwnerInbox();
  let marked = 0,
    failure = null;
  try {
    for (const ownerId of ownerIds) {
      try {
        await api.markAllOwnerNotificationsRead(ownerId);
        const markedIds = new Set(pending.filter((n) => n.ownerId === ownerId).map((n) => n.id));
        state.ownerNotifications.forEach((n) => {
          if (markedIds.has(n.id)) n.read = true;
        });
        marked += markedIds.size;
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
    setOwnerFeedback(
      `${marked} ${marked === 1 ? "aviso marcado como leído" : "avisos marcados como leídos"}.`,
    );
  } catch (error) {
    const partial = marked ? ` Se marcaron ${marked} de ${pending.length}.` : "";
    setOwnerFeedback(`${error.message}${partial}`, true);
  } finally {
    ownerBulkBusy = false;
    updateOwnerInboxBadge();
    if (
      notificationsDialog?.open &&
      activeInboxTab === "owner" &&
      markAllOwnerNotifsReadBtn.disabled
    )
      document.querySelector('[data-owner-inbox-filter][aria-pressed="true"]').focus();
  }
});
markAllAdminNotifsReadBtn?.addEventListener("click", async () => {
  if (adminBulkBusy) return;
  if (!requirePermission("admin_notification:read")) return;
  const pending = state.adminEmails.filter((n) => !n.read);
  if (!pending.length) return;
  adminBulkBusy = true;
  renderAdminInbox();
  try {
    await api.markAllAdminEmailsRead();
    for (const notification of pending) notification.read = true;
    toast(
      `${pending.length} ${pending.length === 1 ? "aviso marcado como leído" : "avisos marcados como leídos"}.`,
    );
  } catch (error) {
    toast(error.message);
  } finally {
    adminBulkBusy = false;
    updateInboxBadge();
    if (
      notificationsDialog?.open &&
      activeInboxTab === "admin" &&
      markAllAdminNotifsReadBtn.disabled
    )
      document.querySelector('[data-admin-inbox-filter][aria-pressed="true"]').focus();
  }
});
