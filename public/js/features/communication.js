import { createExportDropdown } from "../export-client.js";
import { api } from "../api.js";
import { state, hasPermission } from "../state.js";
import { escapeHtml as h, sanitizeHtml } from "../html.js";
import { createRichText } from "../rich-text.js";
import { coefficientCensus, coefficientCensusText } from "../coefficient-census.js";
import { toast, fieldLabel, mensajeDeValidez, validateDocumentFiles } from "../utils.js";
import { mountMeetingElections } from "./meeting-elections.js";
import { noticeDate, NOTICE_TIME_ZONE } from "./meeting-notice-rules.js";
import {
  bindMeetingNoticeCallout,
  bindMeetingNoticeEditor,
  meetingNoticeCallout,
  meetingNoticeEditorFields,
} from "./meeting-notice-ui.js";
import { bindMeetingVotes, meetingVoteView } from "./meeting-votes.js";

const request = api.communication;
const $ = (selector) => document.querySelector(selector);
const types = { notice: "Aviso", event: "Evento", meeting: "Reunión" };
const phases = {
  draft: "Borrador",
  scheduled: "Programado",
  upcoming: "Próximo",
  active: "Vigente",
  finished: "Finalizado",
  archived: "Archivado",
  cancelled: "Cancelado",
};
const audienceLabels = {
  all: "Toda la comunidad",
  owners: "Propietarios",
  tenants: "Inquilinos",
  selected: "Personas o inmuebles seleccionados",
};
const date = (value) =>
  value
    ? new Date(value).toLocaleString("es-ES", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "Sin fecha";
const local = (value) => {
  if (!value) return "";
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const iso = (value) => (value ? new Date(value).toISOString() : "");
const EYE_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EDIT_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
const UPLOAD_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
const TRASH_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
const PLUS_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
const CASCADE_BACK_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5m7 7-7-7 7-7"/></svg>';
const CASCADE_NEXT_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>';
const SEND_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>';
const CLOSE_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const REPORT_BUILDER_ICON =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>';
let metadata = null,
  posts = [],
  view = "board",
  loading = null,
  session = null;
let postsLoadedAt = null;
let sessionGeneration = 0;
const readLocally = new Map();
export function getCommunicationSnapshot() {
  return session === state.currentUserId && postsLoadedAt
    ? { posts: [...posts], loadedAt: postsLoadedAt }
    : null;
}
export function openCommunicationPost(id) {
  return openPost(id);
}
export async function openCommunicationComposer(defaults = null) {
  await refreshCommunication();
  if (metadata?.communities.some((c) => c.canManage)) openEditor(null, defaults);
}
let detailTab = "publication",
  editorPost = null,
  editorStep = 0,
  editorSnapshot = "";
let month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
const dialog = document.createElement("dialog");
dialog.id = "comm-dialog";
dialog.className = "comm-dialog";
dialog.setAttribute("aria-labelledby", "comm-dialog-title");
document.body.append(dialog);
// Pila de vistas del diálogo: cerrar una vista interna vuelve a la anterior.
let dialogStack = [];
const COMM_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
function showDialog(title, body) {
  // Abrir desde la página inicia una vista raíz.
  if (!dialog.open) dialogStack = [];
  dialog.innerHTML = `<div class="comm-dialog-header"><h2 id="comm-dialog-title">${h(title)}</h2><button type="button" class="icon-action-btn btn-cancel btn-lg" data-comm-close aria-label="Cerrar diálogo" title="Cerrar"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div><div class="comm-dialog-body">${body}</div><p class="comm-error" id="comm-error" role="alert"></p>`;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector("[data-comm-close]").focus();
}
function closeDialog() {
  if (
    editorSnapshot &&
    JSON.stringify(editorData()) !== editorSnapshot &&
    !window.confirm("Tienes cambios sin guardar. ¿Quieres descartarlos?")
  )
    return;
  editorSnapshot = "";
  editorPost = null;
  const previous = dialogStack.pop();
  if (previous) {
    previous();
    return;
  }
  dialog.close();
}
dialog.addEventListener("cancel", (e) => {
  // El «cancel» del selector de archivos burbujea hasta el diálogo: se ignora.
  if (e.target !== dialog) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  closeDialog();
});
dialog.addEventListener("click", (e) => {
  if (e.target.closest("[data-comm-close]")) closeDialog();
});
async function action(fn, button) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  const output = $("#comm-error");
  if (output) output.textContent = "";
  try {
    await fn();
  } catch (error) {
    if ($("#comm-error") && dialog.open) $("#comm-error").textContent = error.message;
    else toast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}
function updateBadge() {
  const count = posts.filter(
    (p) => p.recipient && !p.recipient.readAt && !["draft", "scheduled"].includes(p.phase),
  ).length;
  for (const el of document.querySelectorAll("[data-comm-unread],#communication-unread")) {
    el.textContent = count > 99 ? "99+" : String(count);
    el.hidden = count === 0;
  }
  const link = $("#comm-inbox-link");
  link.setAttribute(
    "aria-label",
    count
      ? `Comunicaciones de la comunidad: ${count} sin leer`
      : "Comunicaciones de la comunidad: todo leído",
  );
  window.dispatchEvent(new Event("communications:updated"));
}
function syncCommunicationSession() {
  if (session === state.currentUserId) return;
  sessionGeneration++;
  session = state.currentUserId;
  metadata = null;
  posts = [];
  postsLoadedAt = null;
  loading = null;
  readLocally.clear();
  $("#comm-content").querySelector("[data-agreement-catalogue]")?.remove();
  if (dialog.open) {
    dialogStack = [];
    editorSnapshot = "";
    editorPost = null;
    dialog.close();
  }
  updateBadge();
}
export async function refreshCommunication() {
  syncCommunicationSession();
  if (!state.currentUserId) return;
  if (loading) return loading;
  const id = state.currentUserId,
    generation = sessionGeneration;
  const pending = Promise.all([request("/metadata"), request("/posts")])
    .then(([meta, result]) => {
      if (state.currentUserId !== id || generation !== sessionGeneration) return;
      metadata = meta;
      posts = result.map((post) =>
        post.recipient && readLocally.has(post.id)
          ? {
              ...post,
              recipient: {
                ...post.recipient,
                readAt: post.recipient.readAt || readLocally.get(post.id),
              },
            }
          : post,
      );
      postsLoadedAt = new Date().toISOString();
      updateBadge();
      $("#comm-new").hidden = !meta.communities.some((c) => c.canManage);
      const select = $("#comm-community"),
        selected = select.value;
      select.innerHTML = `<option value="">Todas mis comunidades</option>${meta.communities.map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join("")}`;
      select.value = selected;
      draw();
    })
    .finally(() => {
      if (loading === pending) loading = null;
    });
  loading = pending;
  return pending;
}
export function renderCommunication() {
  syncCommunicationSession();
  if (!metadata) $("#comm-status").textContent = "Cargando publicaciones…";
  refreshCommunication().catch((error) => {
    $("#comm-status").textContent = error.message;
  });
}
setInterval(() => {
  if (state.currentUserId && !document.hidden) refreshCommunication().catch(() => {});
}, 30000);
window.addEventListener("focus", () => {
  if (state.currentUserId) refreshCommunication().catch(() => {});
});
function filtered() {
  const community = $("#comm-community").value,
    type = $("#comm-type").value,
    status = $("#comm-filter").value,
    search = $("#comm-search").value.trim().toLocaleLowerCase();
  return posts
    .filter(
      (p) =>
        (!community || p.communityId === community) &&
        (!type || p.type === type) &&
        (view !== "meetings" || p.type === "meeting") &&
        (!search || `${p.title} ${p.body}`.toLocaleLowerCase().includes(search)) &&
        (status === "all" ||
          (status === "current" && ["active", "upcoming"].includes(p.phase)) ||
          (status === "unread" && p.recipient && !p.recipient.readAt) ||
          status === p.phase),
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || Date.parse(b.publishAt) - Date.parse(a.publishAt),
    );
}
function card(p) {
  return `<article class="comm-card ${p.priority === "urgent" ? "comm-urgent" : ""}"><div class="comm-card-meta"><span>${h(types[p.type])}${p.poll ? ` · ${p.poll.type === "vote" ? "Votación" : "Encuesta"}` : ""}</span><span class="comm-tag">${h(phases[p.phase])}</span>${p.pinned ? '<span class="comm-tag">Fijado</span>' : ""}${p.recipient && !p.recipient.readAt ? '<span class="comm-tag comm-new-tag">Sin leer</span>' : ""}</div><h2><button type="button" class="comm-title-button" data-open-post="${h(p.id)}">${h(p.title)}</button></h2><p class="comm-muted">${h(p.communityName)} · ${h(date(p.startsAt || p.publishAt))}</p><p class="comm-excerpt">${h(p.body.slice(0, 220))}${p.body.length > 220 ? "…" : ""}</p><div class="comm-card-footer"><span>${p.priority === "urgent" ? "Urgente" : p.priority === "important" ? "Importante" : h(audienceLabels[p.audience.mode])}</span><button type="button" class="icon-action-btn btn-info" data-open-post="${h(p.id)}" aria-label="Ver publicación" title="Ver publicación">${EYE_ICON}</button></div></article>`;
}
function draw() {
  if (!metadata) return;
  const content = $("#comm-content");
  $("#comm-community").closest(".comm-filters").hidden = view === "agreements";
  if (view === "agreements") {
    $("#comm-status").textContent = "";
    if (!content.querySelector("[data-agreement-catalogue]")) {
      content.innerHTML = "<section data-agreement-catalogue>Cargando acuerdos…</section>";
      const host = content.firstElementChild;
      const user = state.currentUserId;
      const generation = sessionGeneration;
      const isCurrent = () => state.currentUserId === user && sessionGeneration === generation;
      void import("./meeting-agreements.js")
        .then(({ mountAgreementCatalogue }) =>
          mountAgreementCatalogue(host, {
            request,
            openMeeting: (id) => openPost(id, "agreements"),
            isCurrent,
          }),
        )
        .catch((error) => {
          if (isCurrent()) host.textContent = error.message;
        });
    }
    return;
  }
  const list = filtered();
  const exportHost = $("#comm-toolbar-actions");
  exportHost?.querySelector(".table-export-wrap")?.remove();
  const exportControl = createExportDropdown({
    tableId: "communications",
    getView: () => ({
      itemIds: filtered().map((p) => p.id),
      columns: null,
      filters: {
        query: $("#comm-search").value,
        view: JSON.stringify({
          comunidad: $("#comm-community").value,
          tipo: $("#comm-type").value,
          estado: $("#comm-filter").value,
          vista: view,
        }),
      },
    }),
  });
  if (exportControl) exportHost?.insertBefore(exportControl, $("#comm-new"));
  $("#comm-status").textContent =
    `${list.length} ${list.length === 1 ? "publicación" : "publicaciones"} · Los horarios se muestran en tu zona local.`;
  $("#comm-content").innerHTML =
    view === "calendar"
      ? calendar(list)
      : list.length
        ? `<div class="comm-board">${list.map(card).join("")}</div>`
        : `<div class="comm-empty"><h2>${metadata.communities.length ? "No hay publicaciones con estos filtros" : "Todavía no tienes una comunidad vinculada"}</h2><p>${metadata.communities.length ? "Puedes cambiar los filtros para consultar el histórico, los borradores o las publicaciones programadas." : "Pedile a un administrador que vincule tu cuenta con tu perfil de propietario o inquilino."}</p></div>`;
}
function calendar(list) {
  const first = new Date(month),
    start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const cells = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const dayPosts = list.filter(
      (p) => p.startsAt && new Date(p.startsAt).toDateString() === d.toDateString(),
    );
    return `<div class="comm-calendar-day ${d.getMonth() !== month.getMonth() ? "comm-other-month" : ""}"><span>${d.getDate()}</span>${dayPosts.map((p) => `<button type="button" data-open-post="${h(p.id)}">${h(new Date(p.startsAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }))} ${h(p.title)}</button>`).join("")}</div>`;
  });
  const agenda = list
    .filter(
      (p) =>
        p.startsAt &&
        new Date(p.startsAt).getMonth() === month.getMonth() &&
        new Date(p.startsAt).getFullYear() === month.getFullYear(),
    )
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return `<div class="comm-month-nav"><button class="icon-action-btn btn-info" type="button" data-month="-1" aria-label="Mes anterior" title="Mes anterior"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5m7 7-7-7 7-7"/></svg></button><h2>${h(month.toLocaleDateString("es-ES", { month: "long", year: "numeric" }))}</h2><button class="icon-action-btn btn-info" type="button" data-month="1" aria-label="Mes siguiente" title="Mes siguiente"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"/></svg></button></div><div class="comm-calendar">${["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map((d) => `<strong>${d}</strong>`).join("")}${cells.join("")}</div><h3>Agenda del mes</h3>${agenda.length ? agenda.map((p) => `<p><button class="comm-title-button" type="button" data-open-post="${h(p.id)}">${h(date(p.startsAt))} · ${h(p.title)}</button></p>`).join("") : '<p class="comm-muted">No hay eventos o reuniones en este mes con los filtros elegidos.</p>'}`;
}
for (const id of ["comm-community", "comm-type", "comm-filter"])
  $(`#${id}`).addEventListener("change", draw);
