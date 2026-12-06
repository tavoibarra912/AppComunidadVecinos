import { state, refreshState, hasPermission } from "../state.js";
import { escapeHtml as h } from "../html.js";
import { dashboardData } from "../dashboard-data.js";
import { effectiveBrand, readInjectedBrand } from "../brand.js";
import { navigateToSection } from "./navigation.js";
import { openOwnerEditor, openOwnerDetail } from "./propietarios.js";
import { openCommunityEditor, openCommunityDetail } from "./comunidades.js";
import { openTenantDetail } from "./inquilinos.js";
import { openAdminInbox, openOwnerInbox } from "./notificaciones.js";
import {
  getCommunicationSnapshot,
  refreshCommunication,
  openCommunicationPost,
  openCommunicationComposer,
} from "./communication.js";
import { api } from "../api.js";
import { toast } from "../utils.js";

const root = document.querySelector("#home-dashboard");
let refreshing = false,
  lastUser = null,
  feeSummary = null,
  feeSummaryKey = "",
  feeSummaryLoading = false,
  selectedCommunity = "";
const number = (value) => new Intl.NumberFormat("es-ES").format(value);
const money = (cents) =>
  new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "EUR",
  }).format((Number(cents) || 0) / 100);
const date = (value) =>
  new Date(value).toLocaleString("es-ES", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const shortDate = (value) =>
  value
    ? new Date(`${value}T00:00:00`).toLocaleDateString("es-ES", {
        dateStyle: "medium",
      })
    : "—";
const button = (label, action, id = "", primary = false) =>
  `<button type="button" class="${primary ? "primary-button" : "secondary-button"}" data-dashboard-action="${action}" ${id ? `data-id="${h(id)}"` : ""}>${h(label)}</button>`;
// Iconos de acción: los mismos que el menú lateral y el título de cada pantalla.
const ICONS = {
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  communities:
    '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
  owners:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  posts: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  fees: '<path d="M4 10h12"/><path d="M4 14h9"/><path d="M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
};
const iconAction = (label, action, icon, kind = "btn-info") =>
  `<button type="button" class="icon-action-btn ${kind} btn-lg" data-dashboard-action="${action}" aria-label="${h(label)}" title="${h(label)}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon]}</svg></button>`;
function metric(label, value, description, action, enabled = true) {
  return `<article class="dashboard-metric"><span>${h(label)}</span><strong>${h(typeof value === "number" ? number(value) : value)}</strong><div class="dashboard-metric-footer"><p>${h(description)}</p>${action && enabled ? iconAction("Ver detalle", action, "eye", "btn-info") : ""}</div></article>`;
}
function documentChart(d) {
  const total = d.documentChart.reduce((n, row) => n + row.value, 0);
  if (!total)
    return `<div class="dashboard-empty"><strong>No hay documentación registrada en este ámbito</strong><p>El gráfico se completará con expedientes y archivos disponibles para tu cuenta.</p></div>`;
  let offset = 0;
  const rings = d.documentChart
    .filter((row) => row.value)
    .map((row) => {
      const percent = (row.value / total) * 100;
      const circle = `<circle cx="60" cy="60" r="47" pathLength="100" class="dashboard-segment segment-${row.key}" stroke-dasharray="${percent} ${100 - percent}" stroke-dashoffset="${-offset}"/>`;
      offset += percent;
      return circle;
    })
    .join("");
  return `<div class="dashboard-document-chart"><div class="dashboard-donut"><svg viewBox="0 0 120 120" role="img" aria-label="${h(d.documentChart.map((row) => `${row.label}: ${row.value}`).join(", "))}"><title>Estado documental registrado</title>${rings}</svg><div><strong>${number(total)}</strong><span>${d.docOwners.length ? "expedientes" : "documentos"}</span></div></div><ul class="dashboard-legend">${d.documentChart.map((row) => `<li><span class="dashboard-dot segment-${row.key}" aria-hidden="true"></span><span>${h(row.label)}</span><strong>${number(row.value)}</strong></li>`).join("")}</ul></div>`;
}
function propertyChart(d) {
  if (!d.properties.length)
    return '<div class="dashboard-empty"><strong>No hay inmuebles vinculados en este ámbito</strong><p>El gráfico mostrará las unidades registradas por tipo de inmueble.</p></div>';
  return `<div class="dashboard-bars">${d.propertyTypes
    .filter((row) => row.value)
    .map(
      (row) =>
        `<div class="dashboard-bar"><span>${h(row.label)}</span><progress max="${d.properties.length}" value="${row.value}" aria-label="${h(`${row.label}: ${row.value} de ${d.properties.length} inmuebles`)}"></progress><strong>${number(row.value)}</strong></div>`,
    )
    .join(
      "",
    )}</div><p class="dashboard-caption">${number(d.properties.length)} inmuebles registrados en el ámbito seleccionado.</p>`;
}
function postList(items, agenda = false) {
  return items
    .map(
      (p) =>
        `<button type="button" class="dashboard-post" data-dashboard-action="post" data-id="${h(p.id)}"><span class="dashboard-post-type">${h(p.type === "meeting" ? "Reunión" : p.type === "event" ? "Evento" : "Aviso")}${p.recipient && !p.recipient.readAt ? " · Sin leer" : ""}</span><strong>${h(p.title)}</strong><span>${h(p.communityName)} · ${h(date(agenda ? p.startsAt : p.updatedAt || p.publishAt))}</span>${agenda && p.meeting?.location ? `<small>${h(p.meeting.location)}</small>` : ""}</button>`,
    )
    .join("");
}
function feeAccess() {
  return hasPermission("fee:read") || hasPermission("fee:manage");
}
function feeKey() {
  return `${state.currentUserId || ""}|${state.loadedAt || ""}|${selectedCommunity}`;
}
function feeSummaryBody(personal) {
  if (!feeAccess()) return "";
  if (feeSummaryKey !== feeKey() || !feeSummary)
    return `<div class="dashboard-finance-loading" role="status"><strong>Cargando la situación de cuotas…</strong><p>Consultando recibos, cobros y vencimientos del ámbito seleccionado.</p></div>`;
  if (!feeSummary.accessible || feeSummary.error)
    return `<div class="dashboard-empty"><strong>No se pudo cargar la situación de cuotas</strong><p>Actualiza los datos del panel para volver a intentarlo.</p></div>`;
  const totals = feeSummary.totals || {},
    counts = feeSummary.counts || {};
  if (!counts.receipts)
    return `<div class="dashboard-empty"><strong>${personal ? "Todavía no tienes recibos emitidos" : "Todavía no hay recibos emitidos en este ámbito"}</strong><p>${personal ? "Cuando la administración emita una cuota, podrás consultarla aquí y en Mis cuotas." : "Configura el acuerdo de cuotas y emite el primer periodo para empezar a ver los importes."}</p></div>`;
  if (personal) {
    const next = feeSummary.nextDue || feeSummary.oldestOverdue,
      oldest = feeSummary.oldestOverdue;
    return `<div class="dashboard-finance-grid">
      <article class="dashboard-finance-kpi"><span>Pendiente</span><strong>${money(totals.pending)}</strong><small>${counts.withBalance} ${counts.withBalance === 1 ? "recibo con saldo" : "recibos con saldo"}</small></article>
      <article class="dashboard-finance-kpi ${totals.overdue ? "is-warning" : ""}"><span>Vencido</span><strong>${money(totals.overdue)}</strong><small>${counts.overdue ? `${counts.overdue} ${counts.overdue === 1 ? "recibo vencido" : "recibos vencidos"}${oldest ? ` · desde ${shortDate(oldest.dueDate)}` : ""}` : "Sin recibos vencidos"}</small></article>
      <article class="dashboard-finance-kpi"><span>Vencimiento</span><strong>${next ? shortDate(next.dueDate) : "—"}</strong><small>${next ? `${money(next.outstanding)} · ${h(next.property)}${feeSummary.nextDue ? "" : " · vencido"}` : "Sin vencimientos pendientes"}</small></article>
      <article class="dashboard-finance-kpi"><span>Pagado</span><strong>${money(totals.paid)}</strong><small>${counts.paid} ${counts.paid === 1 ? "recibo pagado" : "recibos pagados"}</small></article>
    </div>
    <p class="dashboard-caption">${totals.credit ? `Saldo a favor: ${money(totals.credit)}. ` : ""}Los importes corresponden a tus recibos visibles en el ámbito seleccionado.</p>`;
  }
  const { nextDue, oldestOverdue } = feeSummary;
  const deadlineSummary = nextDue
    ? `Próximo vencimiento: ${shortDate(nextDue.dueDate)} · ${money(nextDue.outstanding)} (${h(nextDue.property)}).`
    : "Sin próximos vencimientos.";
  const overdueSummary = counts.overdue
    ? `${counts.overdue === 1 ? "Queda 1 recibo vencido" : `Quedan ${counts.overdue} recibos vencidos`} por ${money(totals.overdue)}${oldestOverdue ? ` · el más antiguo venció el ${shortDate(oldestOverdue.dueDate)}` : ""}. `
    : "";
  return `<div class="dashboard-finance-grid">
    <article class="dashboard-finance-kpi"><span>Emitido</span><strong>${money(totals.issued)}</strong><small>${counts.receipts} ${counts.receipts === 1 ? "recibo" : "recibos"}</small></article>
    <article class="dashboard-finance-kpi"><span>Cobrado</span><strong>${money(totals.paid)}</strong><small>${feeSummary.collectionRate || 0}% del emitido</small></article>
    <article class="dashboard-finance-kpi"><span>Pendiente</span><strong>${money(totals.pending)}</strong><small>${counts.withBalance} ${counts.withBalance === 1 ? "recibo con saldo" : "recibos con saldo"}</small></article>
    <article class="dashboard-finance-kpi ${totals.overdue ? "is-warning" : ""}"><span>Vencido</span><strong>${money(totals.overdue)}</strong><small>${counts.overdue ? `${counts.overdue} ${counts.overdue === 1 ? "recibo" : "recibos"}${totals.dueSoon ? ` · ${money(totals.dueSoon)} por vencer en 7 días` : " · requiere seguimiento"}` : totals.dueSoon ? `${money(totals.dueSoon)} por vencer en 7 días` : "Sin recibos vencidos"}</small></article>
  </div>
  <div class="dashboard-finance-progress" role="img" aria-label="Cobrado ${feeSummary.collectionRate || 0}% del importe emitido"><span style="width:${Math.min(100, Math.max(0, feeSummary.collectionRate || 0))}%"></span></div>
  <p class="dashboard-caption">${overdueSummary}${deadlineSummary} ${counts.proofsPending ? `${counts.proofsPending} ${counts.proofsPending === 1 ? "justificante pendiente" : "justificantes pendientes"} de revisión. ` : ""}${totals.credit ? `Saldo a favor: ${money(totals.credit)}.` : ""}</p>`;
}
function feeSection(personal) {
  return `<section class="dashboard-panel dashboard-finance" id="dashboard-finance" data-personal="${personal}">
    <div class="dashboard-panel-heading dashboard-finance-heading">
      <div><h2>${personal ? "Mis cuotas" : "Situación de cuotas"}</h2><p>${personal ? "Recibos, vencimientos y pagos de tus inmuebles." : "Emitido, cobrado y pendiente en el ámbito seleccionado."}</p></div>
      ${iconAction(personal ? "Ver mis cuotas" : "Abrir cuotas", "fees", "fees")}
    </div>
    <div id="dashboard-finance-body">${feeSummaryBody(personal)}</div>
  </section>`;
}
function updateFeeSection() {
  const section = root?.querySelector("#dashboard-finance"),
    body = section?.querySelector("#dashboard-finance-body");
  if (body) body.innerHTML = feeSummaryBody(section.dataset.personal === "true");
}
function ensureFeeSummary() {
  if (!feeAccess() || feeSummaryLoading) return;
  const key = feeKey();
  if (feeSummaryKey === key) return;
  feeSummaryLoading = true;
  api
    .fees(
      `/summary${selectedCommunity ? `?communityId=${encodeURIComponent(selectedCommunity)}` : ""}`,
    )
    .then((data) => {
      if (feeKey() === key) {
        feeSummary = data;
        feeSummaryKey = key;
      }
    })
    .catch(() => {
      if (feeKey() === key) {
        feeSummary = { accessible: false, error: true };
        feeSummaryKey = key;
      }
    })
    .finally(() => {
      feeSummaryLoading = false;
      updateFeeSection();
      if (feeKey() !== key) ensureFeeSummary();
    });
}

export function renderHomeDashboard() {
  if (!root || !state.currentUserId) return;
  if (lastUser !== state.currentUserId) {
    lastUser = state.currentUserId;
    selectedCommunity = "";
    feeSummary = null;
    feeSummaryKey = "";
  }
  const snapshot = getCommunicationSnapshot();
  const all = dashboardData(state, snapshot);
  if (selectedCommunity && !all.communities.some((c) => c.id === selectedCommunity)) {
    selectedCommunity = "";
    feeSummaryKey = "";
  }
  const d = dashboardData(state, snapshot, selectedCommunity);
  const now = new Date(),
    brand = effectiveBrand(state.settings?.marca || readInjectedBrand(), state);
  const canManage = d.communities.some(
    (c) => hasPermission("community:manage", c.id) || hasPermission("comm:publicar", c.id),
  );
  const needsAttention = d.ownerStates.none + d.ownerStates.incomplete + d.ownerStates.rejected;
  const ownContractMode = d.personal && d.tenants.length > 0;
  const metrics = [
    metric(
      d.personal ? "Mis comunidades" : "Comunidades",
      d.communities.length,
      "Comunidades vinculadas al ámbito visible",
      "communities",
    ),
    metric(
      d.personal ? "Mis inmuebles" : "Inmuebles",
      d.properties.length,
      "Unidades registradas, sin duplicar titulares",
      "properties",
      hasPermission("property:read"),
    ),
    d.personal
      ? metric(
          ownContractMode ? "Contratos activos" : "Mis perfiles de propietario",
          ownContractMode ? d.contracts.active : d.owners.length,
          ownContractMode
            ? `${d.contracts.upcoming} próximos · ${d.contracts.ended} finalizados${d.contracts.unknown ? ` · ${d.contracts.unknown} sin fechas válidas` : ""}`
            : "Perfiles vinculados a tu cuenta",
          ownContractMode ? (d.ownTenants.length ? "contract" : "tenants") : "profile",
          ownContractMode || d.ownOwners.length > 0,
        )
      : metric(
          "Propietarios",
          d.owners.length,
          "Personas con acceso autorizado en este ámbito",
          "owners",
          hasPermission("owner:read"),
        ),
    d.personal
      ? metric(
          d.docOwners.length ? "Expedientes por completar" : "Documentos de contrato",
          d.docOwners.length ? needsAttention : d.tenantDocuments.length,
          d.docOwners.length
            ? "Sin archivos, incompletos o con correcciones"
            : "Archivos adjuntos registrados",
          "profile",
          d.docOwners.length > 0,
        )
      : metric(
          "Contratos activos",
          d.contracts.active,
          `${d.contracts.upcoming} próximos · ${d.contracts.ended} finalizados${d.contracts.unknown ? ` · ${d.contracts.unknown} sin fechas válidas` : ""}`,
          "tenants",
          hasPermission("tenant:read"),
        ),
    d.personal
      ? metric(
          "Avisos sin leer",
          d.ownerUnread,
          "Avisos sobre tu documentación y gestiones",
          "owner-inbox",
          hasPermission("owner_notification:read"),
        )
      : metric(
          "Expedientes en revisión",
          d.ownerStates.pending,
          "Tres archivos aportados; falta aprobación completa",
          "owners",
          hasPermission("owner:read"),
        ),
    metric(
      "Comunicaciones sin leer",
      snapshot ? d.unreadPosts : "—",
      snapshot ? "Avisos dirigidos a tu cuenta" : "Comunicaciones todavía sin cargar",
      "communications",
    ),
  ];
  const actions = [];
  if (hasPermission("community:create"))
    actions.push(iconAction("Nueva comunidad", "new-community", "communities", "btn-add"));
  if (hasPermission("owner:create"))
    actions.push(iconAction("Nuevo propietario", "new-owner", "owners", "btn-add"));
  if (canManage) actions.push(iconAction("Nueva publicación", "new-post", "posts", "btn-add"));
  if (d.personal) {
    if (d.communities.length)
      actions.push(
        button(
          d.communities.length === 1 ? "Ver mi comunidad" : "Ver mis comunidades",
          "community-view",
          "",
          true,
        ),
      );
    if (d.ownOwners.length) actions.push(button("Mi expediente", "profile"));
    if (d.ownTenants.length) actions.push(button("Mi contrato", "contract"));
    if (!actions.length) actions.push(button("Ver mi cuenta", "account", "", true));
  }
  const inboxAction = d.personal ? "owner-inbox" : "admin-inbox";
  const inboxAllowed = d.personal
    ? hasPermission("owner_notification:read")
    : hasPermission("admin_notification:read");
  const inboxCount = d.personal ? d.ownerUnread : d.adminUnread;
  const communityFilter =
    all.communities.length > 1
      ? `<label class="dashboard-filter"><span>Filtrar por comunidad</span><select id="dashboard-community"><option value="">Todas las comunidades</option>${all.communities.map((c) => `<option value="${h(c.id)}"${c.id === selectedCommunity ? " selected" : ""}>${h(c.name || c.nombre || "Comunidad")}</option>`).join("")}</select></label>`
      : "";
  root.innerHTML = `<div class="dashboard-heading"><div><p class="eyebrow">${h(d.personal ? "MI ÁREA PERSONAL" : "PANEL DE GESTIÓN")}</p><div class="page-title-row"><span class="page-title-icon" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path><path d="M9 22V12h6v10"></path></svg></span><h1 id="home-greeting-title">${h(`Hola, ${d.user?.nombre || d.user?.usuario || "vecino"}`)}</h1></div><p>${h(brand.nombre)} · ${h(d.personal ? "Tus perfiles, documentación y novedades de comunidad." : "Registros y gestiones dentro de tu ámbito de acceso.")}</p></div><div class="dashboard-date"><strong>${now.getDate()}</strong><span>${h(now.toLocaleDateString("es-ES", { month: "long", year: "numeric" }))}</span></div></div>
    <div class="dashboard-toolbar">${communityFilter}<div class="dashboard-toolbar-actions"><p class="dashboard-scope-hint">${selectedCommunity ? "Mostrando los datos de la comunidad seleccionada." : "Mostrando los datos de tus comunidades."}${state.loadedAt ? ` Actualizado: ${h(date(state.loadedAt))}.` : ""}</p><div class="dashboard-actions">${actions.join("")}</div>${iconAction(refreshing ? "Actualizando…" : "Actualizar datos", "refresh", "refresh")}</div></div>
    ${d.personal && !d.ownOwners.length && !d.ownTenants.length ? '<div class="dashboard-callout"><strong>Tu perfil todavía está pendiente de vinculación</strong><p>Un administrador debe asociar tu cuenta con tu perfil de propietario o inquilino. Las métricas aparecerán cuando existan registros vinculados.</p></div>' : ""}
    <div class="dashboard-metrics">${metrics.join("")}</div>
    ${feeAccess() ? feeSection(d.personal) : ""}
    <div class="dashboard-chart-grid"><section class="dashboard-panel"><div class="dashboard-panel-heading"><h2>${d.docOwners.length ? "Estado de los expedientes" : "Documentación registrada"}</h2><p>${d.docOwners.length ? "Clasificación según archivos reales y revisión administrativa." : "Archivos de contrato disponibles para tu cuenta."}</p></div>${documentChart(d)}<p class="dashboard-caption">Fuente: documentación de los registros visibles. Los documentos de ejemplo no se consideran acreditaciones.</p></section><section class="dashboard-panel"><div class="dashboard-panel-heading"><h2>Distribución de inmuebles</h2><p>Recuento por tipo de unidad registrada.</p></div>${propertyChart(d)}</section></div>
    <div class="dashboard-chart-grid"><section class="dashboard-panel"><div class="dashboard-panel-heading"><h2>Gestiones a revisar</h2><p>Accesos directos según tus permisos.</p></div><div class="dashboard-tasks">${inboxAllowed ? `<button type="button" data-dashboard-action="${inboxAction}"><span><strong>${inboxCount ? `${inboxCount} avisos sin leer` : "Buzón sin avisos pendientes"}</strong><small>${d.personal ? "Respuestas sobre tus documentos y gestiones" : "Documentación y gestiones de propietarios"}</small></span><span aria-hidden="true">→</span></button>` : ""}${d.docOwners.length ? `<button type="button" data-dashboard-action="${d.personal ? "profile" : "owners"}"><span><strong>${d.personal ? `${needsAttention} expedientes por completar` : `${d.ownerStates.pending} expedientes en revisión`}</strong><small>${d.personal ? "Revisa archivos pendientes o correcciones" : `${d.ownerStates.rejected} con correcciones · ${d.ownerStates.incomplete + d.ownerStates.none} sin completar`}</small></span><span aria-hidden="true">→</span></button>` : ""}<button type="button" data-dashboard-action="communications"><span><strong>Tablón y reuniones</strong><small>${snapshot ? `${d.publishedCount} publicaciones en este ámbito` : "Abre el tablón para consultar las comunicaciones"}</small></span><span aria-hidden="true">→</span></button>${d.communities.length ? `<button type="button" data-dashboard-action="statutes"><span><strong>Estatutos de la comunidad</strong><small>${hasPermission("community:manage", d.communities[0].id) ? "Sube o actualiza los estatutos vigentes" : "Consulta los estatutos publicados"}</small></span><span aria-hidden="true">→</span></button>` : ""}</div></section><section class="dashboard-panel"><div class="dashboard-panel-heading"><h2>Próximos eventos y reuniones</h2><p>Convocatorias vigentes y actividades en curso.</p></div>${d.agenda.length ? postList(d.agenda, true) : `<div class="dashboard-empty"><strong>${snapshot ? "No hay actividades próximas registradas" : "Agenda todavía sin cargar"}</strong><p>${snapshot ? "Los eventos y reuniones publicados aparecerán aquí con su fecha." : "Actualiza el panel o abre Comunicación para consultar la agenda."}</p></div>`}</section></div>
    <section class="dashboard-panel"><div class="dashboard-panel-heading"><h2>Últimas publicaciones</h2><p>Avisos publicados en tus comunidades, ordenados por actualización.</p></div><div class="dashboard-recent">${d.recent.length ? postList(d.recent) : `<p class="dashboard-caption">${snapshot ? "Todavía no hay publicaciones disponibles en este ámbito." : "Comunicaciones pendientes de carga."}</p>`}</div></section>`;
  root.querySelector('[data-dashboard-action="refresh"]').disabled = refreshing;
  if (feeAccess()) ensureFeeSummary();
}
root?.addEventListener("click", async (event) => {
  const control = event.target.closest("[data-dashboard-action]");
  if (!control || control.disabled) return;
  const action = control.dataset.dashboardAction,
    d = dashboardData(state, getCommunicationSnapshot(), selectedCommunity);
  try {
    switch (action) {
      case "refresh":
        refreshing = true;
        renderHomeDashboard();
        try {
          await Promise.all([refreshState(), refreshCommunication()]);
          toast("Datos del panel actualizados.");
        } finally {
          refreshing = false;
          renderHomeDashboard();
        }
        break;
      case "communities":
        navigateToSection("#comunidades");
        break;
      case "fees":
        navigateToSection(d.personal ? "#cuotas?vista=personal" : "#cuotas");
        break;
      case "community-view":
        if (d.communities.length === 1) openCommunityEditor(d.communities[0].id, "details", true);
        else navigateToSection("#comunidades");
        break;
      case "properties":
        navigateToSection("#inmuebles");
        break;
      case "owners":
        navigateToSection("#propietarios");
        break;
      case "tenants":
        navigateToSection("#inquilinos");
        break;
      case "communications":
        navigateToSection("#comunicacion");
        break;
      case "statutes": {
        const community = d.communities[0];
        if (!community) navigateToSection("#comunidades");
        else if (hasPermission("community:manage", community.id))
          openCommunityEditor(community.id, "statutes");
        else openCommunityDetail(community.id, "statutes");
        break;
      }
      case "new-community":
        openCommunityEditor();
        break;
      case "new-owner":
        openOwnerEditor();
        break;
      case "new-post":
        await openCommunicationComposer();
        break;
      case "post":
        await openCommunicationPost(control.dataset.id);
        break;
      case "profile":
        if (d.ownOwners.length)
          openOwnerDetail(
            (d.owners.find((o) => o.userId === state.currentUserId) || d.ownOwners[0]).id,
          );
        else navigateToSection("#propietarios");
        break;
      case "contract": {
        const t =
          d.tenants.find((t) => t.userId === state.currentUserId) ||
          d.ownTenants[0] ||
          d.tenants[0];
        if (t) openTenantDetail(t.ownerId, t.id);
        break;
      }
      case "owner-inbox":
        openOwnerInbox();
        break;
      case "admin-inbox":
        openAdminInbox();
        break;
      case "account":
        document.querySelector("#account-menu-profile").click();
        break;
    }
  } catch (error) {
    toast(error.message);
  }
});
root?.addEventListener("change", (event) => {
  if (event.target.id !== "dashboard-community") return;
  selectedCommunity = event.target.value;
  feeSummary = null;
  feeSummaryKey = "";
  renderHomeDashboard();
});
for (const name of ["communications:updated", "notifications:updated"])
  window.addEventListener(name, () => {
    if (state.currentUserId) renderHomeDashboard();
  });
