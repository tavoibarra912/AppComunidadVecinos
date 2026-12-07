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
const OPEN_STATES = new Set(["new", "in_review", "assigned", "in_progress"]);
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
    <span class="incident-notification-icon" aria-hidden="true">!</span>
    <div class="incident-notification-copy">
      <strong>Aviso de incidencia</strong>
      <span>${escapeHtml(item.message)}</span>
    </div>
    <a class="secondary-button" href="#incidencias" data-open-incident="${escapeHtml(incident)}">Ver</a>
    <button type="button" class="secondary-button" data-read-notification="${escapeHtml(item.id)}">Marcar leído</button>
  </li>`;
}

function renderOverview(incidents) {
  const openCount = incidents.filter((incident) => OPEN_STATES.has(incident.state)).length;
  const resolvedCount = incidents.filter((incident) =>
    ["resolved", "closed"].includes(incident.state),
  ).length;
  return `<section class="incident-overview" aria-label="Resumen de incidencias visibles">
    <article class="incident-stat-card incident-stat-card--total">
      <span class="incident-stat-icon" aria-hidden="true">#</span>
      <div><span class="incident-stat-label">Incidencias visibles</span><strong>${incidents.length}</strong></div>
    </article>
    <article class="incident-stat-card incident-stat-card--open">
      <span class="incident-stat-icon" aria-hidden="true">↗</span>
      <div><span class="incident-stat-label">En seguimiento</span><strong>${openCount}</strong></div>
    </article>
    <article class="incident-stat-card incident-stat-card--resolved">
      <span class="incident-stat-icon" aria-hidden="true">✓</span>
      <div><span class="incident-stat-label">Resueltas o cerradas</span><strong>${resolvedCount}</strong></div>
    </article>
  </section>`;
}

function renderIncident(incident, assigneesByCommunity) {
  const community = state.communities.find((item) => item.id === incident.communityId);
  const property = state.properties.find((item) => item.id === incident.propertyId);
  const manager = canManage(incident.communityId);
  const reporter = incident.reporterId === state.currentUserId;
  const stateKey = Object.hasOwn(STATES, incident.state) ? incident.state : "new";
  const priorityKey = Object.hasOwn(PRIORITIES, incident.priority) ? incident.priority : "normal";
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
  return `<article class="incident-card incident-card--${stateKey}" id="incident-${escapeHtml(incident.id)}">
    <header class="incident-card-heading">
      <div class="incident-card-main">
        <div class="incident-card-kicker">
          <span class="incident-community">${escapeHtml(community?.name || "Comunidad")}</span>
          <span class="incident-category">${escapeHtml(CATEGORIES[incident.category] || incident.category)}</span>
        </div>
        <h3>${escapeHtml(incident.title)}</h3>
        <p class="incident-description">${escapeHtml(incident.description)}</p>
      </div>
      <span class="incident-status-badge incident-status-badge--${stateKey}">${escapeHtml(STATES[incident.state] || incident.state)}</span>
    </header>
    <p class="incident-meta">
      <span class="incident-priority incident-priority--${priorityKey}"><span class="incident-meta-label">Prioridad</span>${escapeHtml(PRIORITIES[incident.priority] || incident.priority)}</span>
      <span><span class="incident-meta-label">Ubicación</span>${escapeHtml(property?.plot || "Zona común")}</span>
      <span><span class="incident-meta-label">Enviada</span><time datetime="${escapeHtml(incident.createdAt)}">${escapeHtml(isoDate(incident.createdAt))}</time></span>
      ${incident.dueAt ? `<span><span class="incident-meta-label">Fecha objetivo</span>${escapeHtml(incident.dueAt)}</span>` : ""}
    </p>
    ${incident.rejectionReason ? `<p class="form-error">${escapeHtml(incident.rejectionReason)}</p>` : ""}
    ${reporter && incident.state === "resolved" ? `<div class="incident-card-actions"><button class="secondary-button" type="button" data-close-incident="${escapeHtml(incident.id)}">Cerrar incidencia</button></div>` : ""}
    ${attachments ? `<details class="incident-disclosure"><summary>Imágenes adjuntas <span>${incident.attachments.length}</span></summary><ul class="incident-attachment-list">${attachments}</ul></details>` : ""}
    <details class="incident-disclosure">
      <summary>Historial de actividad <span>${incident.events.length}</span></summary>
      <ol class="incident-timeline">${timeline || "<li>Sin actividad adicional.</li>"}</ol>
    </details>
    ${
      manager
        ? `<details class="incident-disclosure incident-management">
      <summary>Gestionar incidencia</summary>
      <form class="incident-management-form" data-action="update" data-incident-id="${escapeHtml(incident.id)}">
        <label>Estado<select name="state">${options(stateOptions, incident.state)}</select></label>
        <label>Prioridad<select name="priority">${options(priorityOptions, incident.priority)}</select></label>
        <label>Asignar a<select name="assignedTo">${options([["", "Sin asignar"], ...assignees.map((item) => [item.id, item.name])], incident.assignedTo)}</select></label>
        <label>Fecha objetivo<input type="date" name="dueAt" value="${escapeHtml(incident.dueAt || "")}"></label>
        <label class="incident-rejection-reason">Motivo de rechazo<input name="reason" maxlength="500" placeholder="Obligatorio al rechazar"></label>
        <div class="incident-form-actions"><button class="primary-button" type="submit">Guardar cambios</button></div>
      </form>
    </details>`
        : ""
    }
    <details class="incident-disclosure">
      <summary>Comentarios <span>${incident.comments.length}</span></summary>
      <ul class="incident-comments">${comments || "<li>Aún no hay comentarios.</li>"}</ul>
      ${
        !["closed", "rejected"].includes(incident.state)
          ? `<form class="incident-comment-form" data-action="comment" data-incident-id="${escapeHtml(incident.id)}">
        <label>Nuevo comentario<textarea name="body" minlength="2" maxlength="2000" required></textarea></label>
        <div class="incident-form-actions"><button class="secondary-button" type="submit">Enviar comentario</button></div>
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
  const rows = (items, key, labels = {}) =>
    items.length
      ? `<ul class="incident-metric-list">${items
          .map(
            (item) =>
              `<li><span>${escapeHtml(labels[item[key]] || item[key])}</span><strong>${escapeHtml(item.count)}</strong></li>`,
          )
          .join("")}</ul>`
      : '<p class="incident-metric-empty">Sin datos para el periodo.</p>';
  const report = document.querySelector("#incident-metrics-result");
  if (!report) return;
  const params = new URLSearchParams(metrics.filters);
  const recurrence = metrics.recurrence.length
    ? `<ul class="incident-metric-list">${metrics.recurrence
        .map((item) => {
          const property = state.properties.find((entry) => entry.id === item.locationId);
          const location =
            item.locationId === "common-area"
              ? "Zona común"
              : property?.plot || property?.name || "Ubicación";
          return `<li><span>${escapeHtml(location)} · ${escapeHtml(CATEGORIES[item.category] || item.category)}</span><strong>${escapeHtml(item.count)}</strong></li>`;
        })
        .join("")}</ul>`
    : '<p class="incident-metric-empty">Sin reincidencias en el periodo.</p>';
  const assignees = metrics.openByAssignee.length
    ? `<ul class="incident-metric-list">${metrics.openByAssignee
        .map(
          (item) =>
            `<li><span>${escapeHtml(item.name)}</span><strong>${escapeHtml(item.count)}</strong></li>`,
        )
        .join("")}</ul>`
    : '<p class="incident-metric-empty">No hay incidencias abiertas.</p>';
  const canExport =
    hasPermission("reports:read", metrics.filters.communityId) &&
    hasPermission("export:read") &&
    hasPermission("reports:export", metrics.filters.communityId);
  report.innerHTML = `<div class="incident-metric-summary">
      <article><span>Total del periodo</span><strong>${escapeHtml(metrics.totals.incidents)}</strong></article>
      <article><span>Abiertas</span><strong>${escapeHtml(metrics.totals.open)}</strong></article>
      <article><span>Fuera de plazo</span><strong>${escapeHtml(metrics.totals.overdue)}</strong></article>
    </div>
    <div class="incident-metrics-grid">
      <section class="incident-metric-block"><h3>Tiempos medios</h3>
        <ul class="incident-timing-list">
          <li><span>Primera respuesta</span><strong>${escapeHtml(timingLabel(metrics.timingsHours.firstResponse))}</strong></li>
          <li><span>Asignación</span><strong>${escapeHtml(timingLabel(metrics.timingsHours.assignment))}</strong></li>
          <li><span>Resolución</span><strong>${escapeHtml(timingLabel(metrics.timingsHours.resolution))}</strong></li>
        </ul>
      </section>
      <section class="incident-metric-block"><h3>Por categoría</h3>${rows(metrics.byCategory, "category", CATEGORIES)}</section>
      <section class="incident-metric-block"><h3>Por estado</h3>${rows(metrics.byState, "state", STATES)}</section>
      <section class="incident-metric-block"><h3>Por responsable</h3>${assignees}</section>
      <section class="incident-metric-block incident-metric-block--wide"><h3>Reincidencias por ubicación</h3>${recurrence}</section>
    </div>
    ${
      canExport
        ? `<div class="incident-metrics-footer">
      <a class="secondary-button" href="/api/incidents/metrics/export?${params.toString()}">Exportar métricas CSV</a>
    </div>`
        : ""
    }`;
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
  root.innerHTML = `<div class="incident-page">
    <header class="page-heading incident-page-heading">
      <div><p class="eyebrow">GESTIÓN VECINAL</p><div class="incident-title-row">
        <span class="page-title-icon" aria-hidden="true">!</span>
        <div><h1>Incidencias</h1><p class="subtitle">Comunica un problema de tu comunidad y sigue cada paso hasta su resolución.</p></div>
      </div></div>
      <span class="incident-heading-note">Atención y seguimiento</span>
    </header>
    <p class="incident-loading" role="status">Cargando incidencias…</p>
  </div>`;
  try {
    const [incidents, notifications] = await Promise.all([
      api.incidents("/"),
      api.incidents("/notifications"),
    ]);
    const communityList = communityOptions();
    const selectedCommunity = communityList[0]?.[0] || "";
    const managedCommunities = communityList.filter(
      ([communityId]) => canManage(communityId) && hasPermission("reports:read", communityId),
    );
    const assigneesByCommunity = await loadAssignees(incidents);
    root.innerHTML = `<div class="incident-page">
      <header class="page-heading incident-page-heading">
        <div><p class="eyebrow">GESTIÓN VECINAL</p><div class="incident-title-row">
          <span class="page-title-icon" aria-hidden="true">!</span>
          <div><h1>Incidencias</h1><p class="subtitle">Comunica un problema de tu comunidad y sigue cada paso hasta su resolución.</p></div>
        </div></div>
        <span class="incident-heading-note">Atención y seguimiento</span>
      </header>
      ${renderOverview(incidents)}
      <p id="incidents-error" class="form-error" role="alert" hidden></p>
      ${
        notifications.length
          ? `<section class="incident-panel incident-notifications-panel" aria-labelledby="incident-notifications-title">
        <div class="incident-section-heading"><div><p class="eyebrow">ACTUALIZACIONES</p><h2 id="incident-notifications-title">Avisos nuevos</h2></div><span class="incident-section-count">${notifications.length}</span></div>
        <ul class="incident-notifications">${notifications.map(renderNotification).join("")}</ul>
      </section>`
          : ""
      }
      ${
        managedCommunities.length
          ? `<section class="incident-panel incident-metrics-panel" aria-labelledby="incident-metrics-title">
        <div class="incident-section-heading"><div><p class="eyebrow">PANEL DE CONTROL</p><h2 id="incident-metrics-title">Indicadores de gestión</h2><p>Analizá tiempos de respuesta, vencimientos y reincidencias.</p></div></div>
        <form class="incident-filter-form" data-action="metrics">
          <label><span>Comunidad</span><select name="communityId" required>${options(managedCommunities, managedCommunities[0][0])}</select></label>
          <label><span>Desde</span><input type="date" name="from" aria-label="Desde"></label>
          <label><span>Hasta</span><input type="date" name="to" aria-label="Hasta"></label>
          <button class="secondary-button" type="submit">Consultar métricas</button>
        </form>
        <div id="incident-metrics-result" class="incident-metrics-result" aria-live="polite"></div>
      </section>`
          : ""
      }
      <section class="incident-panel incident-create-panel" aria-labelledby="incident-create-title">
        <div class="incident-section-heading"><div><p class="eyebrow">NUEVO REPORTE</p><h2 id="incident-create-title">Comunicar una incidencia</h2><p>Contanos qué ocurre para que podamos gestionarlo.</p></div></div>
        ${
          communityList.length
            ? `<form id="incident-create-form" class="incident-form-grid" data-action="create">
          <label><span>Comunidad</span><select name="communityId" required>${options(communityList, selectedCommunity)}</select></label>
          <label><span>Ubicación</span><select name="propertyId">${options(propertyOptions(selectedCommunity), "")}</select></label>
          <label><span>Categoría</span><select name="category" required>${options(Object.entries(CATEGORIES), "fontaneria")}</select></label>
          <label><span>Prioridad propuesta</span><select name="priority">${options(Object.entries(PRIORITIES), "normal")}</select></label>
          <label class="incident-form-grid-wide"><span>Título</span><input name="title" minlength="3" maxlength="120" placeholder="Ej.: Avería en el ascensor" required></label>
          <label class="incident-form-grid-wide"><span>Descripción</span><textarea name="description" minlength="5" maxlength="4000" placeholder="Describí brevemente el problema y dónde ocurre…" required></textarea></label>
          <label class="incident-file-field incident-form-grid-wide"><span>Foto (JPEG, PNG o WebP, hasta 10 MB)</span><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>
          <div class="incident-form-actions incident-form-grid-wide"><button class="primary-button" type="submit">Enviar incidencia</button></div>
        </form>`
            : '<p class="incident-empty">No tenés una comunidad vinculada con acceso para registrar incidencias.</p>'
        }
      </section>
      <section class="incident-list-section" aria-labelledby="incident-list-title">
        <div class="incident-section-heading incident-list-heading"><div><p class="eyebrow">SEGUIMIENTO</p><h2 id="incident-list-title">Incidencias visibles</h2><p>Consultá el estado y las actualizaciones de cada reporte.</p></div><span class="incident-section-count">${incidents.length}</span></div>
        ${incidents.length ? incidents.map((incident) => renderIncident(incident, assigneesByCommunity)).join("") : '<div class="incident-empty"><span aria-hidden="true">✓</span><h3>Todo al día</h3><p>Aún no hay incidencias para consultar. Los nuevos reportes aparecerán aquí.</p></div>'}
      </section>
    </div>`;
  } catch (error) {
    root.innerHTML = `<div class="incident-page"><header class="page-heading incident-page-heading"><div><p class="eyebrow">GESTIÓN VECINAL</p><h1>Incidencias</h1></div></header><p class="form-error" role="alert">${escapeHtml(error.message)}</p></div>`;
  } finally {
    loading = false;
  }
}