$("#comm-search").addEventListener("input", draw);
$("#comm-tabs").addEventListener("click", (e) => {
  const button = e.target.closest("[data-comm-view]");
  if (!button) return;
  view = button.dataset.commView;
  $("#comm-tabs")
    .querySelectorAll("[role=tab]")
    .forEach((el) => el.setAttribute("aria-selected", String(el === button)));
  draw();
});
$("#comm-content").addEventListener("click", (e) => {
  const open = e.target.closest("[data-open-post]");
  if (open) action(() => openPost(open.dataset.openPost), open);
  const move = e.target.closest("[data-month]");
  if (move) {
    month = new Date(month.getFullYear(), month.getMonth() + Number(move.dataset.month), 1);
    draw();
  }
});
$("#comm-refresh").addEventListener("click", (e) => action(refreshCommunication, e.currentTarget));
$("#comm-new").addEventListener("click", () => openEditor());
function showInbox() {
  const notifications = posts
    .filter((p) => p.recipient && !["draft", "scheduled"].includes(p.phase))
    .sort(
      (a, b) =>
        Number(!!a.recipient.readAt) - Number(!!b.recipient.readAt) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  showDialog(
    "Comunicaciones de la comunidad",
    `<p class="comm-muted">Avisos generales, eventos y reuniones dirigidos a tu cuenta. Los avisos sobre documentación y cuotas están en Mis notificaciones. Las publicaciones sin leer aparecen primero.</p><div class="comm-inbox-actions"><button type="button" class="icon-action-btn btn-info btn-lg" id="comm-inbox-refresh" aria-label="Actualizar comunicaciones" title="Actualizar comunicaciones"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button><button type="button" class="icon-action-btn btn-save btn-lg" id="comm-inbox-read-all" aria-label="Marcar todas las comunicaciones como leídas" title="Marcar todas las comunicaciones como leídas" ${notifications.some((p) => !p.recipient.readAt) ? "" : "disabled"}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12 4 4L20 4"/><path d="m4 19 4 3L20 10"/></svg></button><button type="button" class="icon-action-btn btn-info btn-lg" id="comm-inbox-board" aria-label="Abrir tablón de la comunidad" title="Abrir tablón de la comunidad">${COMM_ICON}</button></div>${notifications.length ? `<div class="comm-inbox-list">${notifications.map((p) => `<button type="button" data-inbox-post="${h(p.id)}"><strong>${h(p.title)}</strong><span>${h(p.communityName)} · ${h(date(p.updatedAt))}${!p.recipient.readAt ? " · Sin leer" : ""}</span></button>`).join("")}</div>` : "<p>No tienes comunicaciones recibidas todavía.</p>"}`,
  );
  dialog.querySelectorAll("[data-inbox-post]").forEach((button) =>
    button.addEventListener("click", () =>
      action(async () => {
        dialogStack.push(showInbox);
        await openPost(button.dataset.inboxPost);
      }, button),
    ),
  );
  const inboxExport = createExportDropdown({
    tableId: "communications",
    getView: () => ({ itemIds: notifications.map((p) => p.id), columns: null, filters: {} }),
  });
  if (inboxExport) dialog.querySelector(".comm-inbox-actions").append(inboxExport);
  $("#comm-inbox-refresh").addEventListener("click", (e) =>
    action(async () => {
      await refreshCommunication();
      showInbox();
    }, e.currentTarget),
  );
  $("#comm-inbox-read-all").addEventListener("click", (e) =>
    action(async () => {
      const id = state.currentUserId,
        generation = sessionGeneration;
      const affected = notifications.filter((p) => !p.recipient.readAt).map((p) => p.id);
      const result = await request("/inbox/read-all", "POST", {});
      if (state.currentUserId !== id || generation !== sessionGeneration) return;
      for (const postId of new Set([...affected, ...(result.postIds || [])])) {
        readLocally.set(postId, result.readAt);
        const post = posts.find((p) => p.id === postId);
        if (post?.recipient) post.recipient.readAt = result.readAt;
      }
      updateBadge();
      draw();
      showInbox();
    }, e.currentTarget),
  );
  $("#comm-inbox-board").addEventListener("click", () => {
    dialogStack = [];
    dialog.close();
    // Cerrar el buzón deja al usuario en el tablón.
    window.location.hash = "#comunicacion";
  });
}
$("#comm-inbox-link").addEventListener("click", (e) => {
  e.preventDefault();
  action(async () => {
    const userId = state.currentUserId;
    await refreshCommunication();
    if (!userId || state.currentUserId !== userId) return;
    editorSnapshot = "";
    dialogStack = [];
    showInbox();
  });
});
document.addEventListener("keydown", (e) => {
  const tabs = e.target.closest(".comm-tabs");
  if (!tabs || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const buttons = [...tabs.querySelectorAll('[role="tab"]')];
  const index = buttons.indexOf(e.target);
  if (index < 0) return;
  e.preventDefault();
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? buttons.length - 1
        : (index + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].click();
  buttons[next].focus();
});

function input(name, label, value = "", type = "text", extra = "", labelClass = "") {
  // Los campos sin «required» se anuncian como opcionales.
  const marcado = /\brequired\b/.test(extra) ? label : `${label} (opcional)`;
  return `<label${labelClass ? ` class="${labelClass}"` : ""}>${h(marcado)}<input name="${name}" type="${type}" value="${h(value)}" ${extra}></label>`;
}
function check(name, label, value = false) {
  return `<label class="comm-check"><input name="${name}" type="checkbox" ${value ? "checked" : ""}>${h(label)}</label>`;
}
function options(items, selected) {
  return items
    .map(
      ([id, label]) =>
        `<option value="${h(id)}" ${id === selected ? "selected" : ""}>${h(label)}</option>`,
    )
    .join("");
}
function taskRow(t = {}) {
  return `<div class="comm-task-row">${input("taskTitle", "Acuerdo o tarea", t.title || "", "text", 'maxlength="300"')}${input("taskResponsible", "Responsable", t.responsible || "", "text", 'maxlength="180"')}${input("taskDue", "Vencimiento", local(t.dueAt), "datetime-local")}${check("taskDone", "Realizada", t.done)}<button type="button" class="icon-action-btn btn-delete" data-remove-task aria-label="Quitar acuerdo o tarea" title="Quitar acuerdo o tarea">${TRASH_ICON}</button></div>`;
}
function openEditor(post = null, defaults = null) {
  editorPost = post;
  editorStep = 0;
  editorSnapshot = "";
  const manageable = metadata.communities.filter((c) => c.canManage);
  const preferredCommunityId =
    post?.communityId || defaults?.communityId || $("#comm-community").value;
  // El filtro puede apuntar a una comunidad solo de lectura: el editor solo
  // puede publicar en una comunidad gestionable.
  const communityId =
    manageable.find((c) => c.id === preferredCommunityId)?.id || manageable[0]?.id;
  const initialAudience = post?.audience || {
    mode: defaults?.audienceMode || "all",
    ownerIds: [],
    tenantIds: [],
    propertyIds: defaults?.propertyIds || [],
    includeResidents: defaults?.includeResidents === true,
  };
  const association =
    metadata.communities.find((c) => c.id === communityId)?.regimen === "asociacion";
  const notice = post?.meeting?.notice;
  const initialKind = post?.meeting?.kind || (notice ? "junta" : "informativa");
  const ownerTerm = association ? "Socios" : "Propietarios";
  const audienceOptions = Object.entries(audienceLabels).map(([value, label]) => [
    value,
    value === "owners" ? ownerTerm : label,
  ]);
  showDialog(
    post ? "Editar publicación" : "Nueva publicación",
    `<form id="comm-editor" novalidate><ol class="comm-steps"><li data-step-label="0">1. Contenido</li><li data-step-label="1">2. Destinatarios</li><li data-step-label="2">3. Revisar y publicar</li></ol>
    <div data-editor-step="0"><div class="comm-form-grid"><label>Comunidad<select name="communityId" ${post ? "disabled" : ""}>${options(
      manageable.map((c) => [c.id, c.name]),
      communityId,
    )}</select></label><label>Tipo<select name="type">${options(Object.entries(types), post?.type || "notice")}</select></label>${input("title", "Título *", post?.title || defaults?.title || "", "text", 'required maxlength="180"')}<label>Prioridad<select name="priority">${options(
      [
        ["normal", "Normal"],
        ["important", "Importante"],
        ["urgent", "Urgente"],
      ],
      post?.priority || "normal",
    )}</select></label></div><label>Contenido *<textarea name="body" required maxlength="20000" rows="5">${h(post?.body || "")}</textarea></label><div class="comm-form-grid">${input("publishAt", "Publicar a partir de *", local(post?.publishAt || new Date().toISOString()), "datetime-local", "required")}${input("startsAt", "Inicio del evento o reunión", local(post?.startsAt), "datetime-local", "", "comm-event-field")}${input("endsAt", "Fin del evento o reunión", local(post?.endsAt), "datetime-local", "", "comm-event-field")}${input("archiveAt", "Archivar a partir de", local(post?.archiveAt), "datetime-local")}${input("reminderMinutes", "Recordatorio: minutos antes del inicio", post?.reminderMinutes || 0, "number", 'min="0" max="43200"', "comm-event-field")}</div><p class="comm-muted" id="comm-dates-hint"></p><div class="comm-actions">${check("pinned", "Fijar en el tablón", post?.pinned)}${check("commentsEnabled", "Permitir comentarios", post?.commentsEnabled ?? true)}${check("receiptRequired", "Solicitar confirmación de recepción", post?.receiptRequired)}</div>
    <fieldset id="comm-meeting-fields"><legend>Datos de la reunión</legend><div class="comm-form-grid"><label class="full">Tipo de reunión<select name="meetingKind">${options(
      [
        ["informativa", "Reunión informativa (sin convocatoria formal)"],
        ["junta", "Junta (convocatoria formal obligatoria)"],
      ],
      initialKind,
    )}</select></label>${input("meetingLocation", "Lugar", post?.meeting?.location || "")}${input("meetingUrl", "Enlace de videollamada HTTPS", post?.meeting?.url || "", "url")}</div><label>Orden del día *<textarea name="meetingAgenda" rows="4" maxlength="10000">${h(post?.meeting?.agenda || "")}</textarea></label><div id="comm-meeting-notice-editor"></div>    <h3>Acuerdos y tareas</h3><div id="comm-tasks">${(post?.meeting?.tasks || []).map(taskRow).join("")}</div><button type="button" class="icon-action-btn btn-add btn-lg" id="comm-add-task" aria-label="Agregar acuerdo o tarea" title="Agregar acuerdo o tarea">${PLUS_ICON}</button><p class="comm-muted">El acta y los adjuntos se suben desde el detalle después de guardar.</p></fieldset>
    <fieldset><legend>Participación</legend>${check("hasPoll", "Incluir una encuesta o votación", !!post?.poll)}<div id="comm-poll-fields"><div class="comm-form-grid"><label>Tipo de consulta<select name="pollType">${options(
      [
        ["survey", "Encuesta"],
        ["vote", "Votación"],
      ],
      post?.poll?.type || "survey",
    )}</select></label><label>Quién puede responder<select name="pollElectorate">${options(
      [
        ["recipients", "Todos los destinatarios"],
        ["owners", association ? "Solo socios destinatarios" : "Solo propietarios destinatarios"],
      ],
      post?.poll?.electorate || "recipients",
    )}</select></label></div>${input("pollQuestion", "Pregunta *", post?.poll?.question || "", "text", 'required maxlength="500"')}<label>Opciones (una por línea, entre 2 y 12) *<textarea name="pollOptions" rows="4" required>${h(post?.poll?.options.join("\n") || "")}</textarea></label>${input("pollClosesAt", "Cierre de la consulta *", local(post?.poll?.closesAt), "datetime-local", "required")}<div class="comm-actions">${check("pollMultiple", "Permitir varias opciones", post?.poll?.multiple)}${check("pollResultsLive", "Mostrar resultados antes del cierre", post?.poll?.resultsLive)}${check("pollClosed", "Cerrar manualmente la consulta", post?.poll?.closed)}</div><p class="comm-muted">La regla de voto se congela al crear la consulta según el régimen de la comunidad; las encuestas informativas cuentan una respuesta por cuenta. Los resultados no muestran la identidad de quienes votaron. La pregunta, las opciones y la regla quedan fijadas al publicar. En asociaciones, «socios» se refiere al censo isMember y sus derechos estatutarios.</p><p class="comm-warning" id="comm-poll-census-warning" role="status" hidden></p></div></fieldset></div>
    <div data-editor-step="1" hidden><label>Destinatarios<select name="audienceMode">${options(audienceOptions, initialAudience.mode)}</select></label><div id="comm-audience-selectors"></div><fieldset><legend>Canales de aviso</legend><p>El aviso dentro de la app siempre está incluido.</p><div class="comm-actions" id="comm-channels"></div><p class="comm-muted">Los canales externos requieren proveedor habilitado y consentimiento del destinatario en «Mis canales».</p></fieldset></div>
    <div data-editor-step="2" hidden><div id="comm-preview" aria-live="polite"></div><p class="comm-warning" data-notice-timing-warning aria-live="polite" hidden></p><label>Estado al guardar<select name="status">${options([["draft", "Guardar borrador"], ["published", "Publicar o programar"], ...(post && post.status !== "draft" ? [["cancelled", "Cancelar publicación"]] : [])], post?.status || "draft")}</select></label><p class="comm-muted">Las fechas futuras quedan programadas. Los envíos se procesan mientras el servidor está encendido.</p></div>
    <div class="comm-dialog-footer"><button type="button" class="icon-action-btn btn-info btn-lg" id="comm-prev" aria-label="Anterior" title="Anterior">${CASCADE_BACK_ICON}</button><button type="button" class="icon-action-btn btn-save btn-lg" id="comm-next" aria-label="Siguiente" title="Siguiente">${CASCADE_NEXT_ICON}</button><button type="submit" class="primary-button" id="comm-save" hidden>Guardar publicación</button></div></form>`,
  );
  const form = $("#comm-editor");
  form.addEventListener("input", (event) => {
    const control = event.target;
    if (!control.matches?.("input, textarea, select")) return;
    control.removeAttribute("aria-invalid");
    control.closest("label")?.classList.remove("field-error");
    if ($("#comm-error")) $("#comm-error").textContent = "";
  });
  form.elements.communityId.addEventListener("change", () => {
    syncCommunityTerms();
    audienceSelectors();
  });
  form.elements.audienceMode.addEventListener("change", toggleEditorFields);
  for (const name of ["type", "hasPoll"])
    form.elements[name].addEventListener("change", toggleEditorFields);
  form.elements.hasPoll.addEventListener("change", syncPollCensusWarning);
  form.elements.pollElectorate.addEventListener("change", syncPollCensusWarning);
  form.elements.pollType.addEventListener("change", () => {
    if (!post)
      form.elements.pollElectorate.value =
        form.elements.pollType.value === "vote" ? "owners" : "recipients";
    syncPollCensusWarning();
  });
  $("#comm-add-task").addEventListener("click", () =>
    $("#comm-tasks").insertAdjacentHTML("beforeend", taskRow()),
  );
  $("#comm-tasks").addEventListener("click", (e) =>
    e.target.closest("[data-remove-task]")?.closest(".comm-task-row").remove(),
  );
  audienceSelectors(initialAudience);
  renderChannels(post?.channels || []);
  $("#comm-audience-selectors").addEventListener("input", (event) => {
    const search = event.target.closest?.("[data-audience-search]");
    if (search) filterAudienceList(search);
  });
  syncCommunityTerms();
  if (post?.distributed) {
    form.elements.status.querySelector('option[value="draft"]').remove();
    for (const name of [
      "type",
      "publishAt",
      "audienceMode",
      "hasPoll",
      "pollType",
      "pollElectorate",
      "pollQuestion",
      "pollOptions",
      "pollClosesAt",
      "pollMultiple",
      "pollResultsLive",
    ])
      form.elements[name].disabled = true;
    form.querySelectorAll("[data-audience-list] input").forEach((el) => {
      el.disabled = true;
    });
    if (form.elements.audienceIncludeResidents)
      form.elements.audienceIncludeResidents.disabled = true;
    if (notice) {
      for (const name of [
        "title",
        "body",
        "priority",
        "startsAt",
        "endsAt",
        "archiveAt",
        "reminderMinutes",
        "pinned",
        "commentsEnabled",
        "receiptRequired",
        "meetingKind",
        "meetingLocation",
        "meetingUrl",
        "meetingAgenda",
        "channelEmail",
        "channelSms",
        "channelWhatsapp",
      ])
        form.elements[name].disabled = true;
      if (post.status === "cancelled")
        form.elements.status.querySelector('option[value="published"]').remove();
    }
    if (post?.distributed) form.elements.meetingKind.disabled = true;
  }
  const noticeEditor = $("#comm-meeting-notice-editor");
  const getNoticeCommunity = () =>
    metadata.communities.find((c) => c.id === form.elements.communityId.value);
  const mountNoticeEditor = () => {
    if (form.elements.type.value !== "meeting" || noticeEditor.firstElementChild) return;
    noticeEditor.innerHTML = meetingNoticeEditorFields({
      notice,
      community: getNoticeCommunity(),
      issued: post?.distributed,
    });
    bindMeetingNoticeEditor(form, getNoticeCommunity, { notice, issued: post?.distributed });
    syncMeetingKind();
  };
  form.elements.type.addEventListener("change", mountNoticeEditor);
  form.elements.meetingKind?.addEventListener("change", syncMeetingKind);
  mountNoticeEditor();
  syncMeetingKind();
  toggleEditorFields();
  showStep(0);
  $("#comm-prev").addEventListener("click", () => showStep(editorStep - 1));
  $("#comm-next").addEventListener("click", (e) =>
    action(async () => {
      if (!validateEditorStep()) return;
      if (editorStep === 1) {
        const preview = await request("/preview", "POST", editorData());
        renderPreview(preview);
      }
      showStep(editorStep + 1);
    }, e.currentTarget),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    action(async () => {
      if (!validateEditorStep()) return;
      const payload = editorData();
      const result = await request(
        post ? `/posts/${post.id}` : "/posts",
        post ? "PUT" : "POST",
        payload,
      );
      editorSnapshot = "";
      editorPost = null;
      // La vista del detalle reemplaza al editor: su vuelta ya no aplica.
      dialogStack.pop();
      await refreshCommunication();
      await openPost(result.id);
      toast(payload.status === "draft" ? "Borrador guardado." : "Publicación guardada.");
    }, $("#comm-save"));
  });
  editorSnapshot = JSON.stringify(editorData());
}
function syncPollCensusWarning() {
  const form = $("#comm-editor");
  const warning = $("#comm-poll-census-warning");
  if (!form || !warning) return;
  const communityId = form.elements.communityId.value;
  const community = (state.communities || []).find((c) => c.id === communityId);
  const regimen =
    community?.legalConfig?.regimen ||
    metadata?.communities?.find((c) => c.id === communityId)?.regimen;
  const unit = community?.legalConfig?.votaciones?.unidad || "coeficiente";
  const census = coefficientCensus(
    (state.properties || []).filter((property) => property.communityId === communityId),
  );
  const applies =
    form.elements.hasPoll.checked &&
    form.elements.pollType.value === "vote" &&
    form.elements.pollElectorate.value === "owners" &&
    regimen !== "asociacion" &&
    unit === "coeficiente" &&
    !census.complete;
  warning.hidden = !applies;
  warning.textContent = applies
    ? `${coefficientCensusText(census)}. La votación por coeficiente no se podrá crear hasta que los coeficientes sumen 100 %.`
    : "";
}
function syncCommunityTerms() {
  const form = $("#comm-editor");
  if (!form) return;
  syncPollCensusWarning();
  const association =
    metadata.communities.find((c) => c.id === form.elements.communityId.value)?.regimen ===
    "asociacion";
  const electorate = form.elements.pollElectorate?.querySelector('option[value="owners"]');
  if (electorate)
    electorate.textContent = association
      ? "Solo socios destinatarios"
      : "Solo propietarios destinatarios";
  const audience = form.elements.audienceMode?.querySelector('option[value="owners"]');
  if (audience) audience.textContent = association ? "Socios" : "Propietarios";
}
function filterAudienceList(search) {
  const fieldset = search.closest("fieldset");
  if (!fieldset) return;
  const term = search.value.trim().toLocaleLowerCase("es");
  let visible = 0;
  for (const option of fieldset.querySelectorAll(".comm-selector-list label")) {
    const match = !term || option.textContent.toLocaleLowerCase("es").includes(term);
    option.hidden = !match;
    if (match) visible += 1;
  }
  const empty = fieldset.querySelector("[data-audience-empty]");
  if (empty) empty.hidden = visible > 0;
}

function audienceSelectors(
  a = { ownerIds: [], tenantIds: [], propertyIds: [], includeResidents: false },
) {
  const selector = metadata.selectors.find(
    (s) => s.communityId === $("#comm-editor").elements.communityId.value,
  );
  $("#comm-audience-selectors").innerHTML = `<div class="comm-form-grid">${[
    [
      "ownerIds",
      metadata.communities.find((c) => c.id === $("#comm-editor").elements.communityId.value)
        ?.regimen === "asociacion"
        ? "Socios"
        : "Propietarios",
      selector?.owners || [],
    ],
    ["tenantIds", "Inquilinos", selector?.tenants || []],
    ["propertyIds", "Inmuebles (avisar a sus propietarios)", selector?.properties || []],
  ]
    .map(
      ([key, label, rows]) =>
        `<fieldset data-audience-list="${key}"><legend>${label}</legend>${rows.length ? `<label class="comm-selector-search"><span class="sr-only">Buscar ${h(label.toLowerCase())}</span><input type="search" data-audience-search="${key}" placeholder="Buscar…" autocomplete="off"></label><div class="comm-selector-list">${rows.map((r) => `<label class="comm-check"><input type="checkbox" value="${h(r.id)}" ${a[key]?.includes(r.id) ? "checked" : ""}>${h(r.name)}${r.linked === false ? " · Sin cuenta" : ""}</label>`).join("")}</div><p class="comm-muted comm-selector-empty" data-audience-empty hidden>Sin coincidencias.</p>` : '<p class="comm-muted">No hay registros.</p>'}</fieldset>`,
    )
    .join(
      "",
    )}</div><label class="comm-check"><input type="checkbox" name="audienceIncludeResidents" ${a.includeResidents ? "checked" : ""}>Incluir también a los inquilinos residentes de los inmuebles seleccionados</label>`;
  toggleEditorFields();
}
function renderChannels(postChannels = []) {
  const enabled = metadata?.enabledChannels || { email: false, sms: false, whatsapp: false };
  const container = $("#comm-channels");
  if (!container) return;
  const channels = [
    { name: "channelEmail", label: "Correo electrónico", key: "email" },
    { name: "channelSms", label: "SMS", key: "sms" },
    { name: "channelWhatsapp", label: "WhatsApp", key: "whatsapp" },
  ];
  container.innerHTML = channels
    .filter((c) => enabled[c.key])
    .map((c) => check(c.name, c.label, postChannels.includes(c.key)))
    .join("");
}
function syncMeetingKind() {
  const f = $("#comm-editor");
  if (!f || !f.elements.meetingKind) return;
  const junta = f.elements.meetingKind.value === "junta";
  const editor = $("#comm-meeting-notice-editor");
  if (editor) editor.hidden = !junta;
  const formal = f.elements.formalNotice;
  if (!formal) return;
  if (junta) {
    if (!formal.checked) formal.checked = true;
    formal.disabled = true;
    formal.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    formal.checked = false;
    formal.disabled = false;
    formal.dispatchEvent(new Event("change", { bubbles: true }));
  }
}
function toggleEditorFields() {
  const f = $("#comm-editor");
  if (!f) return;
  const meeting = f.elements.type.value === "meeting",
    event = f.elements.type.value !== "notice";
  $("#comm-meeting-fields").hidden = !meeting;
  f.querySelectorAll(".comm-event-field").forEach((field) => {
    field.hidden = !event;
  });
  f.elements.startsAt.required = event;
  f.elements.endsAt.required = event;
  f.elements.meetingAgenda.required = meeting;
  const datesHint = $("#comm-dates-hint");
  if (datesHint)
    datesHint.textContent = event
      ? "La fecha de publicación es independiente del horario del evento. Un aviso puede quedar vigente sin fecha de archivo."
      : "La fecha de publicación define cuándo aparece el aviso. Podés programar su archivo más adelante.";
  $("#comm-poll-fields").hidden = !f.elements.hasPoll.checked;
  for (const name of ["pollQuestion", "pollOptions", "pollClosesAt"])
    f.elements[name].required = f.elements.hasPoll.checked;
  $("#comm-audience-selectors").hidden = f.elements.audienceMode.value !== "selected";
  syncMeetingKind();
}
function showStep(step) {
  clearEditorValidationMarks();
  editorStep = Math.max(0, Math.min(2, step));
  dialog.querySelectorAll("[data-editor-step]").forEach((el) => {
    el.hidden = Number(el.dataset.editorStep) !== editorStep;
  });
  dialog.querySelectorAll("[data-step-label]").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.stepLabel) === editorStep);
  });
  $("#comm-prev").hidden = editorStep === 0;
  $("#comm-next").hidden = editorStep === 2;
  $("#comm-save").hidden = editorStep !== 2;
  $("#comm-error").textContent = "";
}
function clearEditorValidationMarks() {
  const form = $("#comm-editor");
  if (!form) return;
  form.querySelectorAll("label.field-error").forEach((label) => {
    label.classList.remove("field-error");
    label.querySelectorAll("[aria-invalid='true']").forEach((field) => {
      field.removeAttribute("aria-invalid");
    });
  });
  form.querySelectorAll("[aria-invalid='true']").forEach((field) => {
    field.removeAttribute("aria-invalid");
  });
}

