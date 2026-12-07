import { api } from "../api.js";
import { escapeHtml } from "../html.js";
import { state, hasPermission } from "../state.js";

const root = document.querySelector("#incidents-page");
const STATES = {
  new: "Nueva",
  in_review: "En revisión",
  assigned: "Asignada",
  in_progress: "En curso",
  resolved: "Resuelta",
  closed: "Cerrada",
  rejected: "Rechazada",
};
const PRIORITIES = {
  low: "Baja",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};
const CATEGORIES = {
  fontaneria: "Fontanería",
  electricidad: "Electricidad",
  limpieza: "Limpieza",
  ruido: "Ruido",
  ascensor: "Ascensor",
  zonas_comunes: "Zonas comunes",
  otro: "Otro",
};
const isoDate = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Fecha no disponible" : date.toLocaleString("es-ES");
};
const authorName = (id) => {
  const user = state.users.find((item) => item.id === id);
  return user ? `${user.nombre || ""} ${user.apellido || ""}`.trim() || user.usuario : "Usuario";
};
const canManage = (communityId) => hasPermission("community:manage", communityId);
const options = (items, selected) =>
  items
    .map(
      ([value, title]) =>
        `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(title)}</option>`,
    )
    .join("");

let bound = false;
let loading = false;

function communityOptions() {
  return state.communities
    .filter((community) => hasPermission("community:read", community.id) || canManage(community.id))
    .map((community) => [community.id, community.name || "Comunidad"]);
}

function propertyOptions(communityId) {
  return [
    ["", "Zona común / sin inmueble específico"],
    ...state.properties
      .filter(
        (property) =>
          property.communityId === communityId && hasPermission("property:read", property.id),
      )
      .map((property) => [property.id, property.plot || property.name || "Inmueble"]),
  ];
}

function renderNotification(item) {
  const incident = item.incidentId;
  return `<li class="incident-notification">
    <span>${escapeHtml(item.message)}</span>
    <a href="#incidencias" data-open-incident="${escapeHtml(incident)}">Ver incidencia</a>
    <button type="button" class="btn-secondary" data-read-notification="${escapeHtml(item.id)}">Marcar como leído</button>
  </li>`;
}