function editorFieldFocusTarget(element) {
  if (!element) return null;
  const combo = element.closest?.(".combo-box, .searchable-select");
  const search = combo?.querySelector("input");
  if (search && !search.disabled && !search.hidden) return search;
  return element.disabled || element.hidden ? null : element;
}

function validateEditorStep() {
  clearEditorValidationMarks();
  const controls = dialog
    .querySelector(`[data-editor-step="${editorStep}"]`)
    .querySelectorAll("input,textarea,select");
  for (const el of controls) {
    if (el.disabled || el.closest("[hidden]") || el.checkValidity()) continue;
    const label = el.closest("label");
    label?.classList.add("field-error");
    el.setAttribute("aria-invalid", "true");
    const detalle = mensajeDeValidez(el);
    const message = /[.!?]$/.test(detalle) ? detalle : `${detalle}.`;
    const campo = document.querySelector("#comm-error");
    if (campo) campo.textContent = `${fieldLabel(el)}: ${message}`;
    editorFieldFocusTarget(el)?.focus();
    return false;
  }
  // Validaciones de coherencia de fechas (solo en paso 0)
  if (editorStep === 0) {
    const form = $("#comm-editor");
    if (form) {
      const now = new Date();
      now.setSeconds(0, 0);
      const nowLocal = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      const startsAt = form.elements.startsAt?.value;
      const endsAt = form.elements.endsAt?.value;
      const archiveAt = form.elements.archiveAt?.value;
      const publishAt = form.elements.publishAt?.value;
      // Publicar a partir de no puede ser en el pasado
      if (publishAt && publishAt < nowLocal) {
        const el = form.elements.publishAt;
        const label = el.closest("label");
        label?.classList.add("field-error");
        el.setAttribute("aria-invalid", "true");
        const campo = document.querySelector("#comm-error");
        if (campo) campo.textContent = "Publicar a partir de: No puede ser una fecha pasada.";
        editorFieldFocusTarget(el)?.focus();
        return false;
      }
      // Inicio del evento no puede ser en el pasado
      if (startsAt && startsAt < nowLocal) {
        const el = form.elements.startsAt;
        const label = el.closest("label");
        label?.classList.add("field-error");
        el.setAttribute("aria-invalid", "true");
        const campo = document.querySelector("#comm-error");
        if (campo)
          campo.textContent = "Inicio del evento o reunión: No puede ser una fecha pasada.";
        editorFieldFocusTarget(el)?.focus();
        return false;
      }
      // Fin del evento no puede ser anterior al inicio
      if (startsAt && endsAt && endsAt < startsAt) {
        const el = form.elements.endsAt;
        const label = el.closest("label");
        label?.classList.add("field-error");
        el.setAttribute("aria-invalid", "true");
        const campo = document.querySelector("#comm-error");
        if (campo)
          campo.textContent =
            "Fin del evento o reunión: No puede ser anterior a la fecha de inicio.";
        editorFieldFocusTarget(el)?.focus();
        return false;
      }
      // Archivar a partir de debe ser igual o posterior al fin del evento
      if (endsAt && archiveAt && archiveAt < endsAt) {
        const el = form.elements.archiveAt;
        const label = el.closest("label");
        label?.classList.add("field-error");
        el.setAttribute("aria-invalid", "true");
        const campo = document.querySelector("#comm-error");
        if (campo)
          campo.textContent = "Archivar a partir de: Debe ser igual o posterior a la fecha de fin.";
        editorFieldFocusTarget(el)?.focus();
        return false;
      }
      // Si no hay fin de evento pero hay archivado, el archivado no puede ser anterior al inicio
      if (!endsAt && startsAt && archiveAt && archiveAt < startsAt) {
        const el = form.elements.archiveAt;
        const label = el.closest("label");
        label?.classList.add("field-error");
        el.setAttribute("aria-invalid", "true");
        const campo = document.querySelector("#comm-error");
        if (campo)
          campo.textContent =
            "Archivar a partir de: Debe ser igual o posterior a la fecha de inicio.";
        editorFieldFocusTarget(el)?.focus();
        return false;
      }
    }
  }
  // Validación de destinatarios (solo en paso 1)
  if (editorStep === 1) {
    const form = $("#comm-editor");
    if (form) {
      const audienceMode = form.elements.audienceMode?.value;
      if (audienceMode === "selected") {
        const hasOwner = form.querySelector('[data-audience-list="ownerIds"] input:checked');
        const hasTenant = form.querySelector('[data-audience-list="tenantIds"] input:checked');
        const hasProperty = form.querySelector('[data-audience-list="propertyIds"] input:checked');
        if (!hasOwner && !hasTenant && !hasProperty) {
          const campo = document.querySelector("#comm-error");
          if (campo) campo.textContent = "Debe seleccionar al menos un destinatario.";
          const firstSearch = form.querySelector("[data-audience-search]");
          firstSearch?.focus();
          return false;
        }
      }
    }
  }
  return true;
}
function editorData() {
  const f = $("#comm-editor");
  if (!f) return {};
  const value = (name) => f.elements[name].value,
    checked = (name) => !!f.elements[name]?.checked;
  // Un aviso no lleva horario: aunque los campos estén ocultos, no se envían.
  const noticeType = value("type") === "notice";
  const tasks = () =>
    [...f.querySelectorAll(".comm-task-row")].map((row) => ({
      title: row.querySelector('[name="taskTitle"]').value,
      responsible: row.querySelector('[name="taskResponsible"]').value,
      dueAt: iso(row.querySelector('[name="taskDue"]').value),
      done: row.querySelector('[name="taskDone"]').checked,
    }));
  if (editorPost?.distributed && editorPost.meeting?.notice) {
    // Los datetime-local no conservan segundos ni el offset original.
    // No reconstruimos desde campos bloqueados lo que ya fue emitido.
    const { meeting, poll } = editorPost;
    const issuedFields = [
      "id",
      "version",
      "communityId",
      "type",
      "title",
      "body",
      "priority",
      "publishAt",
      "startsAt",
      "endsAt",
      "archiveAt",
      "reminderMinutes",
      "pinned",
      "commentsEnabled",
      "receiptRequired",
      "audience",
      "channels",
    ];
    return {
      ...Object.fromEntries(issuedFields.map((field) => [field, editorPost[field]])),
      status: value("status"),
      meeting: {
        kind: meeting.kind || "junta",
        location: meeting.location,
        url: meeting.url,
        agenda: meeting.agenda,
        notice: meeting.notice,
        tasks: tasks(),
      },
      poll: poll ? { ...poll, closed: checked("pollClosed") } : null,
    };
  }
  const a = { mode: value("audienceMode") };
  for (const key of ["ownerIds", "tenantIds", "propertyIds"])
    a[key] = [...f.querySelectorAll(`[data-audience-list="${key}"] input:checked`)].map(
      (el) => el.value,
    );
  a.includeResidents = a.mode === "selected" && !!f.elements.audienceIncludeResidents?.checked;
  return {
    ...(editorPost ? { id: editorPost.id, version: editorPost.version } : {}),
    communityId: value("communityId"),
    type: value("type"),
    title: value("title"),
    body: value("body"),
    priority: value("priority"),
    status: value("status"),
    publishAt: editorPost?.distributed ? editorPost.publishAt : iso(value("publishAt")),
    startsAt: noticeType ? "" : iso(value("startsAt")),
    endsAt: noticeType ? "" : iso(value("endsAt")),
    archiveAt: iso(value("archiveAt")),
    reminderMinutes: noticeType ? 0 : Number(value("reminderMinutes")),
    pinned: checked("pinned"),
    commentsEnabled: checked("commentsEnabled"),
    receiptRequired: checked("receiptRequired"),
    audience: editorPost?.distributed ? editorPost.audience : a,
    channels: [
      ...[
        checked("channelEmail") ? "email" : "",
        checked("channelSms") ? "sms" : "",
        checked("channelWhatsapp") ? "whatsapp" : "",
      ],
    ].filter(Boolean),
    meeting:
      value("type") === "meeting"
        ? {
            kind: value("meetingKind"),
            location: value("meetingLocation"),
            url: value("meetingUrl"),
            agenda: value("meetingAgenda"),
            tasks: tasks(),
            ...(f.elements.formalNotice?.checked
              ? {
                  notice: {
                    type: value("noticeType"),
                    minimumDays: Number(value("noticeMinimumDays")),
                    secondCallMinutes: Number(value("noticeSecondCallMinutes")),
                  },
                }
              : {}),
          }
        : null,
    poll: editorPost?.distributed
      ? editorPost.poll
        ? { ...editorPost.poll, closed: checked("pollClosed") }
        : null
      : checked("hasPoll")
        ? {
            type: value("pollType"),
            question: value("pollQuestion"),
            options: value("pollOptions")
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
            closesAt: iso(value("pollClosesAt")),
            electorate: value("pollElectorate"),
            multiple: checked("pollMultiple"),
            resultsLive: checked("pollResultsLive"),
            closed: checked("pollClosed"),
          }
        : null,
  };
}
function renderPreview(preview) {
  $("#comm-preview").innerHTML =
    `<h3>Revisión de destinatarios</h3><p><strong>${preview.recipients.length} cuentas</strong> recibirán el aviso dentro de la app.</p><p>${preview.recipients.map((r) => h(r.name)).join(", ") || "No hay cuentas vinculadas para esta selección."}</p>${preview.unlinked.length ? `<p class="comm-warning">${preview.unlinked.length} perfiles sin cuenta activa vinculada: ${preview.unlinked.map((r) => h(r.name)).join(", ")}. No recibirán avisos.</p>` : ""}${Object.entries(
      preview.channels,
    )
      .map(
        ([channel, c]) =>
          `<p>${h(channel)}: ${c.enabled ? `${c.optedIn} destinatarios lo habilitaron` : "proveedor desactivado; el envío externo quedará omitido"}.</p>`,
      )
      .join(
        "",
      )}${preview.excluded ? `<p class="comm-warning">${preview.excluded} cuentas se opusieron a la comunicación externa («no contactar»): reciben el aviso dentro de la app, pero no por email, SMS ni WhatsApp.</p>` : ""}`;
}

async function openPost(id, tab = "publication") {
  syncCommunicationSession();
  const userId = state.currentUserId,
    generation = sessionGeneration;
  const p = await request(`/posts/${id}`);
  if (state.currentUserId !== userId || generation !== sessionGeneration) return;
  editorSnapshot = "";
  editorPost = null;
  detailTab = tab;
  if (p.recipient && !p.recipient.readAt) {
    await request(`/posts/${id}/read`, "POST", {});
    if (state.currentUserId !== userId || generation !== sessionGeneration) return;
    p.recipient.readAt = new Date().toISOString();
    readLocally.set(id, p.recipient.readAt);
    const item = posts.find((x) => x.id === id);
    if (item?.recipient) item.recipient.readAt = p.recipient.readAt;
    updateBadge();
    draw();
  }
  const tabs = [
    ["publication", "Publicación"],
    ...(p.type === "meeting" ? [["meeting", "Reunión y acta"]] : []),
    ...(p.type === "meeting" ? [["agreements", "Acuerdos"]] : []),
    ["participation", "Participación"],
    ...(p.canManage ? [["tracking", "Seguimiento"]] : []),
  ];
  showDialog(
    p.title,
    `<div class="comm-detail-meta"><span class="comm-tag comm-tag-type">${h(types[p.type])}</span><span class="comm-tag comm-tag-phase comm-tag-phase-${p.phase}">${h(phases[p.phase])}</span><span class="comm-tag comm-tag-comunidad">${h(p.communityName)}</span>${p.canManage ? `<button type="button" class="icon-action-btn btn-edit" data-edit-post aria-label="Editar publicación" title="Editar publicación">${EDIT_ICON}</button>` : ""}${p.canDelete ? `<button type="button" class="icon-action-btn btn-delete" data-delete-post aria-label="Eliminar publicación" title="Eliminar publicación">${TRASH_ICON}</button>` : ""}</div><div class="comm-tabs" id="comm-detail-tabs" role="tablist" aria-label="Detalle de publicación">${tabs.map(([id, label]) => `<button type="button" role="tab" data-detail-tab="${id}" aria-selected="${detailTab === id}">${label}</button>`).join("")}</div>
    <div data-detail-panel="publication" ${detailTab !== "publication" ? "hidden" : ""}><p class="comm-body-text">${h(p.body)}</p><dl class="comm-detail-dates"><div><dt>Publicación</dt><dd>${h(date(p.publishAt))}</dd></div>${p.startsAt ? `<div><dt>Inicio</dt><dd>${h(date(p.startsAt))}</dd></div><div><dt>Fin</dt><dd>${h(date(p.endsAt))}</dd></div>` : ""}<div><dt>Destinatarios</dt><dd>${h(audienceLabels[p.audience.mode])}</dd></div>${p.archiveAt ? `<div><dt>Archivo</dt><dd>${h(date(p.archiveAt))}</dd></div>` : ""}</dl>${p.receiptRequired && p.recipient ? `<div class="comm-callout">${p.recipient.receiptAt ? `Confirmaste la recepción el ${h(date(p.recipient.receiptAt))}.` : '<p>Se solicita que confirmes la recepción de esta publicación.</p><button type="button" class="primary-button" data-receipt>Confirmar recepción</button>'}</div>` : ""}<h3>Documentos adjuntos</h3>${filesView(p, "attachment")}${p.canManage ? uploadForm("attachment") : ""}</div>
    ${p.type === "meeting" ? `<div data-detail-panel="meeting" ${detailTab !== "meeting" ? "hidden" : ""}>${p.meeting?.notice ? meetingNoticeCallout(p, p.canManage && hasPermission("comm:publicar", p.communityId), h) : ""}${meetingView(p)}</div>` : ""}
    ${p.type === "meeting" ? `<div data-detail-panel="agreements" ${detailTab !== "agreements" ? "hidden" : ""}></div>` : ""}
    <div data-detail-panel="participation" ${detailTab !== "participation" ? "hidden" : ""}>${participationView(p)}</div>
    ${p.canManage ? `<div data-detail-panel="tracking" ${detailTab !== "tracking" ? "hidden" : ""}>${trackingView(p)}</div>` : ""}`,
  );
  if (p.meeting?.notice) bindMeetingNoticeCallout(dialog, request, h);
  if (p.canManage) {
    const panel = dialog.querySelector('[data-detail-panel="tracking"]');
    for (const [tableId, label, ids, section] of [
      [
        "communication_receipts",
        "Exportar lecturas",
        p.recipients.map((r) => `${p.id}:${r.userId}`),
        "receipts",
      ],
      ["communication_deliveries", "Exportar envíos", p.deliveries.map((r) => r.id), "deliveries"],
      [
        "communication_history",
        "Exportar historial",
        p.history.map((r, i) => `${p.id}:${i}`),
        "history",
      ],
    ]) {
      const control = createExportDropdown({
        tableId,
        permission: "comm:export",
        getView: () => ({ itemIds: ids, columns: null, filters: {} }),
      });
      if (control) {
        control.querySelector("button").setAttribute("aria-label", label);
        // Cada exportación va en la cabecera de su sección, alineada a la derecha.
        const heading = panel.querySelector(`[data-tracking-head="${section}"]`);
        if (heading) heading.append(control);
        else panel.append(control);
      }
    }
  }
  const agreementsHost = dialog.querySelector('[data-detail-panel="agreements"]');
  const loadAgreements = () => {
    if (!agreementsHost || agreementsHost.dataset.loaded) return;
    agreementsHost.dataset.loaded = "true";
    agreementsHost.textContent = "Cargando acuerdos…";
    const isCurrent = () =>
      dialog.open && state.currentUserId === userId && generation === sessionGeneration;
    void import("./meeting-agreements.js")
      .then(({ mountMeetingAgreements }) =>
        mountMeetingAgreements(agreementsHost, { request, postId: p.id, isCurrent }),
      )
      .catch((error) => {
        delete agreementsHost.dataset.loaded;
        if (isCurrent()) agreementsHost.textContent = error.message;
      });
  };
  if (detailTab === "agreements") loadAgreements();
  const loadElections = () => {
    if (detailTab === "meeting")
      mountMeetingElections(
        dialog.querySelector('[data-detail-panel="meeting"]'),
        p,
        () => dialog.open && state.currentUserId === userId && generation === sessionGeneration,
      );
  };
  loadElections();
  $("#comm-detail-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-detail-tab]");
    if (!b) return;
    detailTab = b.dataset.detailTab;
    dialog
      .querySelectorAll("[data-detail-tab]")
      .forEach((el) => el.setAttribute("aria-selected", String(el === b)));
    dialog.querySelectorAll("[data-detail-panel]").forEach((el) => {
      el.hidden = el.dataset.detailPanel !== detailTab;
    });
    loadElections();
    if (detailTab === "agreements") loadAgreements();
  });
  dialog.querySelector("[data-edit-post]")?.addEventListener("click", () => {
    dialogStack.push(() => openPost(p.id, detailTab));
    openEditor(p);
  });
  dialog.querySelector("[data-delete-post]")?.addEventListener("click", (e) =>
    action(async () => {
      if (
        !window.confirm(
          "¿Eliminar esta publicación con sus comentarios y adjuntos? Esta acción no se puede deshacer.",
        )
      )
        return;
      await request(`/posts/${p.id}`, "DELETE");
      dialogStack = [];
      closeDialog();
      await refreshCommunication();
      toast("Publicación eliminada.");
    }, e.currentTarget),
  );
  if (["cancelled", "archived"].includes(p.phase)) {
    const receipt = dialog.querySelector("[data-receipt]");
    if (receipt) {
      receipt.disabled = true;
      receipt.textContent = "La recepción está cerrada";
    }
  }
  if (["cancelled", "archived"].includes(p.phase) || Date.now() >= Date.parse(p.endsAt)) {
    dialog.querySelectorAll("[data-rsvp]").forEach((button) => {
      button.disabled = true;
      button.title = "La reunión ya no admite confirmaciones.";
    });
  }
  dialog.querySelector("[data-receipt]")?.addEventListener("click", (e) =>
    action(async () => {
      await request(`/posts/${p.id}/receipt`, "POST", {});
      await openPost(p.id, detailTab);
    }, e.currentTarget),
  );
  dialog.querySelector("#comm-ballot")?.addEventListener("submit", (e) => {
    e.preventDefault();
    action(async () => {
      const choices = [...e.target.querySelectorAll('[name="choice"]:checked')].map((el) =>
        Number(el.value),
      );
      if (!choices.length) throw new Error("Elige al menos una opción.");
      if (
        !window.confirm(
          `${p.representationNotice ? p.representationNotice + "\n\n" : ""}¿Confirmas tu respuesta? Una vez enviada no se puede cambiar.`,
        )
      )
        return;
      await request(`/posts/${p.id}/ballot`, "POST", { choices });
      await openPost(p.id, "participation");
    }, e.submitter);
  });
  bindMeetingVotes(dialog, p, {
    action,
    request,
    refresh: () => openPost(p.id, "participation"),
    toast,
  });
  dialog.querySelector("#comm-comment")?.addEventListener("submit", (e) => {
    e.preventDefault();
    action(async () => {
      await request(`/posts/${p.id}/comments`, "POST", {
        body: e.target.elements.comment.value,
      });
      await openPost(p.id, "participation");
    }, e.submitter);
  });
  dialog.querySelectorAll("[data-delete-comment]").forEach((b) =>
    b.addEventListener("click", () =>
      action(async () => {
        if (!window.confirm("¿Eliminar este comentario?")) return;
        await request(`/posts/${p.id}/comments/${b.dataset.deleteComment}`, "DELETE");
        await openPost(p.id, "participation");
      }, b),
    ),
  );
  dialog.querySelectorAll("[data-rsvp]").forEach((b) =>
    b.addEventListener("click", () =>
      action(async () => {
        await request(`/posts/${p.id}/rsvp`, "POST", { rsvp: b.dataset.rsvp });
        await openPost(p.id, "meeting");
      }, b),
    ),
  );
  dialog.querySelectorAll("[data-attendance]").forEach((form) => {
    const { mode, representativeId, reference } = form.elements;
    const representationFields = form.querySelector("[data-representation]");
    mode.addEventListener("change", () => {
      const show = mode.value === "represented";
      representationFields.hidden = !show;
      representativeId.disabled = reference.disabled = !show;
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      action(async () => {
        await request(`/posts/${p.id}/attendance`, "POST", {
          participantId: form.dataset.attendance,
          mode: mode.value,
          ...(mode.value === "represented"
            ? {
                representation: {
                  representativeId: representativeId.value,
                  reference: reference.value,
                },
              }
            : {}),
        });
        await openPost(p.id, "meeting");
      }, e.submitter);
    });
  });
  dialog.querySelector("[data-meeting-quorum]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const fields = e.currentTarget.elements;
    const threshold = (name) => {
      const input = fields.namedItem(name);
      return input?.value ? input.valueAsNumber : null;
    };
    action(async () => {
      await request(`/posts/${p.id}/quorum`, "POST", {
        call: fields.call.value,
        matter: fields.matter.value,
        thresholds: Object.fromEntries(
          ["first", "second"].map((call) => [
            call,
            {
              peoplePercent: threshold(`${call}-people`),
              coefficientPercent: threshold(`${call}-coefficients`),
            },
          ]),
        ),
      });
      await openPost(p.id, "meeting");
    }, e.submitter);
  });
  dialog.querySelectorAll("[data-upload-pick]").forEach((button) =>
    button.addEventListener("click", () => {
      const form = button.closest("[data-upload-form]");
      form?.elements.file.click();
    }),
  );
  dialog.querySelectorAll("[data-upload-form]").forEach((form) => {
    // El botón-icono abre el selector y el archivo elegido se sube al instante.
    form.elements.file.addEventListener("change", () => {
      if (form.elements.file.files.length) form.requestSubmit();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      action(async () => {
        const file = form.elements.file.files[0];
        if (!file) throw new Error("Selecciona un archivo.");
        const invalid = validateDocumentFiles([file], state.settings || {});
        if (invalid.length) throw new Error(invalid[0]);
        const payload = new FormData();
        payload.append("kind", form.dataset.uploadForm);
        payload.append("file", file);
        await request(`/posts/${p.id}/files`, "POST", payload);
        await openPost(p.id, detailTab);
      }, e.submitter);
    });
  });
  bindGeneratedMinutes(p);
  dialog.querySelectorAll("[data-publish-minutes]").forEach((b) =>
    b.addEventListener("click", () =>
      action(async () => {
        if (
          !window.confirm(
            "¿Publicar esta versión del acta y avisar a los destinatarios? Se conservará en el historial.",
          )
        )
          return;
        await request(`/posts/${p.id}/files/${b.dataset.publishMinutes}/final`, "POST", {});
        await refreshCommunication();
        await openPost(p.id, "meeting");
      }, b),
    ),
  );
  dialog.querySelectorAll("[data-delete-file]").forEach((b) =>
    b.addEventListener("click", () =>
      action(async () => {
        if (!window.confirm("¿Eliminar este documento?")) return;
        await request(`/posts/${p.id}/files/${b.dataset.deleteFile}`, "DELETE");
        await openPost(p.id, detailTab);
      }, b),
    ),
  );
  dialog.querySelector("[data-retry-deliveries]")?.addEventListener("click", (e) =>
    action(async () => {
      if (
        !window.confirm(
          "Los envíos con respuesta incierta podrían haber llegado. Revisa el panel del proveedor antes de reintentar. ¿Reintentar los envíos fallidos, omitidos o inciertos?",
        )
      )
        return;
      const result = await request(`/posts/${p.id}/retry`, "POST", {});
      toast(`${result.retried} envíos pendientes de reintento.`);
      await openPost(p.id, "tracking");
    }, e.currentTarget),
  );
}
/** Formatos y tamaño admitidos: los mismos que la biblioteca documental,
 * definidos en Configuración general → Documentos. */