function renderIncident(incident, assigneesByCommunity) {
  const community = state.communities.find((item) => item.id === incident.communityId);
  const property = state.properties.find((item) => item.id === incident.propertyId);
  const manager = canManage(incident.communityId);
  const reporter = incident.reporterId === state.currentUserId;
  const assignees = assigneesByCommunity.get(incident.communityId) || [];
  const stateOptions = Object.entries(STATES);
  const priorityOptions = Object.entries(PRIORITIES);
  const comments = incident.comments
    .map(
      (comment) =>
        `<li><strong>${escapeHtml(authorName(comment.authorId))}</strong><time>${escapeHtml(isoDate(comment.createdAt))}</time><p>${escapeHtml(comment.body)}</p></li>`,
    )
    .join("");
  const attachments = incident.attachments
    .map(
      (file) =>
        `<li><a href="/api/incidents/${encodeURIComponent(incident.id)}/attachments/${encodeURIComponent(file.id)}" target="_blank" rel="noopener">${escapeHtml(file.name)}</a></li>`,
    )
    .join("");
  const timeline = incident.events
    .map(
      (event) =>
        `<li><time>${escapeHtml(isoDate(event.createdAt))}</time><span>${escapeHtml(event.action.replaceAll("-", " "))}</span></li>`,
    )
    .join("");
  return `<article class="card incident-card" id="incident-${escapeHtml(incident.id)}">
    <header class="incident-card-heading">
      <div>
        <p class="eyebrow">${escapeHtml(community?.name || "Comunidad")} · ${escapeHtml(CATEGORIES[incident.category] || incident.category)}</p>
        <h2>${escapeHtml(incident.title)}</h2>
        <p>${escapeHtml(incident.description)}</p>
      </div>
      <span class="badge">${escapeHtml(STATES[incident.state] || incident.state)}</span>
    </header>
    <p class="incident-meta">
      Prioridad ${escapeHtml(PRIORITIES[incident.priority] || incident.priority)} ·
      ${escapeHtml(property?.plot || "Zona común")} ·
      Enviada ${escapeHtml(isoDate(incident.createdAt))}
      ${incident.dueAt ? ` · Objetivo ${escapeHtml(incident.dueAt)}` : ""}
    </p>
    ${incident.rejectionReason ? `<p class="form-error">${escapeHtml(incident.rejectionReason)}</p>` : ""}
    ${reporter && incident.state === "resolved" ? `<button class="btn-secondary" type="button" data-close-incident="${escapeHtml(incident.id)}">Cerrar incidencia</button>` : ""}
    ${attachments ? `<details><summary>Imágenes adjuntas</summary><ul>${attachments}</ul></details>` : ""}
    <details>
      <summary>Historial de actividad</summary>
      <ol class="incident-timeline">${timeline || "<li>Sin actividad adicional.</li>"}</ol>
    </details>
    ${
      manager
        ? `<form class="incident-management-form" data-action="update" data-incident-id="${escapeHtml(incident.id)}">
      <label>Estado<select name="state">${options(stateOptions, incident.state)}</select></label>
      <label>Prioridad<select name="priority">${options(priorityOptions, incident.priority)}</select></label>
      <label>Asignar a<select name="assignedTo">${options([["", "Sin asignar"], ...assignees.map((item) => [item.id, item.name])], incident.assignedTo)}</select></label>
      <label>Fecha objetivo<input type="date" name="dueAt" value="${escapeHtml(incident.dueAt || "")}"></label>
      <label class="incident-rejection-reason">Motivo de rechazo<input name="reason" maxlength="500" placeholder="Obligatorio al rechazar"></label>
      <button class="btn-primary" type="submit">Guardar gestión</button>
    </form>`
        : ""
    }
    <details>
      <summary>Comentarios (${incident.comments.length})</summary>
      <ul class="incident-comments">${comments || "<li>Aún no hay comentarios.</li>"}</ul>
      ${
        !["closed", "rejected"].includes(incident.state)
          ? `<form data-action="comment" data-incident-id="${escapeHtml(incident.id)}">
        <label>Nuevo comentario<textarea name="body" minlength="2" maxlength="2000" required></textarea></label>
        <button class="btn-secondary" type="submit">Enviar comentario</button>
      </form>`
          : ""
      }
    </details>
  </article>`;
}

function renderMetrics(metrics) {
  const timingLabel = (metric) =>
    metric.average === null
      ? "Sin datos"
      : `${metric.average} h (${metric.count} ${metric.count === 1 ? "caso" : "casos"})`;
  const rows = (items, key) =>
    items.length
      ? `<ul>${items.map((item) => `<li>${escapeHtml(item[key])}: ${escapeHtml(item.count)}</li>`).join("")}</ul>`
      : "<p>Sin datos para el periodo.</p>";
  const report = document.querySelector("#incident-metrics-result");
  if (!report) return;
  const params = new URLSearchParams(metrics.filters);
  report.innerHTML = `<p><strong>${metrics.totals.incidents}</strong> incidencias · <strong>${metrics.totals.open}</strong> abiertas · <strong>${metrics.totals.overdue}</strong> fuera de plazo</p>
    <h3>Tiempos medios</h3>
    <ul><li>Primera respuesta: ${escapeHtml(timingLabel(metrics.timingsHours.firstResponse))}</li>
      <li>Asignación: ${escapeHtml(timingLabel(metrics.timingsHours.assignment))}</li>
      <li>Resolución: ${escapeHtml(timingLabel(metrics.timingsHours.resolution))}</li></ul>
    <h3>Por categoría</h3>${rows(metrics.byCategory, "category")}
    <h3>Por estado</h3>${rows(metrics.byState, "state")}
    <h3>Reincidencia por ubicación y categoría</h3>
    ${metrics.recurrence.length ? `<ul>${metrics.recurrence.map((item) => `<li>${escapeHtml(item.locationId === "common-area" ? "Zona común" : item.locationId)} · ${escapeHtml(CATEGORIES[item.category] || item.category)}: ${item.count}</li>`).join("")}</ul>` : "<p>Sin reincidencias en el periodo.</p>"}
    <h3>Incidencias abiertas por responsable</h3>
    ${metrics.openByAssignee.length ? `<ul>${metrics.openByAssignee.map((item) => `<li>${escapeHtml(item.name)}: ${item.count}</li>`).join("")}</ul>` : "<p>No hay incidencias abiertas.</p>"}
    <a class="btn-secondary" href="/api/incidents/metrics/export?${params.toString()}">Exportar métricas CSV</a>`;
}