function documentRules() {
  const settings = state.settings || {};
  const configured = Array.isArray(settings.documentosTiposPermitidos)
    ? settings.documentosTiposPermitidos
    : ["pdf", "jpg", "jpeg", "png", "webp", "doc", "docx"];
  const types = configured
    .map((type) => String(type).trim().toLowerCase().replace(/^\./, ""))
    .filter(Boolean);
  return {
    types: types.length ? types : ["pdf"],
    maxMb: Math.min(50, Math.max(1, Number(settings.documentosMaxSizeMb) || 15)),
  };
}
function uploadForm(kind) {
  const rules = documentRules();
  const label = kind === "minutes" ? "Subir una nueva versión del acta" : "Adjuntar documento";
  return `<form data-upload-form="${kind}" class="comm-upload"><input name="file" type="file" accept="${rules.types.map((type) => `.${type}`).join(",")}" hidden required><small class="comm-muted">${h(label)} · ${h(rules.types.map((type) => type.toUpperCase()).join(", "))} · Hasta ${rules.maxMb} MB por archivo.</small><button type="button" class="icon-action-btn btn-add btn-lg" data-upload-pick aria-label="${h(label)}" title="${h(label)}">${UPLOAD_ICON}</button></form>`;
}
function filesView(p, kind) {
  const files = p.files.filter((f) => f.kind === kind);
  const list = files.length
    ? `<ul class="comm-file-list">${files.map((f) => `<li><div><a href="/api/communications/posts/${encodeURIComponent(p.id)}/files/${encodeURIComponent(f.id)}" download>${h(f.name)}</a><small>${h(date(f.createdAt))} · ${Math.ceil(f.size / 1024)} KB${kind === "minutes" ? ` · ${f.final ? "Publicada" : "Borrador"}` : ""}</small></div>${p.canManage && !f.final ? `<div class="comm-actions">${kind === "minutes" ? `<button type="button" class="secondary-button" data-publish-minutes="${h(f.id)}">Publicar acta</button>` : ""}<button type="button" class="icon-action-btn btn-delete" data-delete-file="${h(f.id)}" aria-label="Eliminar documento adjunto" title="Eliminar documento adjunto">${TRASH_ICON}</button></div>` : ""}</li>`).join("")}</ul>`
    : `<p class="comm-muted">${kind === "minutes" ? "Todavía no hay actas disponibles." : "No hay documentos adjuntos."}</p>`;
  const editor =
    kind === "minutes" && p.canManage
      ? '<div data-generated-minutes><button type="button" class="secondary-button" data-open-minutes>Gestionar acta de texto</button></div>'
      : "";
  return editor + list;
}

function bindGeneratedMinutes(post) {
  const panel = dialog.querySelector("[data-generated-minutes]");
  const launch = panel?.querySelector("[data-open-minutes]");
  if (!launch) return;
  const url = `/posts/${encodeURIComponent(post.id)}/minutes`;
  const authors = new Map((post.history || []).map((item) => [item.userId, item.name]));
  const name = (id) => authors.get(id) || (state.currentUserId === id ? "Tú" : "Cuenta de gestión");
  const sanitize = (html) =>
    sanitizeHtml(html, {
      ALLOWED_TAGS: [
        "a",
        "b",
        "blockquote",
        "br",
        "div",
        "em",
        "h3",
        "h4",
        "i",
        "li",
        "ol",
        "p",
        "s",
        "strong",
        "u",
        "ul",
      ],
      ALLOWED_ATTR: ["href", "rel", "target"],
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:|\/(?![/\\]))/i,
    });

  async function load(selected) {
    const data = await request(url);
    const latest = data.versions[0];
    const chosen = data.versions.find((r) => r.version === selected) || latest;
    const item = chosen ? await request(`${url}/${chosen.version}`) : null;
    if (!panel.isConnected) return;
    const editable = data.canDraft && !!item && item.version === latest.version;
    panel.innerHTML = `<section class="comm-callout" aria-label="Generación y revisión del acta">
      <h4 tabindex="-1">Acta de texto</h4>
      <p class="comm-muted">${h(data.disclaimer)}</p>
      ${data.canDraft ? "" : '<p class="comm-muted">El acta requiere una reunión distribuida y finalizada, sin consultas abiertas.</p>'}
      ${data.canDraft ? `<button type="button" class="secondary-button" data-generate-minutes>${latest ? "Generar otro borrador desde los datos de la reunión" : "Generar borrador del acta"}</button>` : ""}
      ${
        item
          ? `<form data-minutes-editor>
        <label>Versión del acta
          <select data-minutes-version>${data.versions.map((r) => `<option value="${r.version}"${r.version === item.version ? " selected" : ""}>${h(`Versión ${r.version} · ${r.fileId ? "Publicada" : r.version === latest.version ? "Borrador" : "Histórica"} · ${date(r.createdAt)}`)}</option>`).join("")}</select>
        </label>
        <p class="comm-muted">${h(`${item.origin === "generated" ? "Generada" : "Editada"} por ${name(item.createdBy)} · ${date(item.createdAt)}`)}${item.publishedAt ? ` · ${h(`Publicada por ${name(item.publishedBy)} · ${date(item.publishedAt)}`)}` : ""}</p>
        <div class="rich-text-field">
          <span class="rich-text-label" id="comm-minutes-body-label">Texto del acta</span>
          <div class="rich-text-editor">
            ${
              editable
                ? `<div class="rich-text-toolbar" role="group" aria-label="Formato del acta">
              <button type="button" data-rich-command="formatBlock" data-rich-value="p">Párrafo</button>
              <button type="button" data-rich-command="formatBlock" data-rich-value="h3">Título</button>
              <button type="button" data-rich-command="formatBlock" data-rich-value="h4">Subtítulo</button>
              <button type="button" data-rich-command="bold">Negrita</button>
              <button type="button" data-rich-command="italic">Cursiva</button>
              <button type="button" data-rich-command="insertUnorderedList">Viñetas</button>
              <button type="button" data-rich-command="insertOrderedList">Lista numerada</button>
            </div>`
                : ""
            }
            <div class="rich-text-content" role="textbox" aria-multiline="true"
              aria-labelledby="comm-minutes-body-label" tabindex="0"
              style="white-space: pre-wrap; overflow-wrap: anywhere"
              data-maxlength="${h(data.maxLength)}" data-minutes-body></div>
          </div>
          <input type="hidden" name="body">
        </div>
        ${
          editable
            ? `<div class="comm-actions">
          <button type="submit" class="secondary-button">${item.fileId ? "Guardar corrección como nueva versión" : "Guardar como nueva versión"}</button>
          ${item.fileId ? "" : '<button type="button" class="primary-button" data-publish-generated-minutes>Publicar PDF y notificar</button>'}
        </div>`
            : ""
        }
      </form>`
          : ""
      }
    </section>`;
    const form = panel.querySelector("[data-minutes-editor]");
    const versions = panel.querySelector("[data-minutes-version]");
    const bodyField = form?.querySelector("[data-minutes-body]");
    const editor =
      form &&
      createRichText({
        editor: bodyField,
        input: form.elements.body,
        toolbar: form.querySelector(".rich-text-toolbar"),
        sanitize,
      });
    const initialBody = editor?.setValue(item.body, {
      format: item.format === "html" ? "html" : "plain",
    });
    editor?.setReadOnly(!editable);
    // Impide que el navegador inserte HTML arrastrado sin pasar por el saneador.
    bodyField?.addEventListener("drop", (event) => event.preventDefault());
    const dirty = () => editable && editor.sync() !== initialBody;
    const discard = () => !dirty() || window.confirm("¿Descartar los cambios sin guardar?");
    const guarded = (fn, button) =>
      action(async () => {
        if (!panel.isConnected || panel.dataset.busy) return;
        panel.dataset.busy = "true";
        try {
          await fn();
        } finally {
          delete panel.dataset.busy;
        }
      }, button);
    panel.querySelector("[data-generate-minutes]")?.addEventListener("click", (e) =>
      guarded(async () => {
        if (!discard()) return;
        if (
          latest &&
          !window.confirm(
            "Se creará una nueva versión con los datos actuales. Las versiones anteriores se conservarán. ¿Continuar?",
          )
        )
          return;
        await request(url, "POST", { baseVersion: latest?.version || 0 });
        await load();
      }, e.currentTarget),
    );
    versions?.addEventListener("change", (e) => {
      const version = Number(e.currentTarget.value);
      e.currentTarget.value = String(item.version);
      guarded(async () => {
        if (discard()) await load(version);
      }, e.currentTarget);
    });
    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!editable) return;
      guarded(async () => {
        const content = editor.sync();
        if (content === initialBody) throw new Error("El texto no cambió.");
        const saved = await request(`${url}/${item.version}`, "PUT", {
          body: { format: "html", content },
        });
        await load(saved.version);
        toast("Nueva versión del acta guardada.");
      }, e.submitter);
    });
    panel.querySelector("[data-publish-generated-minutes]")?.addEventListener("click", (e) =>
      guarded(async () => {
        if (dirty()) throw new Error("Guarda el texto como una nueva versión antes de publicar.");
        if (
          !window.confirm("¿Publicar el PDF de esta versión del acta y avisar a los destinatarios?")
        )
          return;
        await request(`${url}/${item.version}/publish`, "POST", {});
        await refreshCommunication();
        await openPost(post.id, "meeting");
        toast("Acta publicada.");
      }, e.currentTarget),
    );
    (
      versions ||
      panel.querySelector("[data-generate-minutes]") ||
      panel.querySelector("h4")
    )?.focus();
  }
  launch.addEventListener("click", () => action(() => load(), launch));
}
const attendanceModes = {
  in_person: "Presencial",
  remote: "Telemática",
  represented: "Representada",
  absent: "Ausente",
  unspecified: "Asistió (sin modalidad)",
};
const meetingCalls = { first: "Primera convocatoria", second: "Segunda convocatoria" };
const quorumNumber = new Intl.NumberFormat("es", { maximumFractionDigits: 4 });
const quorumPercent = (amount) =>
  amount == null ? "No calculable" : `${quorumNumber.format(amount)} %`;

function quorumCounts(totals) {
  if (!totals) return '<p class="comm-muted">No hay cómputo acreditable sin censo congelado.</p>';
  const { people, coefficients, guests } = totals;
  return `<p><strong>Personas del censo:</strong> ${people.present} presentes, ${people.represented} representadas, ${people.absent} ausentes y ${people.pending} sin registrar de ${people.total} · ${quorumPercent(people.percent)}</p>
    ${coefficients ? `<p><strong>Cuotas del censo:</strong> ${quorumNumber.format(coefficients.present)} puntos presentes, ${quorumNumber.format(coefficients.represented)} representados de ${quorumNumber.format(coefficients.total)} conocidos · ${quorumPercent(coefficients.percent)}</p>` : "<p>Los coeficientes no se aplican al censo de socios.</p>"}
    ${coefficients?.missing ? `<p class="comm-muted">${coefficients.missing} inmuebles sin coeficiente válido: no se calcula el porcentaje de cuotas.</p>` : ""}
    ${coefficients && !coefficients.missing && coefficients.total !== 100 ? '<p class="comm-muted">Los coeficientes congelados no suman 100 puntos.</p>' : ""}
    ${coefficients?.unassigned ? `<p class="comm-muted">${coefficients.unassigned} inmuebles sin titularidad completa en el censo.</p>` : ""}
    <p>Asistencias de invitados sin peso: ${guests}.</p>`;
}