async function loadAssignees(incidents) {
  const communities = [...new Set(incidents.map((item) => item.communityId))].filter(canManage);
  const entries = await Promise.all(
    communities.map(async (communityId) => {
      const users = await api.incidents(`/assignees/${encodeURIComponent(communityId)}`);
      return [communityId, users];
    }),
  );
  return new Map(entries);
}

function bindEvents() {
  if (bound || !root) return;
  bound = true;
  root.addEventListener("change", (event) => {
    if (event.target.name !== "communityId") return;
    const form = event.target.form;
    const property = form?.elements.namedItem("propertyId");
    if (property) property.innerHTML = options(propertyOptions(event.target.value), "", "Inmueble");
  });
  root.addEventListener("click", async (event) => {
    const notificationButton = event.target.closest("[data-read-notification]");
    if (notificationButton) {
      try {
        await api.incidents(
          `/notifications/${encodeURIComponent(notificationButton.dataset.readNotification)}`,
          "PATCH",
          {},
        );
        await renderIncidentsPage();
      } catch (error) {
        showError(error.message);
      }
      return;
    }
    const closeButton = event.target.closest("[data-close-incident]");
    if (closeButton) {
      try {
        await api.incidents(`/${encodeURIComponent(closeButton.dataset.closeIncident)}`, "PATCH", {
          state: "closed",
        });
        await renderIncidentsPage();
      } catch (error) {
        showError(error.message);
      }
      return;
    }
    const openButton = event.target.closest("[data-open-incident]");
    if (openButton) {
      event.preventDefault();
      document
        .getElementById(`incident-${CSS.escape(openButton.dataset.openIncident)}`)
        ?.scrollIntoView({ behavior: "smooth" });
    }
  });
  root.addEventListener("submit", async (event) => {
    const form = event.target.closest("form[data-action]");
    if (!form) return;
    event.preventDefault();
    const action = form.dataset.action;
    const incidentId = form.dataset.incidentId;
    const data = new FormData(form);
    try {
      if (action === "metrics") {
        const query = new URLSearchParams(Object.fromEntries(data.entries()));
        const metrics = await api.incidents(`/metrics?${query}`);
        renderMetrics(metrics);
        return;
      } else if (action === "create") {
        const payload = Object.fromEntries(data.entries());
        const photo = data.get("photo");
        delete payload.photo;
        const incident = await api.incidents("/", "POST", payload);
        if (photo instanceof File && photo.size) {
          const attachment = new FormData();
          attachment.append("photo", photo);
          try {
            await api.incidents(
              `/${encodeURIComponent(incident.id)}/attachments`,
              "POST",
              attachment,
            );
          } catch (error) {
            await renderIncidentsPage();
            showError(
              `La incidencia se registró, pero no se pudo adjuntar la imagen: ${error.message}`,
            );
            return;
          }
        }
      } else if (action === "comment") {
        await api.incidents(`/${encodeURIComponent(incidentId)}/comments`, "POST", {
          body: data.get("body"),
        });
      } else if (action === "update") {
        const payload = Object.fromEntries(data.entries());
        if (!payload.state) delete payload.state;
        await api.incidents(`/${encodeURIComponent(incidentId)}`, "PATCH", payload);
      }
      await renderIncidentsPage();
    } catch (error) {
      showError(error.message);
    }
  });
}

function showError(message) {
  const error = root?.querySelector("#incidents-error");
  if (error) {
    error.textContent = message;
    error.hidden = false;
  }
}

export async function renderIncidentsPage() {
  if (!root || loading) return;
  loading = true;
  bindEvents();
  root.innerHTML = `<header class="page-heading"><div><p class="eyebrow">SEGUIMIENTO VECINAL</p><h1>Incidencias</h1><p class="subtitle">Comunica una incidencia de tu comunidad y sigue su resolución.</p></div></header><p role="status">Cargando incidencias…</p>`;
  try {
    const [incidents, notifications] = await Promise.all([
      api.incidents("/"),
      api.incidents("/notifications"),
    ]);
    const communityList = communityOptions();
    const selectedCommunity = communityList[0]?.[0] || "";
    const managedCommunities = communityList.filter(([communityId]) => canManage(communityId));
    const assigneesByCommunity = await loadAssignees(incidents);
    root.innerHTML = `<header class="page-heading"><div><p class="eyebrow">SEGUIMIENTO VECINAL</p><h1>Incidencias</h1><p class="subtitle">Comunica una incidencia de tu comunidad y sigue su resolución.</p></div></header>
      <p id="incidents-error" class="form-error" role="alert" hidden></p>
      ${notifications.length ? `<section class="card" aria-labelledby="incident-notifications-title"><h2 id="incident-notifications-title">Avisos nuevos</h2><ul class="incident-notifications">${notifications.map(renderNotification).join("")}</ul></section>` : ""}
      ${
        managedCommunities.length
          ? `<section class="card" aria-labelledby="incident-metrics-title"><h2 id="incident-metrics-title">Indicadores de gestión</h2>
        <form data-action="metrics">
          <label>Comunidad<select name="communityId" required>${options(managedCommunities, managedCommunities[0][0])}</select></label>
          <label>Desde<input type="date" name="from"></label>
          <label>Hasta<input type="date" name="to"></label>
          <button class="btn-secondary" type="submit">Consultar métricas</button>
        </form>
        <div id="incident-metrics-result" aria-live="polite"></div>
      </section>`
          : ""
      }
      <section class="card" aria-labelledby="incident-create-title"><h2 id="incident-create-title">Comunicar una incidencia</h2>
        ${
          communityList.length
            ? `<form id="incident-create-form" data-action="create">
          <label>Comunidad<select name="communityId" required>${options(communityList, selectedCommunity)}</select></label>
          <label>Ubicación<select name="propertyId">${options(propertyOptions(selectedCommunity), "")}</select></label>
          <label>Categoría<select name="category" required>${options(Object.entries(CATEGORIES), "fontaneria")}</select></label>
          <label>Prioridad propuesta<select name="priority">${options(Object.entries(PRIORITIES), "normal")}</select></label>
          <label>Título<input name="title" minlength="3" maxlength="120" required></label>
          <label>Descripción<textarea name="description" minlength="5" maxlength="4000" required></textarea></label>
          <label>Foto (JPEG, PNG o WebP; máximo 10 MB)<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>
          <button class="btn-primary" type="submit">Enviar incidencia</button>
        </form>`
            : "<p>No tienes una comunidad vinculada con acceso para registrar incidencias.</p>"
        }
      </section>
      <section aria-labelledby="incident-list-title"><h2 id="incident-list-title">Incidencias visibles</h2>
        ${incidents.length ? incidents.map((incident) => renderIncident(incident, assigneesByCommunity)).join("") : "<p>Aún no hay incidencias que puedas consultar.</p>"}
      </section>`;
  } catch (error) {
    root.innerHTML = `<header class="page-heading"><div><h1>Incidencias</h1></div></header><p class="form-error" role="alert">${escapeHtml(error.message)}</p>`;
  } finally {
    loading = false;
  }
}