function meetingAttendanceView(p, rsvp) {
  const report = p.attendance;
  if (!report)
    return p.canModerate
      ? '<p class="comm-muted">El registro de asistencia no está disponible en esta comunidad.</p>'
      : "";
  const { participants, censusStatus, regime, totals, recordedQuorum, secondCallAt } = report;
  const earlySecondCall = secondCallAt && !report.canRecordSecondCall;
  const names = new Map(participants.map((r) => [r.id, r.name]));
  const representatives = participants.filter((r) => ["in_person", "remote"].includes(r.mode));
  const participantKinds = {
    owner: "Titular",
    member: "Socio",
    guest: "Invitado sin peso",
    shared_account: "Cuenta vinculada a varias fichas (sin peso)",
    legacy_recipient: "Cuenta destinataria",
  };
  const participantView = (r) => {
    const showRepresentative = r.mode === "represented";
    const current = r.mode ? attendanceModes[r.mode] : "Sin registrar";
    return `<li><div><strong>${h(r.name)}</strong><br><span>${h(participantKinds[r.kind])}${!r.userId ? " · Sin cuenta" : ""}${r.votingSuspended ? " · Voto suspendido al publicar" : ""}${r.invited ? ` · RSVP: ${h(rsvp[r.rsvp])}` : " · Sin RSVP en la app"}</span><br><span>${h(current)}${r.representation ? ` por ${h(names.get(r.representation.representativeId) || "")}${r.representation.reference ? ` · ${h(r.representation.reference)}` : ""}` : ""}</span></div>
      ${
        p.canRecordAttendance && r.kind !== "shared_account"
          ? `<form data-attendance="${h(r.id)}">
      <label>Modalidad de ${h(r.name)}<select name="mode" required><option value="" ${r.mode && r.mode !== "unspecified" ? "" : "selected"}>Elige una modalidad</option>${Object.entries(
        attendanceModes,
      )
        .filter(([mode]) => mode !== "unspecified")
        .map(
          ([mode, label]) =>
            `<option value="${mode}" ${r.mode === mode ? "selected" : ""}>${label}</option>`,
        )
        .join("")}</select></label>
      <div data-representation ${showRepresentative ? "" : "hidden"}><label>Representante<select name="representativeId" required ${showRepresentative ? "" : "disabled"}><option value="">Elige una persona presente</option>${representatives
        .filter((candidate) => candidate.id !== r.id)
        .map(
          (candidate) =>
            `<option value="${h(candidate.id)}" ${r.representation?.representativeId === candidate.id ? "selected" : ""}>${h(candidate.name)}</option>`,
        )
        .join("")}</select></label>
      <label>Referencia de representación (opcional)<input name="reference" maxlength="200" value="${h(r.representation?.reference || "")}" ${showRepresentative ? "" : "disabled"}></label></div>
      <button type="submit" class="secondary-button">Guardar asistencia</button></form>`
          : ""
      }</li>`;
  };
  const thresholds = (call) => {
    const rule = recordedQuorum?.thresholds[call];
    return `<fieldset><legend>${meetingCalls[call]}</legend>
      <label>Personas: mínimo (%)<input type="number" min="0" max="100" step="any" name="${call}-people" value="${rule?.peoplePercent ?? ""}"></label>
      ${regime !== "asociacion" ? `<label>Cuotas: mínimo (%)<input type="number" min="0" max="100" step="any" name="${call}-coefficients" value="${rule?.coefficientPercent ?? ""}"></label>` : ""}</fieldset>`;
  };
  const savedThreshold = (call) => {
    const { peoplePercent, coefficientPercent } = recordedQuorum.thresholds[call];
    const format = (amount) => (amount == null ? "sin umbral" : `≥ ${quorumPercent(amount)}`);
    return `${meetingCalls[call]}: personas ${format(peoplePercent)}${regime !== "asociacion" ? ` · cuotas ${format(coefficientPercent)}` : ""}`;
  };
  const comparison = (value) =>
    value == null ? "no evaluado" : value ? "alcanzado" : "no alcanzado";
  return `<h3>Participantes y asistencia real</h3>
    <p class="comm-muted">El RSVP no registra la asistencia real. Representar en este registro no delega el voto. ${p.canRecordAttendance ? "" : "La asistencia se habilita al comenzar una reunión publicada que no esté cancelada."}</p>
    ${censusStatus === "legacy_unavailable" ? '<p class="comm-callout">Esta reunión se publicó sin censo congelado. Se conserva la asistencia de las cuentas destinatarias, mostradas con su nombre actual si existe; no se reconstruye el censo ni se calcula quórum histórico.</p>' : ""}
    ${censusStatus === "pending" ? '<p class="comm-muted">El censo se fijará al distribuir la reunión.</p>' : ""}
    <ul class="comm-participants">${participants.map(participantView).join("") || "<li>Sin participantes disponibles.</li>"}</ul>
    <h3>Quórum</h3><p class="comm-muted">${h(report.notice)}</p>
    ${participants.some((r) => r.votingSuspended) ? '<p class="comm-muted">Este recuento de asistencia incluye las fichas con voto suspendido.</p>' : ""}
    ${quorumCounts(totals)}
    ${
      recordedQuorum
        ? `<h4>Constancia registrada</h4><p><strong>${meetingCalls[recordedQuorum.call]}</strong> · ${h(recordedQuorum.matter)} · ${h(date(recordedQuorum.recordedAt))}</p>
    <p>${savedThreshold("first")}<br>${savedThreshold("second")}</p>${quorumCounts(recordedQuorum.totals)}
    <p>Comparación con los umbrales de esa convocatoria: personas, ${comparison(recordedQuorum.comparison.people)}${regime !== "asociacion" ? `; cuotas, ${comparison(recordedQuorum.comparison.coefficients)}` : ""}.</p>`
        : "<p>Todavía no hay una convocatoria registrada para el acta.</p>"
    }
    ${
      p.canRecordAttendance
        ? `<form data-meeting-quorum><label>Convocatoria de constitución<select name="call" required><option value="">Selecciona la convocatoria</option>${Object.entries(
            meetingCalls,
          )
            .map(
              ([call, label]) =>
                `<option value="${call}" ${earlySecondCall && call === "second" ? "disabled" : ""} ${recordedQuorum?.call === call && !(earlySecondCall && call === "second") ? "selected" : ""}>${label}</option>`,
            )
            .join("")}</select></label>
    ${earlySecondCall ? `<p class="comm-muted">El quórum de segunda convocatoria se habilita el ${h(noticeDate(secondCallAt))} (${NOTICE_TIME_ZONE}). Vuelve a abrir la reunión a partir de esa hora.</p>` : ""}
    <label>Asunto o criterio del quórum<input name="matter" required maxlength="200" value="${h(recordedQuorum?.matter || "")}"></label>
    <p class="comm-muted">Deja vacío cualquier umbral no configurado. Al guardar se conserva el recuento de ese momento para el acta.</p>
    <div class="comm-form-grid">${thresholds("first")}${thresholds("second")}</div>
    <button type="submit" class="secondary-button">Registrar quórum</button></form>`
        : ""
    }`;
}

function meetingView(p) {
  const rsvp = {
    pending: "Pendiente",
    accepted: "Asistiré",
    declined: "No asistiré",
  };
  return `<p><strong>Lugar:</strong> ${h(p.meeting.location || "Reunión en línea")}</p>${p.meeting.url ? `<p><a href="${h(p.meeting.url)}" target="_blank" rel="noopener noreferrer">Abrir videollamada</a></p>` : ""}<h3>Orden del día</h3><p class="comm-body-text">${h(p.meeting.agenda)}</p>${p.recipient && puedeParticipar(p) ? `<div class="comm-callout"><h3>Tu participación: ${rsvp[p.recipient.rsvp]}</h3><div class="comm-actions"><button type="button" class="secondary-button" data-rsvp="accepted">Asistiré</button><button type="button" class="secondary-button" data-rsvp="declined">No asistiré</button><button type="button" class="secondary-button" data-rsvp="pending">Decidir después</button></div></div>` : ""}
    ${meetingAttendanceView(p, rsvp)}
    <h3>Acuerdos y tareas</h3>${p.meeting.tasks.length ? `<ul class="comm-tasks">${p.meeting.tasks.map((t) => `<li><strong>${t.done ? "Realizada" : "Pendiente"} · ${h(t.title)}</strong><span>${h(t.responsible || "Sin responsable")}${t.dueAt ? ` · ${h(date(t.dueAt))}` : ""}</span></li>`).join("")}</ul>` : '<p class="comm-muted">Todavía no se registraron acuerdos o tareas.</p>'}<h3>Actas y versiones</h3>${filesView(p, "minutes")}${p.canManage ? uploadForm("minutes") : ""}`;
}
/** La parte social (comentar/votar/confirmar) se controla con
 * el permiso comm:participacion de cada rol. */
function puedeParticipar(p) {
  return hasPermission("comm:participacion", p.communityId);
}

function pollResultsHeading(results) {
  if (!results) return "";
  if (results.weighted)
    return `Resultados · ${Number(results.total.toFixed(2))} puntos · ${results.ballots} ${
      results.ballots === 1 ? "respuesta" : "respuestas"
    }`;
  return `Resultados · ${results.total} ${results.total === 1 ? "respuesta" : "respuestas"}`;
}
function pollWeight(value) {
  return Number(Number(value || 0).toFixed(2));
}

function participationView(p) {
  const interactive = !["draft", "scheduled", "cancelled", "archived"].includes(p.phase);
  // La parte social (encuestas y comentarios con nombre) se controla con el
  // permiso comm:participacion; sin él la publicación es solo informativa.
  const participa = puedeParticipar(p);
  let poll = "";
  if (p.poll) {
    poll = `<section class="comm-poll"><p class="eyebrow">${p.poll.type === "vote" ? "VOTACIÓN" : "ENCUESTA"}</p><h3>${h(p.poll.question)}</h3><p class="comm-muted">Cierre: ${h(date(p.poll.closesAt))} · ${
      p.poll.electorate === "owners"
        ? p.poll.votingRule?.censo === "socios" || /socio/i.test(p.pollRule || "")
          ? "Socios destinatarios"
          : "Propietarios destinatarios"
        : "Todos los destinatarios"
    } · ${h(p.pollRule || "Una respuesta por cuenta")}${
      p.pollMajority ? ` · ${h(p.pollMajority)}` : ""
    }.</p>${p.ballot.length ? `<p class="comm-callout">Tu respuesta quedó registrada: ${p.ballot.map((i) => h(p.poll.options[i])).join(", ")}.</p>` : p.pollOpen && p.canVote ? `<form id="comm-ballot">${p.poll.options.map((o, i) => `<label class="comm-check"><input type="${p.poll.multiple ? "checkbox" : "radio"}" name="choice" value="${i}">${h(o)}</label>`).join("")}<button class="primary-button" type="submit">Confirmar respuesta</button></form>` : `<p>${p.votingSuspended ? "Tu derecho de voto está suspendido en esta comunidad." : p.pollOpen ? "Tu cuenta no pertenece al electorado de esta consulta." : "La consulta no está abierta."}</p>`}${p.pollResults ? `<h4>${h(pollResultsHeading(p.pollResults))}</h4>${p.poll.options.map((o, i) => `<div class="comm-result"><span>${h(o)}</span><progress max="${Math.max(1, p.pollResults.total)}" value="${p.pollResults.counts[i]}"></progress><strong>${pollWeight(p.pollResults.counts[i])}</strong></div>`).join("")}` : '<p class="comm-muted">Los resultados se mostrarán al cerrar la consulta.</p>'}</section>`;
  }
  const meetingVote = meetingVoteView(p, { h, date });
  if (!participa)
    return `${meetingVote ? poll + meetingVote : ""}<p class="comm-muted">La participación (comentarios y consultas) no está habilitada para tu rol.</p>`;
  poll += meetingVote;
  return `${p.representationNotice ? `<p class="comm-callout" role="status">${h(p.representationNotice)}</p>` : ""}${poll}<h3>Comentarios</h3>${p.comments.length ? `<div class="comm-comments">${p.comments.map((c) => `<article><div class="comm-card-meta"><strong>${h(c.author)}</strong><span>${h(date(c.createdAt))}</span>${c.canDelete ? `<button type="button" class="icon-action-btn btn-delete" data-delete-comment="${h(c.id)}" aria-label="Eliminar comentario" title="Eliminar comentario">${TRASH_ICON}</button>` : ""}</div><p class="comm-body-text">${h(c.body)}</p></article>`).join("")}</div>` : '<p class="comm-muted">Todavía no hay comentarios.</p>'}${p.commentsEnabled && interactive ? '<form id="comm-comment"><label>Tu comentario<textarea name="comment" rows="3" required maxlength="3000"></textarea></label><button type="submit" class="primary-button">Publicar comentario</button></form>' : `<p class="comm-muted">${p.commentsEnabled ? "Esta publicación no admite nuevas respuestas por su estado." : "Los comentarios están desactivados."}</p>`}`;
}
function trackingView(p) {
  const states = {
    pending: "Pendiente",
    sending: "Procesando",
    accepted: "Aceptado por el proveedor",
    failed: "Fallido",
    skipped: "Omitido",
    uncertain: "Respuesta incierta",
  };
  const actions = {
    created: "Publicación creada",
    published: "Publicación distribuida",
    updated: "Publicación editada",
    "poll-closed": "Consulta cerrada",
    "poll-reopened": "Consulta reabierta",
    "meeting-vote-online": "Voto registrado en línea",
    "meeting-vote-room": "Voto registrado en sala",
    "meeting-vote-proxy": "Voto registrado por delegación",
    "meeting-vote-duplicate": "Intento de voto duplicado bloqueado",
    "meeting-proxy-policy": "Reglas de delegación guardadas",
    "meeting-proxy-granted": "Delegación registrada",
    "meeting-proxy-revoked": "Delegación revocada",
    unchanged: "Guardado sin cambios de contenido",
    cancelled: "Publicación cancelada",
    "minutes-uploaded": "Borrador de acta subido",
    "minutes-generated": "Borrador de acta generado",
    "minutes-edited": "Nueva versión de acta guardada",
    "minutes-published": "Acta publicada",
    "attachment-uploaded": "Documento adjuntado",
    "attachment-deleted": "Documento eliminado",
    "comment-deleted": "Comentario eliminado",
    "attendance-updated": "Asistencia actualizada",
    "delivery-retry-requested": "Reintento de envío solicitado",
  };
  return `<div class="comm-tracking-head" data-tracking-head="receipts"><h3>Lectura y confirmaciones</h3></div><div class="comm-table-wrap"><table><thead><tr><th>Destinatario</th><th>Primera lectura</th><th>Confirmación</th></tr></thead><tbody>${p.recipients.map((r) => `<tr><td>${h(r.name)}</td><td>${r.readAt ? h(date(r.readAt)) : "Pendiente"}</td><td>${r.receiptAt ? h(date(r.receiptAt)) : p.receiptRequired ? "Pendiente" : "No solicitada"}</td></tr>`).join("") || '<tr><td colspan="3">Todavía no se distribuyó a cuentas activas.</td></tr>'}</tbody></table></div><div class="comm-tracking-head" data-tracking-head="deliveries"><h3>Envíos externos</h3></div><p class="comm-muted">«Aceptado» significa que el proveedor recibió la solicitud; no confirma entrega ni lectura. Los avisos dentro de la app son independientes.</p>${p.deliveries.length ? `<div class="comm-table-wrap"><table><thead><tr><th>Destinatario</th><th>Canal</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>${p.deliveries.map((d) => `<tr><td>${h(d.name)}</td><td>${h(d.channel)}</td><td>${h(states[d.state] || d.state)}</td><td>${h(d.error)}</td></tr>`).join("")}</tbody></table></div>${p.deliveries.some((d) => ["failed", "skipped", "uncertain"].includes(d.state)) ? '<button type="button" class="secondary-button" data-retry-deliveries>Reintentar envíos</button>' : ""}` : '<p class="comm-muted">No se solicitaron envíos externos.</p>'}<div class="comm-tracking-head" data-tracking-head="history"><h3>Historial de cambios</h3></div><ol class="comm-history">${p.history.map((a) => `<li><strong>${h(actions[a.action] || a.action)}</strong><span>${h(a.name)} · ${h(date(a.createdAt))}</span></li>`).join("")}</ol>`;
}

$("#comm-preferences").addEventListener("click", (e) =>
  action(async () => {
    const p = await request("/preferences");
    editorSnapshot = "";
    const canales = { email: "correo", sms: "SMS", whatsapp: "WhatsApp" };
    const etiquetaConsentimiento = (c) =>
      c.channel === "noContact"
        ? `${c.enabled ? "Activada" : "Desactivada"} la oposición (no contactar)`
        : `${c.enabled ? "Alta" : "Baja"} de ${canales[c.channel] || c.channel}`;
    const historial = p.history?.length
      ? `<h3>Historial de consentimientos</h3><ol class="comm-history">${p.history
          .map(
            (c) =>
              `<li><strong>${h(etiquetaConsentimiento(c))}</strong><span>${h(date(c.at))}</span></li>`,
          )
          .join("")}</ol>`
      : '<p class="comm-muted">Todavía no has cambiado ningún consentimiento.</p>';
    showDialog(
      "Mis canales de comunicación",
      `<form id="comm-preference-form"><p>Los avisos dentro de la app siempre están disponibles. Elige si también quieres recibirlos por canales externos.</p>${input("email", "Correo electrónico", p.email, "email", 'maxlength="254"')}${input("phone", "Teléfono internacional", p.phone, "tel", 'placeholder="+34600111222" maxlength="16"')}<div class="comm-preference-checks">${check("emailEnabled", "Acepto recibir avisos por correo electrónico", p.emailEnabled)}${check("smsEnabled", "Acepto recibir avisos por SMS", p.smsEnabled)}${check("whatsappEnabled", "Acepto recibir avisos por WhatsApp", p.whatsappEnabled)}${check("noContact", "No quiero recibir ningún aviso externo (oposición)", p.noContact)}</div><p class="comm-muted">Puedes desactivarlos en cualquier momento. El aviso de oposición prevalece sobre cualquier canal. El administrador debe tener configurado el proveedor correspondiente.</p>${historial}<button type="submit" class="primary-button">Guardar preferencias</button></form>`,
    );
    const form = $("#comm-preference-form");
    // La oposición prevalece: con ella activa, los canales quedan suspendidos y
    // no se pueden marcar a la vez (evita un estado contradictorio en la UI).
    const opposition = form.elements.noContact;
    const canals = ["emailEnabled", "smsEnabled", "whatsappEnabled"].map(
      (name) => form.elements[name],
    );
    const syncOpposition = () => {
      for (const box of canals) {
        box.disabled = opposition.checked;
        box.closest("label")?.classList.toggle("is-disabled", opposition.checked);
      }
    };
    opposition.addEventListener("change", syncOpposition);
    syncOpposition();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      action(async () => {
        const f = event.target;
        await request("/preferences", "PUT", {
          email: f.elements.email.value,
          phone: f.elements.phone.value,
          emailEnabled: f.elements.emailEnabled.checked,
          smsEnabled: f.elements.smsEnabled.checked,
          whatsappEnabled: f.elements.whatsappEnabled.checked,
          noContact: f.elements.noContact.checked,
        });
        dialog.close();
        toast("Preferencias de comunicación guardadas.");
      }, event.submitter);
    });
  }, e.currentTarget),
);
export async function renderProvidersPanel(container) {
  const config = await request("/providers");
  container.classList.add("proveedores-panel");
  container.innerHTML = `<p class="form-intro">Configuración global de envío. Las credenciales guardadas no se muestran; deja el campo vacío para conservarlas. Si tu proveedor rechaza las llamadas por restricción de IP, autoriza la IP pública del servidor donde se ejecuta la aplicación en el panel del proveedor (Brevo → Seguridad → Direcciones IP autorizadas) (en desarrollo, la IP pública de tu conexión; «localhost» no es una IP válida ahí).</p><form id="comm-provider-form" autocomplete="off"><section class="proveedor-card"><h3 class="proveedor-titulo">📧 Correo electrónico</h3><p class="proveedor-desc">Configura el envío de correos con tu proveedor: por API (solo la API key) o mediante un servidor SMTP propio.</p>${check("smtpEnabled", "Habilitar correo electrónico", config.smtp.enabled)}<label class="proveedor-campo">Modo de envío<select name="smtpProvider"><option value="brevo" ${config.smtp.provider === "brevo" ? "selected" : ""}>API del proveedor (solo API key)</option><option value="smtp" ${config.smtp.provider !== "brevo" ? "selected" : ""}>SMTP propio</option></select></label><div class="form-grid"><div data-smtp-relay>${input("smtpHost", "Servidor SMTP", config.smtp.host)}</div><div data-smtp-relay>${input("smtpPort", "Puerto", config.smtp.port, "number", 'min="1" max="65535" required')}</div><div data-smtp-relay>${input("smtpUser", "Usuario", config.smtp.user)}</div>${input("smtpPassword", config.smtp.hasSecret ? "Credencial (ya guardada)" : "API key o contraseña del proveedor", "", "password", 'autocomplete="new-password" maxlength="1000"')}${input("smtpFrom", "Correo electrónico del remitente", config.smtp.from, "email")}${input("smtpFromName", "Nombre del remitente", config.smtp.fromName)}</div>${check("smtpSecure", "TLS desde el inicio (solo SMTP genérico)", config.smtp.secure)}${check("smtpClear", "Eliminar la contraseña/API key guardada")}</section>${["sms", "whatsapp"].map((channel) => `<section class="proveedor-card"><h3 class="proveedor-titulo">${channel === "sms" ? "💬 SMS" : "🟢 WhatsApp"}</h3><p class="proveedor-desc">${channel === "sms" ? "Envío de mensajes de texto con tu proveedor de mensajería." : "Envío de mensajes de WhatsApp con tu proveedor. Según el proveedor puede requerirse una plantilla aprobada para el primer mensaje."}</p>${check(`${channel}Enabled`, `Habilitar ${channel === "sms" ? "SMS" : "WhatsApp"}`, config[channel].enabled)}<label class="proveedor-campo">Proveedor<select name="${channel}Provider">${channel === "sms" ? '<option value="twilio">Twilio</option><option value="brevo">Brevo</option>' : '<option value="twilio">Twilio</option><option value="brevo">Brevo</option>'}</select></label><div class="form-grid"><div data-twilio-sid>${input(`${channel}Sid`, "Account SID", config[channel].accountSid)}</div>${input(`${channel}Token`, config[channel].hasSecret ? "API key / Auth Token (ya guardado)" : "API key o Auth Token", "", "password", 'autocomplete="new-password" maxlength="1000"')}${input(`${channel}From`, channel === "sms" ? "Número o remitente emisor" : "Número de WhatsApp emisor (con código de país)", config[channel].from, "tel", 'placeholder="+34600111222"')}${channel === "whatsapp" ? input("whatsappContentSid", "Content SID o ID de plantilla", config.whatsapp.contentSid) : ""}</div>${check(`${channel}Clear`, "Eliminar la API key guardada")}</section>`).join("")}<div class="proveedor-acciones"><button type="submit" class="icon-action-btn btn-save btn-lg" title="Guardar proveedores" aria-label="Guardar proveedores"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg></button></div></form>
<section class="proveedor-card"><h3 class="proveedor-titulo">🧪 Enviar un mensaje de prueba</h3><p class="proveedor-desc">Guarda la configuración antes de probar. Este botón envía un mensaje real al destino indicado.</p><form id="comm-provider-test"><div class="form-grid"><label>Canal<select name="channel"><option value="email">Correo electrónico</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option></select></label>${input("to", "Destino de la prueba", "", "text", 'required maxlength="254"')}</div><button type="submit" class="secondary-button">Enviar prueba</button><p id="comm-test-result" role="status"></p></form></section>`;
  // Modo de envío por canal: muestra/oculta campos y Habilitar habilita/deshabilita
  const smtpProviderSelect = container.querySelector('[name="smtpProvider"]');
  const smsProviderSelect = container.querySelector('[name="smsProvider"]');
  function aplicarModoProveedor() {
    const brevoMail = smtpProviderSelect?.value === "brevo";
    container.querySelectorAll("[data-smtp-relay]").forEach((d) => {
      d.hidden = brevoMail;
    });
    container.querySelectorAll("[data-twilio-sid]").forEach((d) => {
      d.hidden = smsProviderSelect?.value === "brevo";
    });
    const passLabel = [...container.querySelectorAll("label")].find((l) =>
      l.querySelector('[name="smtpPassword"]'),
    );
    if (passLabel && passLabel.childNodes[0]) {
      passLabel.childNodes[0].textContent = brevoMail
        ? config.smtp.hasSecret
          ? "Credencial (ya guardada)"
          : "API key de Brevo"
        : config.smtp.hasSecret
          ? "Contraseña (ya guardada)"
          : "Contraseña SMTP";
    }
  }
  smtpProviderSelect?.addEventListener("change", aplicarModoProveedor);
  smsProviderSelect?.addEventListener("change", aplicarModoProveedor);
  function aplicarEstadoCampos() {
    container.querySelectorAll("section.proveedor-card").forEach((card) => {
      const toggle = card.querySelector('input[name$="Enabled"]');
      if (!toggle) return;
      card.querySelectorAll("input, select").forEach((el) => {
        if (el === toggle) return;
        el.disabled = !toggle.checked;
      });
    });
  }
  container
    .querySelectorAll('input[name$="Enabled"]')
    .forEach((chk) => chk.addEventListener("change", aplicarEstadoCampos));
  aplicarModoProveedor();
  aplicarEstadoCampos();
  $("#comm-provider-form").addEventListener("submit", (e) => {
    e.preventDefault();
    action(async () => {
      const f = e.target,
        value = (name) => f.elements[name].value,
        checked = (name) => !!f.elements[name]?.checked;
      const payload = {
        smtp: {
          enabled: checked("smtpEnabled"),
          provider: value("smtpProvider") || "smtp",
          host: value("smtpHost"),
          port: Number(value("smtpPort")),
          secure: checked("smtpSecure"),
          user: value("smtpUser"),
          password: value("smtpPassword"),
          from: value("smtpFrom"),
          fromName: value("smtpFromName"),
          clearSecret: checked("smtpClear"),
        },
      };
      for (const c of ["sms", "whatsapp"])
        payload[c] = {
          enabled: checked(`${c}Enabled`),
          provider: value(`${c}Provider`),
          accountSid: value(`${c}Sid`),
          token: value(`${c}Token`),
          from: value(`${c}From`),
          clearSecret: checked(`${c}Clear`),
          ...(c === "whatsapp" ? { contentSid: value("whatsappContentSid") } : {}),
        };
      await request("/providers", "PUT", payload);
      await renderProvidersPanel(container);
      toast("Proveedores guardados. Las credenciales se almacenan cifradas.");
    }, e.submitter);
  });
  $("#comm-provider-test").addEventListener("submit", (e) => {
    e.preventDefault();
    action(async () => {
      const result = await request("/providers/test", "POST", {
        channel: e.target.elements.channel.value,
        to: e.target.elements.to.value,
      });
      $("#comm-test-result").textContent = result.message;
    }, e.submitter);
  });
}
