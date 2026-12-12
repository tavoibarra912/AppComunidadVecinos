import { createExportDropdown } from "../export-client.js";
import { api } from "../api.js";
import { state, getCurrentUser, hasPermission, refreshState } from "../state.js";
import { escapeHtml as esc, richTextHtml, htmlToText } from "../html.js";
import { buildAssessmentEditor } from "./assessment-editor.js";
import { buildServiceEditor } from "./service-editor.js";
import { toast, hayCambiosSinGuardar } from "../utils.js";
import { coefficientCensus, coefficientCensusText } from "../coefficient-census.js";

const money = (cents) =>
  new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cents / 100);
const amount = (cents) => (cents / 100).toFixed(2);
const date = (value) => (value ? value.slice(0, 10).split("-").reverse().join("/") : "—");
const labels = {
  paid: "Pagado",
  partial: "Pago parcial",
  overdue: "Vencido",
  pending: "Pendiente",
  cancelled: "Anulado",
};
const assessmentLabels = {
  purged: "Recibos purgados",
  rectification: "Pendiente de rectificación",
  draft: "Borrador",
  active: "En curso",
  collected: "Cobrada",
  cancelled: "Anulada",
};
const installmentLabels = {
  purged: "Recibos purgados",
  rectification: "Pendiente de rectificación",
  pending: "Sin emitir",
  issued: "Emitido",
  partial: "Pago parcial",
  paid: "Pagado",
  overdue: "Vencido",
  cancelled: "Anulado",
};
const serviceLabels = {
  luz: "Luz",
  agua: "Agua",
  gas: "Gas",
  gasoleo: "Gasóleo",
};
const serviceMethods = {
  coefficient: "Por coeficiente de participación",
  reading: "Por lecturas de contador",
  mixed: "Mixto: parte fija y parte variable",
  manual: "Importes manuales por inmueble",
};
const serviceBillings = {
  receipts: "Emitir un recibo por inmueble",
  informative: "Solo reparto informativo, sin deuda",
};
const serviceStatusLabels = {
  rectification: "Pendiente de rectificación",
  draft: "Borrador",
  issued: "Emitido",
  informative: "Solo reparto",
  partial: "Pago parcial",
  paid: "Pagado",
  overdue: "Vencido",
  cancelled: "Anulado",
};
const methods = {
  transfer: "Transferencia",
  deposit: "Ingreso en cuenta",
  direct_debit: "Domiciliación confirmada",
};
const contexts = new Map();
const icons = {
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  delete:
    '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  close: '<path d="m18 6-12 12M6 6l12 12"/>',
  void: '<circle cx="12" cy="12" r="9"/><path d="m5.64 5.64 12.72 12.72"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  remove: '<path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  save: '<path d="m5 12 4 4L19 6"/>',
  // El disquete es el icono de guardado del resto de la app.
  disk: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  applyReceipt:
    '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6"/><path d="M12 15v4m0 0 2-2m-2 2-2-2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  // Icono de Cuotas (el mismo del menú lateral) para el acceso a esa pantalla.
  fees: '<path d="M4 10h12"/><path d="M4 14h9"/><path d="M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2"/>',
};
function iconButton(label, action, kind = "add", icon = kind, primary = false) {
  const node = button("", action, primary);
  node.className = `icon-action-btn btn-${kind}`;
  node.title = label;
  node.setAttribute("aria-label", label);
  node.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[icon]}</svg>`;
  return node;
}
// Acción de tabla solo con icono, con el mismo tamaño que los botones de alta.
function iconAction(label, action, kind, icon = kind) {
  const node = iconButton(label, action, kind, icon);
  node.classList.add("btn-lg");
  return node;
}
// Mismo paginador con chevrones que usan las tablas del resto de la app.
function pagerIcon(name) {
  const points = name === "previous" ? "15 18 9 12 15 6" : "9 18 15 12 9 6";
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${points}"></polyline></svg>`;
}
function tabBar(parent, items, active, select, label) {
  const nav = el("nav", undefined, "community-editor-tabs fee-tabs");
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", label);
  const controls = items.map(([id, label]) => {
    const node = button(label, () => select(id));
    node.className = `community-editor-tab${id === active ? " active" : ""}`;
    node.setAttribute("role", "tab");
    node.setAttribute("aria-selected", String(id === active));
    node.tabIndex = id === active ? 0 : -1;
    node.dataset.tab = id;
    nav.append(node);
    return node;
  });
  nav.addEventListener("keydown", (event) => {
    const index = controls.indexOf(event.target);
    if (index < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? controls.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + controls.length) % controls.length;
    controls[next].click();
    parent.querySelector(`[role="tab"][data-tab="${items[next][0]}"]`)?.focus();
  });
  parent.append(nav);
  return nav;
}
let dialog = null,
  dialogVersion = 0,
  dialogOpener = null,
  lastFocusOutsideDialog = null;
// Se registra desde la carga del módulo: el foco del disparador llega antes de
// que exista el <dialog>, y al abrirlo el navegador puede moverlo a su interior.
document.addEventListener(
  "focusin",
  (event) => {
    if (!dialog || !dialog.contains(event.target)) lastFocusOutsideDialog = event.target;
  },
  true,
);
let fieldSequence = 0,
  pageKey = "",
  pageLoadedAt = "";
export function feeNavigation() {
  const user = getCurrentUser();
  const role = state.roles.find((r) => r.nombre === user?.rol || r.id === user?.rol);
  const staff =
    !!user && role?.nombre !== "user" && (hasPermission("fee:read") || hasPermission("fee:manage"));
  const personal =
    !!user && hasPermission("fee:read") && state.owners.some((o) => o.userId === user.id);
  return {
    staff,
    personal,
    visible: staff || personal,
    title: staff ? "Cuotas" : "Mis cuotas",
  };
}
function feeRoute(params) {
  return `/cuotas${params.size ? `?${params}` : ""}`;
}
function currentFeeParams() {
  return new URLSearchParams(window.location.search || window.location.hash.split("?")[1]);
}
function navigateFeeRoute(params = new URLSearchParams()) {
  window.history.pushState({ route: "cuotas" }, "", feeRoute(params));
  window.dispatchEvent(new PopStateEvent("popstate"));
}
export function mountFeeShortcut(root, kind, id) {
  if (!root) return;
  root.replaceChildren();
  root.className = "fee-shortcut";
  if (!id || !feeNavigation().visible) return;
  // Texto y botón en la misma línea, alineados verticalmente.
  const row = el("div", undefined, "fee-shortcut-row");
  info(row, "Los recibos, cobros y pendientes se consultan en la pantalla de Cuotas.");
  const label =
    kind === "community"
      ? "Abrir cuotas de esta comunidad"
      : kind === "owner"
        ? "Abrir cuotas del propietario"
        : kind === "property"
          ? "Abrir cuotas del inmueble"
          : "Abrir cuotas del inquilino";
  const link = el("a", "", "icon-action-btn btn-info btn-lg");
  link.title = label;
  link.setAttribute("aria-label", label);
  link.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons.fees}</svg>`;
  const params = new URLSearchParams();
  if (kind === "owner") {
    params.set("propietario", id);
  } else {
    const communityId =
      kind === "community"
        ? id
        : kind === "property"
          ? state.properties.find((property) => property.id === id)?.communityId || ""
          : state.properties.find(
              (property) =>
                property.id === state.tenants.find((tenant) => tenant.id === id)?.propertyId,
            )?.communityId || "";
    if (communityId) params.set("comunidad", communityId);
  }
  link.href = feeRoute(params);
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const parent = root.closest("dialog");
    if (parent?.open && hayCambiosSinGuardar(root.closest("form"))) {
      if (!root.querySelector(".fee-warning"))
        info(root, "Guarda o descarta los cambios de la ficha antes de abrir Cuotas.", true);
      return;
    }
    parent?.close();
    navigateFeeRoute(params);
  });
  row.append(link);
  root.append(row);
}
export function renderFeesPage() {
  const root = document.querySelector("#fees-page");
  if (!root) return;
  const access = feeNavigation(),
    user = getCurrentUser();
  if (!access.visible) {
    root.replaceChildren();
    pageKey = "";
    return;
  }
  const params = currentFeeParams();
  const communities = access.staff
    ? state.communities.filter(
        (c) => hasPermission("fee:read", c.id) || hasPermission("fee:manage", c.id),
      )
    : [];
  const owner = params.get("propietario");
  const ownProfile = owner && state.owners.some((o) => o.id === owner && o.userId === user.id);
  const kind =
    owner && (access.staff || ownProfile)
      ? "owner"
      : access.staff && (!access.personal || params.get("vista") !== "personal")
        ? "community"
        : "mine";
  const requested = params.get("comunidad");
  const communityId = communities.some((c) => c.id === requested)
    ? requested
    : requested && kind === "community"
      ? ""
      : communities[0]?.id || "";
  const id = kind === "community" ? communityId : kind === "owner" ? owner : user.id;
  const key = JSON.stringify([
    user.id,
    kind,
    id,
    window.location.search,
    window.location.hash,
    communities.map((c) => [c.id, c.name]),
    access,
  ]);
  const currentPanel = root.querySelector(".fee-panel");
  if (key === pageKey && currentPanel) {
    if (pageLoadedAt !== state.loadedAt) {
      pageLoadedAt = state.loadedAt;
      const ctx = contexts.get(currentPanel);
      if (ctx) load(currentPanel, ctx);
    }
    return;
  }
  pageKey = key;
  pageLoadedAt = state.loadedAt;
  root.replaceChildren();
  const heading = el("div", undefined, "page-heading"),
    title = el("div"),
    titleRow = el("div", undefined, "page-title-row"),
    titleIcon = el("span", undefined, "page-title-icon");
  titleIcon.setAttribute("aria-hidden", "true");
  titleIcon.innerHTML =
    '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10h12"/><path d="M4 14h9"/><path d="M19 6a7.7 7.7 0 0 0-5.2-2A7.9 7.9 0 0 0 6 12c0 4.4 3.5 8 7.8 8 2 0 3.8-.8 5.2-2"/></svg>';
  titleRow.append(
    titleIcon,
    el(
      "h1",
      kind === "community"
        ? "Cuotas"
        : kind === "mine" || ownProfile
          ? "Mis cuotas"
          : "Cuotas del propietario",
    ),
  );
  title.append(
    el("p", kind === "community" ? "GESTIÓN FINANCIERA" : "ÁREA DEL PROPIETARIO", "eyebrow"),
    titleRow,
    el(
      "p",
      kind === "community"
        ? "Gestiona las cuotas ordinarias, derramas y servicios de cada comunidad, sus recibos y cobros."
        : kind === "owner" && !ownProfile
          ? "Consulta los recibos, pagos y justificantes del propietario seleccionado."
          : "Consulta tus recibos, pagos, vencimientos y justificantes.",
      "subtitle",
    ),
  );
  heading.append(title);
  root.append(heading);
  const scope = el("div", undefined, "fee-scope");
  root.append(scope);
  if (access.staff && access.personal) {
    const view = field(
      scope,
      "Vista de cuotas",
      "select",
      kind === "community" ? "community" : "personal",
      [
        ["community", "Cuotas de comunidades"],
        ["personal", "Mis cuotas"],
      ],
    );
    view.addEventListener("change", () => {
      navigateFeeRoute(
        view.value === "personal"
          ? new URLSearchParams({ vista: "personal" })
          : new URLSearchParams(),
      );
    });
  }
  if (access.staff && kind !== "mine") {
    const select = field(
      scope,
      kind === "community" ? "Comunidad" : "Gestionar cuotas de una comunidad",
      "select",
      kind === "community" ? communityId : "",
      [["", "Elige una comunidad para gestionar"], ...communities.map((c) => [c.id, c.name])],
    );
    select.addEventListener("change", () => {
      if (select.value) navigateFeeRoute(new URLSearchParams({ comunidad: select.value }));
    });
  }
  if (!id) {
    info(
      root,
      requested
        ? "No tienes acceso financiero a la comunidad indicada. Elige una comunidad de la lista."
        : "No hay comunidades asignadas a tu cuenta para gestionar cuotas.",
    );
    return;
  }
  const panel = el("div");
  root.append(panel);
  mountFees(panel, kind, id, {
    standalone: true,
    community: kind === "mine" ? requested || "" : "",
  });
}
function madridDate() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function errorMessage(message) {
  if (!dialog?.open) {
    toast(message);
    return;
  }
  const box = dialog.querySelector("[data-fee-error]");
  box.textContent = message;
  box.hidden = false;
  box.focus();
}
function validateDialog() {
  for (const input of dialog.querySelectorAll("input,select,textarea")) {
    if (input.disabled || input.closest("[hidden]")) continue;
    if (input.dataset.money !== undefined) {
      const text = input.value.trim();
      input.setCustomValidity(
        /^\d{1,9}([.,]\d{1,2})?$/.test(text) && Number(text.replace(",", ".")) > 0
          ? ""
          : "Introduce un importe positivo con un máximo de dos decimales.",
      );
    }
    if (!input.checkValidity()) {
      input.setAttribute("aria-invalid", "true");
      errorMessage(
        `${input.labels?.[0]?.textContent || "Revisa el campo"}: ${input.validationMessage}`,
      );
      input.focus();
      return false;
    }
  }
  return true;
}
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, action, primary = false) {
  const node = el("button", text, primary ? "primary-button" : "secondary-button");
  node.type = "button";
  node.addEventListener("click", async () => {
    if (node.disabled || (node.closest("#fee-dialog") && dialog.dataset.busy === "true")) return;
    const version = dialogVersion;
    if (node.closest("#fee-dialog") && primary && !validateDialog()) return;
    const mutation = !!node.closest("#fee-dialog") && primary;
    if (mutation) {
      dialog.dataset.busy = "true";
      dialog.querySelector("[data-fee-close]").disabled = true;
    }
    node.disabled = true;
    node.setAttribute("aria-busy", "true");
    try {
      await action();
    } catch (error) {
      if (!node.closest("#fee-dialog") || version === dialogVersion) errorMessage(error.message);
    } finally {
      node.disabled = node.dataset.feeDisabled === "true";
      if (mutation && version === dialogVersion) {
        dialog.dataset.busy = "false";
        dialog.querySelector("[data-fee-close]").disabled = false;
      }
      node.removeAttribute("aria-busy");
    }
  });
  return node;
}
function certificateDialog(ctx) {
  const body = open("Certificado de deuda");
  info(
    body,
    "Documento informativo a fecha de hoy. Incluye todos los recibos del ámbito elegido, sin aplicar los filtros de la tabla. No sustituye una certificación formal de la comunidad.",
  );
  body.append(el("h3", "Datos del certificado", "fee-form-section"));
  const grid = el("div", undefined, "fee-form-grid");
  body.append(grid);
  const scope = field(grid, "Ámbito del certificado *", "select", "propertyId", [
    ["propertyId", "Un inmueble concreto"],
    ["ownerId", "Un propietario y todos sus inmuebles"],
  ]);
  scope.required = true;
  hint(scope, "Elige si el certificado es de una parcela o de todos los inmuebles del titular.");
  const target = field(grid, "Titular o inmueble *", "select");
  target.required = true;
  hint(target, "El certificado se emite con la deuda a la fecha de hoy.");
  const properties = state.properties.filter((property) => property.communityId === ctx.id);
  const relatedOwners = new Set([
    ...properties.flatMap((property) => property.ownerIds || []),
    ...ctx.data.receipts.flatMap((receipt) => receipt.snapshot.owners.map((owner) => owner.id)),
  ]);
  const refreshTargets = () => {
    const entries =
      scope.value === "propertyId"
        ? ctx.data.certificateTargets?.properties.map((property) => [
            property.id,
            property.label,
          ]) ||
          properties.map((property) => [
            property.id,
            property.plot || property.address || property.id,
          ])
        : ctx.data.certificateTargets?.owners.map((owner) => [owner.id, owner.label]) ||
          state.owners
            .filter((owner) => relatedOwners.has(owner.id))
            .map((owner) => [owner.id, `${owner.name} ${owner.surname || ""}`.trim()]);
    target.replaceChildren();
    for (const [id, text] of [["", "Selecciona…"], ...entries]) {
      const option = el("option", text);
      option.value = id;
      target.append(option);
    }
  };
  scope.addEventListener("change", refreshTargets);
  refreshTargets();
  const download = iconButton(
    "Descargar PDF",
    async () => {
      const version = dialogVersion,
        selectedScope = scope.value,
        selectedId = target.value;
      const blob = await api.debtCertificate(ctx.id, selectedScope, selectedId);
      if (version !== dialogVersion || !dialog.open) return;
      const url = URL.createObjectURL(blob),
        link = el("a");
      link.href = url;
      link.download = `certificado-deuda-${selectedScope === "propertyId" ? "inmueble" : "propietario"}-${selectedId}.pdf`;
      body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast("Certificado generado. Se ha descargado el PDF con la deuda a fecha de hoy.");
    },
    "download",
  );
  download.classList.add("btn-lg");
  const cancel = iconButton("Cancelar", () => dialog.close(), "cancel", "close");
  cancel.classList.add("btn-lg");
  const actions = el("div", undefined, "dialog-actions fee-dialog-actions");
  actions.append(cancel, download);
  body.append(actions);
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.id = "fee-dialog";
  dialog.setAttribute("aria-labelledby", "fee-dialog-title");
  dialog.innerHTML = `<div class="dialog-content fee-dialog-content"><div class="dialog-header"><h2 id="fee-dialog-title"></h2><button type="button" class="icon-action-btn btn-cancel btn-lg" data-fee-close aria-label="Cerrar" title="Cerrar"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons.close}</svg></button></div><p class="fee-error" data-fee-error role="alert" tabindex="-1" hidden></p><form id="fee-dialog-body" novalidate></form></div>`;
  dialog.querySelector("[data-fee-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    dialogVersion++;
    dialog.dataset.busy = "false";
    dialog.querySelector("[data-fee-close]").disabled = false;
    const opener = dialogOpener;
    dialogOpener = null;
    if (!opener) return;
    // El cierre nativo del <dialog> también recoloca el foco: se restaura en el
    // mismo evento y otra vez en el siguiente frame para que no gane el navegador.
    const restore = () => {
      if (opener.isConnected) opener.focus();
    };
    restore();
    requestAnimationFrame(restore);
  });
  dialog.addEventListener("cancel", (event) => {
    // El «cancel» del selector de archivos burbujea hasta aquí: no es Escape.
    if (event.target !== dialog) return;
    if (dialog.dataset.busy === "true") event.preventDefault();
  });
  dialog.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const preferred = dialog.querySelector("[data-fee-default-action]");
    if (preferred && !preferred.disabled) {
      preferred.click();
      return;
    }
    const actions = [...dialog.querySelectorAll("#fee-dialog-body .primary-button")].filter(
      (b) => !b.disabled && !b.closest("[hidden]"),
    );
    if (actions.length === 1) actions[0].click();
  });
  dialog.addEventListener("keydown", (event) => {
    if (
      event.key === "Enter" &&
      event.target.matches('input:not([type="checkbox"]):not([type="file"])')
    ) {
      event.preventDefault();
      dialog.querySelector("form").requestSubmit();
    }
  });
  document.body.append(dialog);
  return dialog;
}
function open(title) {
  ensureDialog();
  dialogVersion++;
  dialog.dataset.busy = "false";
  dialog.querySelector("[data-fee-close]").disabled = false;
  dialog.querySelector("h2").textContent = title;
  const body = dialog.querySelector("#fee-dialog-body");
  body.replaceChildren();
  dialog.querySelector("[data-fee-error]").hidden = true;
  if (!dialog.open) {
    const focused = document.activeElement;
    dialogOpener =
      focused instanceof HTMLElement && focused !== document.body && !dialog.contains(focused)
        ? focused
        : lastFocusOutsideDialog;
    dialog.showModal();
  }
  return body;
}
function hint(input, text) {
  const node = el("span", text, "fee-field-hint");
  node.id = `${input.id}-hint`;
  const described = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
  described.push(node.id);
  input.setAttribute("aria-describedby", described.join(" "));
  input.closest(".fee-field")?.append(node);
  return node;
}

function field(parent, label, type = "text", value = "", options = []) {
  const wrap = el(
      type === "checkbox" ? "label" : "div",
      undefined,
      type === "checkbox" ? "fee-check" : "fee-field",
    ),
    input = document.createElement(
      type === "select" ? "select" : type === "textarea" ? "textarea" : "input",
    );
  if (type === "select")
    for (const [id, text] of options) {
      const option = el("option", text);
      option.value = id;
      input.append(option);
    }
  else if (type !== "textarea") input.type = type;
  if (type === "checkbox") input.checked = !!value;
  else input.value = value;
  if (type === "number") input.step = "1";
  input.id = `fee-field-${++fieldSequence}`;
  if (type === "checkbox") wrap.htmlFor = input.id;
  const caption = el(type === "checkbox" ? "span" : "label", label, "fee-field-label");
  if (type !== "checkbox") caption.htmlFor = input.id;
  wrap.append(...(type === "checkbox" ? [input, caption] : [caption, input]));
  input.addEventListener("input", () => {
    input.setCustomValidity("");
    input.removeAttribute("aria-invalid");
    if (dialog?.open && input.closest("#fee-dialog"))
      dialog.querySelector("[data-fee-error]").hidden = true;
  });
  parent.append(wrap);
  return input;
}
function info(parent, text, alert = false) {
  const p = el("p", text, alert ? "fee-warning" : "form-intro");
  parent.append(p);
  return p;
}
/** Texto enriquecido ya saneado (observaciones de servicios y derramas). */
function richInfo(parent, html) {
  const node = el("div", undefined, "form-intro");
  node.innerHTML = richTextHtml(html);
  parent.append(node);
  return node;
}

/**
 * Guía visual del circuito de cuotas. Muestra en qué paso está la comunidad
 * para que quede claro qué hacer primero y qué falta después.
 */
function guide(root, data, manage) {
  const active = data.receipts.filter(
    (r) => !r.cancelledAt && (r.kind || "ordinary") === "ordinary",
  );
  const issued = active.reduce((sum, r) => sum + r.amount, 0);
  const paid = active.reduce((sum, r) => sum + r.paid, 0);
  const percent = issued ? Math.round((paid / issued) * 100) : 0;
  const configured = data.plans.length > 0;
  const plan = data.plans[0];
  const periodsPerYear = plan
    ? Math.max(1, Math.round(12 / Math.max(1, Number(plan.months) || 1)))
    : 0;
  const periodLabel =
    { 1: "mensual", 3: "trimestral", 6: "semestral", 12: "anual" }[Number(plan?.months)] ||
    `cada ${plan?.months || 1} meses`;
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const steps = [
    {
      done: configured,
      title: "Configura el acuerdo de cuotas",
      state: configured
        ? `Acuerdo vigente${plan.label ? ` · ${plan.label}` : ""}: ${money(plan.annualAmount)} al año en ${plural(periodsPerYear, "periodo", "periodos")} (${periodLabel}), vence el día ${plan.dueDay}.`
        : "Pendiente: todavía no hay importe ni reparto aprobado.",
      text: "Importe anual que necesita la comunidad, reparto por coeficiente o importes por inmueble, periodicidad y día de vencimiento.",
    },
    {
      done: active.length > 0,
      title: "Emite los recibos del periodo",
      state: active.length
        ? `${plural(active.length, "recibo emitido", "recibos emitidos")} por ${money(issued)}.`
        : configured
          ? "Todo listo: el acuerdo está guardado, puedes emitir el primer periodo."
          : "Pendiente: primero guarda el acuerdo con el importe y el reparto.",
      text: "Se genera un recibo por inmueble. Antes de confirmar ves una vista previa con importes y vencimiento; no se realiza ningún cargo automático.",
    },
    {
      done: active.length > 0 && percent >= 100,
      title: "Registra cobros y revisa justificantes",
      state: active.length
        ? `${money(paid)} cobrado (${percent}% de lo emitido). Pendiente: ${money(Math.max(0, issued - paid))}.`
        : "Se habilita después de emitir el primer recibo.",
      text: "Carga transferencias, ingresos o anticipos. Los saldos a favor se aplican a otros recibos y puedes revertir un cobro si fue un error.",
    },
  ];
  const details = el("details", undefined, "fee-guide");
  const doneCount = steps.filter((step) => step.done).length;
  // Abierta mientras el circuito está incompleto: sirve de guía en la puesta
  // en marcha y queda plegada cuando ya hay recibos y cobros en curso.
  details.open = manage && !(configured && active.length > 0);
  const summary = el(
    "summary",
    manage
      ? `¿Cómo funciona? Configurar → emitir → cobrar · ${doneCount} de 3 pasos completados`
      : "¿Cómo se calculan y cobran las cuotas?",
  );
  details.append(summary);
  const list = el("ol", undefined, "fee-steps");
  steps.forEach((step, index) => {
    const item = el("li", undefined, `fee-step${step.done ? " done" : ""}`);
    const number = el("span", String(index + 1), "fee-step-number");
    const body = el("div", undefined, "fee-step-body");
    body.append(
      el("span", step.title, "fee-step-title"),
      el("span", step.state, "fee-step-state"),
      el("span", step.text, "fee-step-text"),
    );
    item.append(number, body);
    list.append(item);
  });
  details.append(list);
  root.append(details);
}
function euroField(parent, label, cents = "") {
  const input = field(parent, label, "text", cents === "" ? "" : amount(cents));
  input.inputMode = "decimal";
  input.maxLength = 12;
  input.placeholder = "0,00";
  input.dataset.money = "";
  input.required = true;
  return input;
}
function status(r) {
  return `<span class="fee-status fee-status-${esc(r.status)}">${esc(labels[r.status])}</span>${r.status === "partial" && r.dueDate < madridDate() ? '<span class="fee-status fee-status-overdue">Vencido</span>' : ""}${r.returned ? '<span class="fee-status fee-status-overdue">Cobro devuelto</span>' : ""}`;
}
function panelTitle(kind, id) {
  return kind === "mine"
    ? "Mis cuotas"
    : kind === "community"
      ? "Cuotas ordinarias de la comunidad"
      : state.owners.some((o) => o.id === id && o.userId === getCurrentUser()?.id)
        ? "Mis cuotas"
        : "Cuotas del propietario";
}
function exportList(parent, tableId, rows, columns = null, filters = {}) {
  const control = createExportDropdown({
    tableId,
    permission: "fee:export",
    getView: () => ({ itemIds: rows.map((r) => String(r.id)), columns, filters }),
  });
  if (control) {
    const heading = [...parent.children].find((node) =>
      node.classList.contains("fee-section-heading"),
    );
    const add = heading?.querySelector(":scope > button");
    if (add) {
      const actions = el("div", undefined, "table-list-actions");
      actions.append(control, add);
      heading.append(actions);
    } else if (heading) {
      heading.append(control);
    } else if (parent.matches("details")) {
      // Dentro de un <details> el exportar acompaña al resumen, a su misma altura.
      const summary = parent.querySelector(":scope > summary");
      if (summary) {
        summary.classList.add("fee-details-summary");
        summary.append(control);
        control.addEventListener("click", (event) => event.stopPropagation());
      } else parent.append(control);
    } else {
      // Sin cabecera propia: el botón va a la derecha del último título (h3/h4).
      const previous = parent.lastElementChild;
      if (previous && /^H[34]$/.test(previous.tagName)) {
        const row = el("div", undefined, "fee-section-heading fee-subheading");
        previous.replaceWith(row);
        row.append(previous, control);
      } else parent.append(control);
    }
  }
}
function table(headers, rows) {
  const wrap = el("div", undefined, "fee-table-scroll"),
    table = document.createElement("table");
  table.className = "fee-table";
  table.innerHTML = `<thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead>`;
  const body = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const [index, value] of row.entries()) {
      const td = document.createElement("td");
      td.dataset.label = headers[index];
      if (value instanceof Node) td.append(value);
      else td.innerHTML = value;
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(body);
  wrap.append(table);
  return wrap;
}
async function reloadAll() {
  await refreshState();
  await Promise.all(
    [...contexts.entries()]
      .filter(
        ([root]) => root.isConnected && (!root.closest("dialog") || root.closest("dialog").open),
      )
      .map(([root, ctx]) => load(root, ctx)),
  );
}
export function mountFees(root, kind, id, options = {}) {
  if (!root) return;
  const ctx = {
    root,
    tab: "ordinary",
    kind,
    id,
    readonly: !!options.readonly,
    version: (contexts.get(root)?.version || 0) + 1,
    period: "",
    community: options.community || "",
    property: "",
    status: "",
    search: "",
    page: 1,
    pageSize: 10,
  };
  for (const node of contexts.keys()) if (!node.isConnected) contexts.delete(node);
  contexts.set(root, ctx);
  root.classList.add("fee-panel");
  root.classList.toggle("fee-panel-standalone", !!options.standalone);
  root.replaceChildren(el("h3", panelTitle(kind, id)));
  if (!id) {
    info(root, "Guarda primero la ficha para consultar las cuotas.");
    return;
  }
  info(root, "Cargando cuotas…");
  load(root, ctx);
}
async function load(root, ctx) {
  if (contexts.get(root) !== ctx) return;
  const requestVersion = ++ctx.version;
  root.setAttribute("aria-busy", "true");
  try {
    const data = await api.fees(
      ctx.kind === "mine"
        ? "/mine"
        : `/${ctx.kind === "community" ? "communities" : "owners"}/${encodeURIComponent(ctx.id)}`,
    );
    if (contexts.get(root) !== ctx || requestVersion !== ctx.version) return;
    ctx.data = data;
    renderPanel(root, ctx);
  } catch (error) {
    if (contexts.get(root) !== ctx || requestVersion !== ctx.version) return;
    root.replaceChildren(el("h3", "Cuotas ordinarias"));
    info(root, error.message, true);
    root.append(button("Volver a cargar", () => load(root, ctx)));
  } finally {
    if (contexts.get(root) === ctx && requestVersion === ctx.version)
      root.removeAttribute("aria-busy");
  }
}
function renderPanel(root, ctx) {
  const data = ctx.data,
    manage = data.canManage && !ctx.readonly;
  const assessmentTab = ctx.tab === "assessments";
  const serviceTab = ctx.tab === "services";
  const meterTab = ctx.tab === "meters";
  const receipts = data.receipts.filter((r) => {
    const kind = r.kind || "ordinary";
    return serviceTab
      ? kind === "service"
      : assessmentTab
        ? kind === "assessment"
        : kind !== "assessment" && kind !== "service";
  });
  const feeCurrency =
    ctx.kind === "community"
      ? (state.communities.find((c) => c.id === ctx.id)?.currency || "EUR").trim().toUpperCase()
      : "EUR";
  const canConfigure = feeCurrency === "EUR";
  root.replaceChildren();
  const tabs = [
    ["ordinary", "Cuotas ordinarias"],
    ["assessments", "Derramas"],
    ["services", "Servicios"],
  ];
  if (ctx.kind === "community" && data.canManage) tabs.push(["meters", "Contadores"]);
  tabBar(
    root,
    tabs,
    ctx.tab,
    (tab) => {
      ctx.tab = tab;
      ctx.period = ctx.status = ctx.search = ctx.property = "";
      ctx.page = 1;
      renderPanel(root, ctx);
    },
    "Tipo de cuotas",
  );
  if (assessmentTab && ctx.assessmentEditor) {
    root.append(ctx.assessmentEditor);
    return;
  }
  if (serviceTab && ctx.serviceEditor) {
    root.append(ctx.serviceEditor);
    return;
  }
  if (meterTab) {
    if (ctx.kind === "community" && data.canManage) meterSection(root, ctx);
    else info(root, "No tienes acceso a los contadores de esta comunidad.", true);
    return;
  }
  if ((!assessmentTab && !serviceTab) || !manage)
    root.append(
      el("h3", serviceTab ? "Servicios" : assessmentTab ? "Derramas" : "Cuotas ordinarias"),
    );
  const tools = el("div", undefined, "fee-toolbar");
  let certificate = null;
  if (ctx.kind === "community" && manage) {
    certificate = button("Certificado de deuda", () => certificateDialog(ctx));
    tools.append(certificate);
  }
  // En derramas y servicios el registro de cobros vive en la cabecera de la sección.
  let sectionPayment = null;
  if (!assessmentTab && !serviceTab && ctx.kind === "community" && canConfigure)
    guide(root, data, manage);
  if (ctx.kind === "community" && data.canManage) {
    if (canConfigure && !assessmentTab && !serviceTab)
      tools.append(button("1 · Configurar acuerdo", () => configuration(ctx), !data.plans.length));
    if (manage) {
      if (canConfigure && !assessmentTab && !serviceTab) {
        const emit = button("2 · Emitir recibos", () => emission(ctx), true);
        emit.disabled = !data.plans.length || !data.properties.length;
        tools.append(emit);
      }
      const payment = button(
        !assessmentTab && !serviceTab
          ? "3 · Registrar cobro o anticipo"
          : "Registrar cobro o anticipo",
        () => paymentForm(ctx),
      );
      tools.append(payment);
      if (assessmentTab || serviceTab) sectionPayment = payment;
    }
  }
  const refresh = iconButton("Actualizar", () => load(root, ctx), "info", "refresh");
  if (certificate) tools.append(certificate);
  tools.append(refresh);
  root.append(tools);
  if (!assessmentTab && !serviceTab && !manage) informativeServiceNotice(root, ctx, data);
  if (ctx.kind === "community" && data.canManage && !canConfigure)
    info(
      root,
      serviceTab
        ? `Los servicios solo se gestionan en euros. Esta comunidad está configurada en ${feeCurrency}; cambia su moneda en la ficha de la comunidad para poder repartir facturas.`
        : `Las cuotas solo se gestionan en euros. Esta comunidad está configurada en ${feeCurrency}; cambia su moneda en la ficha de la comunidad para poder configurar o emitir cuotas.`,
      true,
    );
  if (!assessmentTab && !serviceTab && manage && canConfigure && !data.plans.length)
    info(
      root,
      "Para emitir las primeras cuotas, guarda primero el importe aprobado, el reparto y la periodicidad en Configuración y acuerdos.",
    );
  if (manage && canConfigure && !data.properties.length)
    info(
      root,
      "Asocia inmuebles con sus titulares a esta comunidad antes de emitir cuotas o repartir servicios.",
    );
  if (assessmentTab && ctx.kind === "community" && data.canManage && canConfigure && !ctx.readonly)
    assessmentSection(root, ctx);
  if (serviceTab && ctx.kind === "community" && data.canManage && canConfigure && !ctx.readonly)
    serviceSection(root, ctx);
  if (serviceTab && !manage) informativeServiceSection(root, data, ctx);
  // En derramas y servicios el refresco y el registro de cobros acompañan a exportar en la
  // cabecera de la sección, pegados a la derecha y a la misma altura.
  const sectionHeading = root.querySelector(".fee-section-heading");
  let sectionTools = sectionHeading?.querySelector(".table-list-actions");
  if (sectionHeading && !sectionTools) {
    sectionTools = el("div", undefined, "table-list-actions");
    const create = sectionHeading.querySelector(":scope > button");
    if (create) sectionTools.append(create);
    sectionHeading.append(sectionTools);
  }
  if (sectionTools) {
    sectionTools.prepend(refresh);
    if (sectionPayment) sectionTools.prepend(sectionPayment);
  }
  if (sectionHeading && certificate && (assessmentTab || serviceTab)) {
    sectionHeading.classList.add("fee-heading-with-certificate");
    certificate.classList.add("fee-certificate-action");
    sectionTools.prepend(certificate);
  }
  if (!tools.childElementCount) tools.remove();
  if (assessmentTab && manage && !receipts.length) {
    info(root, "Los recibos de derramas aparecerán aquí cuando emitas el primer plazo.");
    return;
  }
  if (serviceTab && manage && !receipts.length) {
    info(
      root,
      "Los recibos de servicios aparecerán aquí cuando emitas el primer reparto con recibos. Los repartos informativos quedan en la lista de servicios.",
    );
    return;
  }
  if (serviceTab && !manage && !receipts.length) {
    if (!(data.informativeServices || []).length)
      info(root, "No tienes recibos ni repartos informativos de servicios.");
    return;
  }
  const filters = el("div", undefined, "fee-filters");
  const periods = [...new Set(receipts.map((r) => r.period))].sort().reverse();
  const period = field(filters, "Periodo", "select", ctx.period, [
    ["", "Todos los periodos"],
    ...periods.map((p) => [p, p]),
  ]);
  root.append(filters);
  if (ctx.kind === "owner" || ctx.kind === "mine") {
    const communities = [
      ...new Map(receipts.map((r) => [r.communityId, r.snapshot.community])).entries(),
    ];
    if (communities.length > 1) {
      const community = field(filters, "Comunidad", "select", ctx.community, [
        ["", "Todas mis comunidades"],
        ...communities,
      ]);
      community.addEventListener("change", () => {
        ctx.community = community.value;
        ctx.property = "";
        ctx.page = 1;
        renderPanel(root, ctx);
      });
    }
    const properties = [
      ...new Map(
        receipts
          .filter((r) => !ctx.community || r.communityId === ctx.community)
          .map((r) => [r.propertyId, r.snapshot.property]),
      ).entries(),
    ];
    if (properties.length > 1) {
      const property = field(filters, "Inmueble", "select", ctx.property, [
        ["", "Todos mis inmuebles"],
        ...properties,
      ]);
      property.addEventListener("change", () => {
        ctx.property = property.value;
        ctx.page = 1;
        renderPanel(root, ctx);
      });
    }
  }
  const statusFilter = field(filters, "Estado", "select", ctx.status, [
    ["", "Todos los estados"],
    ["unpaid", "Con saldo pendiente"],
    ...Object.entries(labels),
  ]);
  const search = field(filters, "Buscar recibos", "search", ctx.search);
  search.placeholder = "Inmueble, titular o comunidad";
  const summary = el("div", undefined, "fee-summary");
  summary.setAttribute("aria-live", "polite");
  root.append(summary);
  const results = el("div", undefined, "fee-receipts-results");
  root.append(results);
  function updateReceipts() {
    const query = ctx.search.trim().toLocaleLowerCase("es");
    const rows = receipts.filter(
      (r) =>
        (!ctx.period || r.period === ctx.period) &&
        (!ctx.community || r.communityId === ctx.community) &&
        (!ctx.property || r.propertyId === ctx.property) &&
        (!ctx.status ||
          (ctx.status === "unpaid"
            ? r.outstanding > 0
            : ctx.status === "overdue"
              ? r.outstanding > 0 && r.dueDate < madridDate()
              : r.status === ctx.status)) &&
        (!query ||
          `${r.snapshot.property} ${r.snapshot.community} ${r.snapshot.owners.map((o) => o.name).join(" ")} ${r.period} ${r.concept || ""} ${r.id}`
            .toLocaleLowerCase("es")
            .includes(query)),
    );
    const active = rows.filter((r) => !r.cancelledAt),
      totals = {
        issued: active.reduce((s, r) => s + r.amount, 0),
        paid: active.reduce((s, r) => s + r.paid, 0),
        pending: active.reduce((s, r) => s + r.outstanding, 0),
      };
    summary.replaceChildren();
    results.replaceChildren();
    // Sin filas no hay nada que exportar: el botón solo quedaba suelto encima
    // del aviso de «todavía no hay recibos».
    if (rows.length)
      exportList(
        results,
        "receipts",
        rows,
        ["location", "concept", "dueDate", "amount", "outstanding", "status"],
        {
          query: ctx.search || "",
          period: ctx.period || "",
          view: JSON.stringify({
            estado: ctx.status || "todos",
            comunidad: ctx.community || ctx.id || "",
            inmueble: ctx.property || "",
          }),
        },
      );
    results.classList.add("fee-receipt-results");
    for (const [key, name] of [
      ["issued", "Emitido"],
      ["paid", "Cobrado"],
      ["pending", "Pendiente"],
    ]) {
      const item = el("div");
      item.append(el("span", name), el("strong", money(totals[key])));
      summary.append(item);
    }
    const pendingProofs = rows.reduce(
      (s, r) => s + r.proofs.filter((p) => p.status === "pending").length,
      0,
    );
    if (manage && pendingProofs)
      info(
        results,
        `${pendingProofs} ${pendingProofs === 1 ? "justificante pendiente" : "justificantes pendientes"} de revisión. Abre el recibo correspondiente.`,
        true,
      );
    const pages = Math.max(1, Math.ceil(rows.length / ctx.pageSize));
    ctx.page = Math.min(ctx.page, pages);
    if (!rows.length)
      info(
        results,
        receipts.length
          ? "No hay recibos que coincidan con estos filtros."
          : "Todavía no hay recibos emitidos.",
      );
    else {
      results.append(
        table(
          [
            "Comunidad / inmueble",
            "Concepto / vencimiento",
            "Importe",
            "Pendiente",
            "Estado",
            "Detalle",
          ],
          rows.slice((ctx.page - 1) * ctx.pageSize, ctx.page * ctx.pageSize).map((r) => [
            `<strong>${esc(r.snapshot.property)}</strong><small>${esc(r.snapshot.community)}</small>`,
            `${esc(r.concept || r.period)}<small>${esc(date(r.dueDate))}</small>${
              r.kind === "service"
                ? serviceReadingsHtml([
                    {
                      previous: r.snapshot.serviceReadingPrevious,
                      current: r.snapshot.serviceReadingCurrent,
                      consumption: r.snapshot.serviceReadingConsumption,
                    },
                  ])
                : ""
            }`,
            money(r.amount),
            money(r.outstanding),
            status(r),
            iconButton("Ver recibo", () => showReceipt(r.id), "info", "eye"),
          ]),
        ),
      );
      const pager = el("div", undefined, "fee-pagination");
      const previous = button("", () => {
        ctx.page--;
        updateReceipts();
      });
      previous.className = "pager-btn";
      previous.innerHTML = pagerIcon("previous");
      previous.title = "Página anterior";
      previous.setAttribute("aria-label", "Página anterior");
      previous.disabled = ctx.page === 1;
      const next = button("", () => {
        ctx.page++;
        updateReceipts();
      });
      next.className = "pager-btn";
      next.innerHTML = pagerIcon("next");
      next.title = "Página siguiente";
      next.setAttribute("aria-label", "Página siguiente");
      next.disabled = ctx.page === pages;
      const count = el(
        "span",
        `Mostrando ${(ctx.page - 1) * ctx.pageSize + 1}–${Math.min(ctx.page * ctx.pageSize, rows.length)} de ${rows.length} recibos`,
      );
      count.setAttribute("aria-live", "polite");
      pager.append(count, previous, next);
      results.append(pager);
    }
  }
  period.addEventListener("change", () => {
    ctx.period = period.value;
    ctx.page = 1;
    updateReceipts();
  });
  statusFilter.addEventListener("change", () => {
    ctx.status = statusFilter.value;
    ctx.page = 1;
    updateReceipts();
  });
  search.addEventListener("input", () => {
    ctx.search = search.value;
    ctx.page = 1;
    updateReceipts();
  });
  updateReceipts();
  const credits = data.payments.filter(
    (p) => p.credit > 0 && (!ctx.community || p.communityId === ctx.community),
  );
  if (credits.length) {
    root.append(el("h4", "Saldos a favor"));
    exportList(root, "payments", credits, ["owner", "paidOn", "credit"]);
    root.append(
      table(
        ["Pagador / comunidad", "Fecha", "Disponible", "Acción"],
        credits.map((p) => [
          esc(ownerName(p.ownerId, data)) +
            `<small>${esc(state.communities.find((c) => c.id === p.communityId)?.name || p.communityId)}</small>`,
          date(p.paidOn),
          money(p.credit),
          manage
            ? iconAction("Aplicar a recibos", () => creditForm(ctx, p), "apply", "applyReceipt")
            : "Saldo disponible para próximas cuotas",
        ]),
      ),
    );
  }
  if (manage && data.payments.length) {
    const history = document.createElement("details");
    history.append(el("summary", "Historial de cobros y devoluciones"));
    exportList(history, "payments", data.payments, [
      "paidOn",
      "owner",
      "amount",
      "method",
      "reference",
      "status",
    ]);
    history.append(
      table(
        ["Fecha / pagador", "Importe", "Forma / referencia", "Estado", "Acción"],
        data.payments.map((p) => [
          `${esc(date(p.paidOn))}<small>${esc(ownerName(p.ownerId, data))}</small>`,
          money(p.amount),
          `${esc(methods[p.method])}<small>${esc(p.reference)}</small>`,
          p.reversedAt ? `Devuelto<small>${esc(p.reversalReason)}</small>` : "Registrado",
          p.reversedAt
            ? "—"
            : iconAction(
                "Revertir / devolver",
                () =>
                  reasonDialog(
                    "Revertir cobro",
                    "Se reabrirán todos los recibos afectados, incluso los pagados con su saldo a favor.",
                    async (reason) => {
                      await api.fees(`/payments/${p.id}/return`, "POST", {
                        reason,
                      });
                      dialog.close();
                      await reloadAll();
                    },
                  ),
                "undo",
              ),
        ]),
      ),
    );
    root.append(history);
  }
  info(
    root,
    "Los importes corresponden al inmueble completo. Los porcentajes de titularidad no duplican la cuota entre copropietarios.",
  );
}
function parseMoneyInput(value) {
  const text = String(value ?? "")
    .trim()
    .replace(",", ".");
  return /^\d{1,9}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : null;
}
function parseReadingInput(value) {
  const text = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(text)) return null;
  const result = Math.round(Number(text) * 1000);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}
function formatReading(value) {
  return (Number(value || 0) / 1000)
    .toLocaleString("es-ES", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 3,
    })
    .replace(/\u00a0/g, " ");
}
/** Lectura de contador legible: anterior → actual · consumo. */
function serviceReadingLine(previous, current, consumption) {
  const values = [previous, current, consumption];
  if (values.every((value) => value === null || value === undefined)) return "";
  const text = (value) =>
    value === null || value === undefined ? "—" : `${formatReading(value)} m³`;
  return `${text(previous)} → ${text(current)} · consumo ${text(consumption)}`;
}

/**
 * Descripción con la lectura de cada inmueble dentro del listado de Servicios.
 * Se usa la misma línea en la fila del recibo de servicio, que ya es de un inmueble.
 */
function serviceReadingsHtml(items) {
  const rows = (items || [])
    .map((item) => ({
      plot: item?.plot || "",
      text: serviceReadingLine(item?.previous, item?.current, item?.consumption),
    }))
    .filter((row) => row.text);
  if (!rows.length) return "";
  return `<span class="fee-service-readings" title="Lectura anterior → lectura actual · consumo por inmueble">${rows
    .map(
      (row) =>
        `<span class="fee-service-reading">${row.plot ? `<strong>${esc(row.plot)}</strong> ` : ""}${row.text}</span>`,
    )
    .join("")}</span>`;
}

function defaultAssessmentDueDate() {
  const due = new Date(`${madridDate()}T12:00:00Z`);
  due.setUTCDate(due.getUTCDate() + 30);
  return due.toISOString().slice(0, 10);
}
function assessmentStatus(a) {
  return `<span class="fee-status fee-status-${esc(a.status)}">${esc(assessmentLabels[a.status] || a.status)}</span>`;
}
function installmentStatus(installment) {
  const label = installmentLabels[installment.status] || installment.status;
  const overdue = installment.status === "partial" && installment.dueDate < madridDate();
  return `<span class="fee-status fee-status-${esc(installment.status)}">${esc(label)}</span>${overdue ? '<span class="fee-status fee-status-overdue">Vencido</span>' : ""}${installment.cancellationReason ? `<small>${esc(installment.cancellationReason)}</small>` : ""}`;
}
function assessmentSection(root, ctx) {
  const data = ctx.data,
    list = data.assessments || [];
  const section = el("section", undefined, "fee-assessments");
  section.setAttribute("aria-labelledby", "fee-assessments-title");
  const heading = el("div", undefined, "fee-section-heading"),
    copy = el("div");
  copy.append(
    el("h3", "Derramas", "fee-section-title"),
    el(
      "p",
      "Cuotas extraordinarias con el reparto congelado al guardar. Cada plazo se emite por separado y usa los mismos recibos, cobros y justificantes que las cuotas ordinarias.",
      "form-intro",
    ),
  );
  copy.querySelector("h3").id = "fee-assessments-title";
  heading.append(copy);
  const create = iconButton("Nueva derrama", () => assessmentForm(ctx));
  create.disabled = !(data.properties || []).length;
  heading.append(create);
  section.append(heading);
  exportList(section, "assessments", list);
  if (!list.length)
    info(
      section,
      "Todavía no hay derramas. Crea una para aprobar un gasto extraordinario y emitir sus plazos.",
    );
  else
    section.append(
      table(
        ["Derrama", "Total", "Plazos", "Emitido / cobrado", "Estado", "Acción"],
        list.map((a) => [
          `<strong>${esc(a.name)}</strong><small>${esc(htmlToText(a.purpose) || a.agreement)}</small>`,
          money(a.totalAmount),
          `${a.installments.length} ${a.installments.length === 1 ? "plazo" : "plazos"}`,
          `${money(a.totals.issued)}<small>Cobrado ${money(a.totals.paid)}</small>`,
          assessmentStatus(a),
          iconButton("Abrir derrama", () => showAssessment(a.id), "info", "eye"),
        ]),
      ),
    );
  root.append(section);
}
function assessmentForm(ctx, assessment = null) {
  buildAssessmentEditor(ctx, assessment, {
    el,
    button,
    iconButton,
    tabBar,
    field,
    euroField,
    hint,
    info,
    money,
    amount,
    parseMoneyInput,
    defaultAssessmentDueDate,
    renderPanel,
    reloadAll,
    showAssessment,
  });
}
async function showAssessment(id) {
  const body = open("Derrama"),
    version = dialogVersion;
  info(body, "Cargando derrama…");
  try {
    const a = await api.fees(`/assessments/${encodeURIComponent(id)}`);
    if (version !== dialogVersion || !dialog.open) return;
    body.replaceChildren();
    dialog.querySelector("h2").textContent = a.name;
    const header = el("div", undefined, "fee-receipt-header");
    header.innerHTML = `<div class="fee-header-meta"><p>Acuerdo: ${esc(a.agreement)}</p><span aria-hidden="true">-</span><p>${assessmentStatus(a)}</p></div>`;
    body.append(header);
    const panes = new Map();
    const detailTabs = tabBar(
      body,
      [
        ["overview", "Resumen"],
        ["schedule", "Plazos"],
        ["receipts", "Recibos"],
      ],
      "overview",
      (id) => {
        for (const [key, pane] of panes) {
          pane.hidden = key !== id;
          const tab = detailTabs.querySelector('[data-tab="' + key + '"]');
          tab.classList.toggle("active", key === id);
          tab.setAttribute("aria-selected", String(key === id));
          tab.tabIndex = key === id ? 0 : -1;
        }
      },
      "Detalle de la derrama",
    );
    for (const id of ["overview", "schedule", "receipts"]) {
      const pane = el("section", undefined, "fee-detail-pane");
      pane.hidden = id !== "overview";
      pane.setAttribute("role", "tabpanel");
      pane.id = "fee-assessment-" + id;
      const tab = detailTabs.querySelector('[data-tab="' + id + '"]');
      tab.id = pane.id + "-tab";
      tab.setAttribute("aria-controls", pane.id);
      pane.setAttribute("aria-labelledby", tab.id);
      panes.set(id, pane);
      body.append(pane);
    }
    const overview = panes.get("overview"),
      schedule = panes.get("schedule"),
      receipts = panes.get("receipts");
    if (a.purpose) {
      const purpose = el("div", undefined, "fee-rich-content");
      purpose.innerHTML = richTextHtml(a.purpose);
      overview.append(purpose);
    }
    if (a.cancelledAt)
      info(overview, `Anulada el ${date(a.cancelledAt)}. Motivo: ${a.cancellationReason}`, true);
    if (a.status === "rectification")
      info(
        overview,
        "Abre los recibos anulados para rectificarlos individualmente o anula el plazo si ya no debe emitirse.",
        true,
      );
    const totals = el("div", undefined, "fee-summary");
    for (const [label, value] of [
      ["Total", a.totals.total],
      ...(a.totals.rectification ? [["Por rectificar", a.totals.rectification]] : []),
      ["Emitido", a.totals.issued],
      ["Cobrado", a.totals.paid],
      ["Pendiente", a.totals.outstanding],
      ["Sin emitir", a.totals.unissued],
      ["Anulado", a.totals.cancelled],
    ]) {
      const cell = el("div");
      cell.append(el("span", label), el("strong", money(value)));
      totals.append(cell);
    }
    overview.append(totals);
    info(
      overview,
      `Reparto ${a.mode === "mixed" ? "mixto: importes fijos y resto por coeficiente" : a.mode === "coefficient" ? "por coeficiente de participación" : "con importes manuales por inmueble"}, congelado al guardar la derrama.`,
    );
    if (a.canEdit)
      overview.append(
        button("Editar derrama", async () => {
          const current = dialogVersion;
          const data = await api.fees(`/communities/${encodeURIComponent(a.communityId)}`);
          if (current === dialogVersion && dialog.open) {
            const ctx = [...contexts.values()].find(
              (ctx) => ctx.kind === "community" && ctx.id === a.communityId && ctx.root.isConnected,
            );
            if (ctx) {
              ctx.data = data;
              dialog.close();
              assessmentForm(ctx, a);
            }
          }
        }),
      );
    schedule.append(el("h3", "Plazos"));
    exportList(
      schedule,
      "assessment_installments",
      a.installments.map((i) => ({ id: `${a.id}:${i.number}` })),
    );
    schedule.append(
      table(
        ["Plazo", "Vencimiento", "Importe", "Emitido", "Cobrado", "Pendiente", "Estado", "Acción"],
        a.installments.map((installment) => {
          const actions = el("div", undefined, "fee-row-actions");
          if (installment.status === "pending" && !a.cancelledAt)
            actions.append(
              button(`Emitir plazo ${installment.number}`, () =>
                assessmentEmission(a.id, installment.number),
              ),
            );
          if (!a.cancelledAt && installment.status !== "cancelled" && installment.paid === 0)
            actions.append(
              button("Anular plazo", () =>
                reasonDialog(
                  `Anular plazo ${installment.number}`,
                  "El plazo quedará anulado y no podrá emitirse. Se anularán sus recibos si ya se emitieron. Si hay cobros aplicados, primero revertilos.",
                  async (reason) => {
                    await api.fees(`/assessments/${encodeURIComponent(a.id)}/cancel`, "POST", {
                      reason,
                      installment: installment.number,
                    });
                    dialog.close();
                    await reloadAll();
                    showAssessment(a.id);
                  },
                ),
              ),
            );
          return [
            String(installment.number),
            date(installment.dueDate),
            money(installment.amount),
            installment.issued ? "Sí" : "No",
            money(installment.paid),
            money(installment.outstanding),
            installmentStatus(installment),
            actions.childNodes.length ? actions : "—",
          ];
        }),
      ),
    );
    if (a.receipts.length) {
      receipts.append(el("h3", "Recibos generados"));
      exportList(receipts, "receipts", a.receipts, [
        "property",
        "owners",
        "amount",
        "paid",
        "outstanding",
        "status",
      ]);
      receipts.append(
        table(
          ["Inmueble", "Titulares", "Importe", "Cobrado", "Pendiente", "Estado", "Acción"],
          a.receipts.map((r) => [
            `${esc(r.snapshot.property)}<small>Plazo ${r.installment}</small>`,
            esc(r.snapshot.owners.map((o) => o.name).join(", ")),
            money(r.amount),
            money(r.paid),
            money(r.outstanding),
            status(r),
            iconButton("Ver recibo", () => showReceipt(r.id), "info", "eye"),
          ]),
        ),
      );
    }
    if (!a.receipts.length) info(receipts, "Todavía no hay recibos emitidos de esta derrama.");
    if (!a.cancelledAt) {
      if (a.totals.paid > 0)
        info(
          body,
          "Para anular la derrama completa primero revierte los cobros aplicados. También puedes anular un plazo sin cobros.",
          true,
        );
      const cancel = button("Anular derrama completa", () =>
        reasonDialog(
          "Anular derrama completa",
          "Se anularán todos los recibos activos de la derrama. Los cobros aplicados bloquean esta acción.",
          async (reason) => {
            await api.fees(`/assessments/${encodeURIComponent(a.id)}/cancel`, "POST", { reason });
            dialog.close();
            await reloadAll();
            showAssessment(a.id);
          },
        ),
      );
      cancel.disabled = a.totals.paid > 0;
      overview.append(cancel);
    }
  } catch (error) {
    if (version === dialogVersion) {
      body.replaceChildren();
      info(body, error.message, true);
    }
  }
}
async function assessmentEmission(id, number) {
  const body = open(`Emitir plazo ${number}`),
    version = dialogVersion;
  info(body, "Calculando la vista previa del plazo…");
  try {
    const batch = await api.fees(`/assessments/${encodeURIComponent(id)}/preview`, "POST", {
      installment: number,
    });
    if (version !== dialogVersion || !dialog.open) return;
    body.replaceChildren();
    body.append(
      el(
        "h3",
        `Vista previa · plazo ${batch.installment}/${batch.installmentCount} · ${money(batch.total)}`,
      ),
    );
    info(
      body,
      `Vencimiento ${date(batch.dueDate)}. Se crearán ${batch.rows.length} recibos y se avisará a sus titulares.`,
    );
    for (const warning of batch.warnings) info(body, warning, true);
    const confirmDebt = batch.requiresConfirmation
      ? field(
          body,
          "Confirmo la emisión aunque hay deuda pendiente de los titulares anteriores.",
          "checkbox",
          false,
        )
      : null;
    body.append(
      table(
        ["Inmueble", "Titulares", "Coeficiente", "Importe"],
        batch.rows.map((r) => [
          esc(r.snapshot.property),
          esc(r.snapshot.owners.map((o) => o.name).join(", ")),
          `${esc(r.snapshot.coefficient)} %`,
          money(r.amount),
        ]),
      ),
    );
    body.append(
      button(
        "Confirmar emisión del plazo",
        async () => {
          if (confirmDebt && !confirmDebt.checked)
            throw new Error(
              "Marca la confirmación de la deuda pendiente antes de emitir el plazo.",
            );
          await api.fees(`/assessments/${encodeURIComponent(id)}/issue`, "POST", {
            installment: number,
            token: batch.token,
            confirmWarnings: !!batch.requiresConfirmation,
          });
          dialog.close();
          await reloadAll();
          toast(`Plazo ${number} emitido. Los recibos ya están disponibles para los propietarios.`);
          showAssessment(id);
        },
        true,
      ),
    );
  } catch (error) {
    if (version === dialogVersion) {
      body.replaceChildren();
      info(body, error.message, true);
    }
  }
}
function serviceStatus(service) {
  return `<span class="fee-status fee-status-${esc(service.status)}">${esc(serviceStatusLabels[service.status] || service.status)}</span>`;
}
function serviceSection(root, ctx) {
  const data = ctx.data,
    list = data.services || [];
  const section = el("section", undefined, "fee-services");
  section.setAttribute("aria-labelledby", "fee-services-title");
  const heading = el("div", undefined, "fee-section-heading"),
    copy = el("div");
  copy.append(
    el("h3", "Servicios y suministros", "fee-section-title"),
    el(
      "p",
      "Facturas de luz, agua, gas o gasóleo repartidas por coeficiente, lecturas, reparto mixto o importes manuales. El reparto queda congelado al guardar y puede generar recibos o ser solo informativo.",
      "form-intro",
    ),
  );
  copy.querySelector("h3").id = "fee-services-title";
  heading.append(copy);
  const create = iconButton("Nuevo servicio", () => serviceForm(ctx));
  create.disabled = !(data.properties || []).length;
  heading.append(create);
  section.append(heading);
  exportList(section, "services", list);
  if (!list.length)
    info(
      section,
      "Todavía no hay servicios. Crea una factura para repartir su importe entre los inmuebles.",
    );
  else
    section.append(
      table(
        ["Servicio", "Periodo / vencimiento", "Total", "Reparto", "Recibos", "Estado", "Acción"],
        list.map((service) => [
          `<strong>${esc(service.serviceLabel)}</strong><small>${esc(service.supplier || service.invoiceNumber || service.concept)}</small>${serviceReadingsHtml(service.readingSummary)}`,
          `${esc(service.period)}<small>Vence ${esc(date(service.dueDate))}</small>`,
          money(service.totalAmount),
          `${esc(serviceMethods[service.method] || service.method)}<small>${esc(serviceBillings[service.billing] || service.billing)}</small>`,
          service.billing === "informative" ? "Solo reparto" : String(service.receiptCount),
          serviceStatus(service),
          iconButton("Abrir servicio", () => showService(service.id), "info", "eye"),
        ]),
      ),
    );
  root.append(section);
}
function meterPhotoUrl(photo, preview = false) {
  return `/api/fees/service-attachments/${encodeURIComponent(photo.id)}/download${preview ? "?preview=1" : ""}`;
}
function meterImage(meter, showPhotos) {
  if (!meter.photos?.length) return el("span", "—", "fee-meter-no-image");
  const first = meter.photos[0],
    preview = button("", showPhotos);
  preview.className = "fee-meter-thumb-link";
  preview.title = "Ver fotos del contador";
  preview.setAttribute("aria-label", `Ver fotos del contador de ${meter.plot}`);
  const image = document.createElement("img");
  image.className = "fee-meter-thumb";
  image.src = meterPhotoUrl(first, true);
  image.alt = `Foto del contador de ${meter.plot}`;
  image.loading = "lazy";
  preview.append(image);
  if (meter.photos.length > 1)
    preview.append(el("span", `+${meter.photos.length - 1}`, "fee-meter-thumb-count"));
  return preview;
}
function meterPhotos(meter, root, ctx) {
  const cell = el("div", undefined, "fee-meter-photos");
  function showPhotos() {
    const body = open(`Fotos del contador · ${meter.plot}`);
    info(
      body,
      `${meter.serviceLabel} · ${meter.period}. Puedes ampliar, descargar o eliminar las fotos de la lectura de este inmueble. La factura se adjunta en Servicios → Abrir servicio → Adjuntos.`,
    );
    const gallery = el("div", undefined, "fee-meter-gallery");
    const selected = new Set();
    let activeId = meter.photos?.[0]?.id || "";
    body.append(gallery);
    function renderPhotos() {
      gallery.replaceChildren();
      const photos = meter.photos || [];
      if (!photos.length) {
        info(gallery, "Esta lectura todavía no tiene fotos. Puedes añadirlas a continuación.");
        return;
      }
      const active = photos.find((photo) => photo.id === activeId) || photos[0];
      activeId = active.id;
      const figure = el("figure", undefined, "fee-meter-preview");
      const image = document.createElement("img");
      image.src = meterPhotoUrl(active, true);
      image.alt = `Vista ampliada: ${active.fileName}`;
      figure.append(
        image,
        el("figcaption", `${photos.indexOf(active) + 1} de ${photos.length} · ${active.fileName}`),
      );
      gallery.append(figure);
      const list = el("div", undefined, "fee-meter-photo-grid");
      gallery.append(list);
      const bulk = button("Eliminar fotos seleccionadas", () =>
        confirmRemoval(photos.filter((photo) => selected.has(photo.id))),
      );
      bulk.classList.add("fee-meter-delete-selected");
      bulk.disabled = !selected.size;
      bulk.dataset.feeDisabled = String(bulk.disabled);
      for (const photo of photos) {
        const card = el("div", undefined, "fee-meter-photo-card");
        const preview = button("", () => {
          activeId = photo.id;
          renderPhotos();
        });
        preview.className = "fee-meter-photo-choice";
        preview.setAttribute("aria-label", `Ampliar ${photo.fileName}`);
        preview.setAttribute("aria-pressed", String(photo.id === activeId));
        const thumb = document.createElement("img");
        thumb.src = meterPhotoUrl(photo, true);
        thumb.alt = photo.fileName;
        preview.append(thumb);
        const pick = field(
          card,
          `Seleccionar ${photo.fileName}`,
          "checkbox",
          selected.has(photo.id),
        );
        pick.addEventListener("change", () => {
          if (pick.checked) selected.add(photo.id);
          else selected.delete(photo.id);
          confirmation.hidden = true;
          bulk.disabled = !selected.size;
          bulk.dataset.feeDisabled = String(bulk.disabled);
        });
        const actions = el("div", undefined, "fee-row-actions");
        const download = el("a", "Descargar");
        download.href = meterPhotoUrl(photo);
        download.download = photo.fileName;
        actions.append(
          download,
          iconButton(
            `Eliminar ${photo.fileName}`,
            () => confirmRemoval([photo]),
            "delete",
            "remove",
          ),
        );
        card.prepend(preview);
        card.append(actions);
        list.append(card);
      }
      const confirmation = el("div", undefined, "fee-meter-photo-confirmation");
      confirmation.hidden = true;
      confirmation.setAttribute("role", "alert");
      function confirmRemoval(photosToDelete) {
        if (!photosToDelete.length) return;
        confirmation.replaceChildren();
        confirmation.hidden = false;
        const label =
          photosToDelete.length === 1 ? "Eliminar foto" : `Eliminar ${photosToDelete.length} fotos`;
        confirmation.append(
          el(
            "p",
            `${photosToDelete.length === 1 ? "Se eliminará la foto" : "Se eliminarán las fotos"}: ${photosToDelete.map((photo) => photo.fileName).join(", ")}. Esta acción no se puede deshacer.`,
          ),
          button("Cancelar eliminación", () => {
            confirmation.hidden = true;
          }),
          button(
            label,
            async () => {
              let failure;
              for (const photo of photosToDelete) {
                try {
                  await api.fees(`/service-attachments/${encodeURIComponent(photo.id)}`, "DELETE");
                  meter.photos = meter.photos.filter((item) => item.id !== photo.id);
                  selected.delete(photo.id);
                } catch (error) {
                  failure = error;
                  break;
                }
              }
              renderPhotos();
              await load(root, ctx);
              if (failure) throw failure;
              toast(photosToDelete.length === 1 ? "Foto eliminada." : "Fotos eliminadas.");
            },
            true,
          ),
        );
        confirmation.querySelector("button").focus();
      }
      gallery.append(bulk, confirmation);
    }
    renderPhotos();
    const file = field(
      body,
      "Fotos del contador (JPG, PNG o WebP; hasta 6 fotos y 10 MB por archivo)",
      "file",
    );
    file.accept = ".jpg,.jpeg,.png,.webp";
    file.multiple = true;
    hint(file, "Selecciona las fotos y pulsa «Subir fotos del contador» para guardarlas.");
    body.append(
      button(
        "Subir fotos del contador",
        async () => {
          const files = [...file.files];
          if (!files.length) throw new Error("Selecciona al menos una foto.");
          if (files.length + (meter.photos || []).length > 6)
            throw new Error("Cada lectura admite un máximo de 6 fotos.");
          if (files.some((item) => item.size > 10 * 1024 * 1024))
            throw new Error("Cada foto debe ocupar como máximo 10 MB.");
          if (files.some((item) => !/\.(jpe?g|png|webp)$/i.test(item.name)))
            throw new Error("Las fotos deben ser JPG, PNG o WebP.");
          // Una subida completada se conserva si falla uno de los archivos siguientes.
          const pending = [...files];
          try {
            for (const item of files) {
              const form = new FormData();
              form.append("file", item);
              const saved = await api.fees(
                `/services/${encodeURIComponent(meter.serviceBillId)}/reading-photos/${encodeURIComponent(meter.propertyId)}`,
                "POST",
                form,
              );
              meter.photos ||= [];
              meter.photos.push(saved);
              pending.shift();
            }
          } catch (error) {
            file.value = "";
            throw new Error(
              `${error.message} ${files.length - pending.length} fotos guardadas. Vuelve a abrir este diálogo para verlas y subir solo las pendientes.`,
            );
          }
          dialog.close();
          await load(root, ctx);
          toast("Fotos del contador guardadas.");
        },
        true,
      ),
    );
  }
  cell.append(
    meterImage(meter, showPhotos),
    iconButton("Adjuntar fotos del contador", showPhotos, "docs", "add"),
  );
  return cell;
}
/**
 * Pantalla de contadores: una fila por lectura con fecha, foto e incidencia.
 * La incidencia se guarda por lectura y queda auditada; no altera importes.
 */
function meterSection(root, ctx) {
  const meters = ctx.data.meters || [],
    section = el("section", undefined, "fee-meters"),
    heading = el("div", undefined, "fee-section-heading"),
    copy = el("div");
  copy.append(
    el("h3", "Contadores", "fee-section-title"),
    el(
      "p",
      "Consulta la fecha y las lecturas registradas. Usa «Adjuntar fotos del contador» en la columna Imagen para subir fotos a ese inmueble y periodo. Puedes anotar una incidencia y guardarla con el botón de su fila.",
      "form-intro",
    ),
  );
  copy.querySelector("h3").id = "fee-meters-title";
  section.setAttribute("aria-labelledby", "fee-meters-title");
  heading.append(
    copy,
    iconButton("Nuevo servicio con lecturas", () => serviceForm(ctx)),
    iconButton("Actualizar contadores", () => load(root, ctx), "info", "refresh"),
  );
  section.append(heading);
  if (!meters.length) {
    info(
      section,
      "Todavía no hay lecturas de contador. Las lecturas se cargan al crear un servicio con reparto «Por lecturas» o «Mixto»; después puedes adjuntar las fotos en la columna Imagen.",
    );
    section.append(button("Crear servicio con lecturas", () => serviceForm(ctx), true));
    root.append(section);
    return;
  }
  const filters = el("div", undefined, "fee-filters"),
    supplies = [...new Map(meters.map((meter) => [meter.service, meter.serviceLabel])).entries()],
    supplyFilter = field(filters, "Suministro", "select", "", [
      ["", "Todos los suministros"],
      ...supplies,
    ]),
    search = field(filters, "Buscar contador", "search", "");
  search.placeholder = "Inmueble o incidencia";
  section.append(filters);
  const results = el("div", undefined, "fee-meter-results");
  section.append(results);
  root.append(section);
  function renderRows() {
    const query = search.value.trim().toLocaleLowerCase("es"),
      rows = meters.filter(
        (meter) =>
          (!supplyFilter.value || meter.service === supplyFilter.value) &&
          (!query || `${meter.plot} ${meter.incident}`.toLocaleLowerCase("es").includes(query)),
      );
    results.replaceChildren();
    if (!rows.length) {
      info(results, "No hay contadores que coincidan con estos filtros.");
      return;
    }
    const summary = el("p", undefined, "fee-selection-summary");
    summary.textContent = `${rows.length} ${rows.length === 1 ? "contador" : "contadores"}`;
    results.append(summary);
    results.append(
      table(
        [
          "Nº",
          "Inmueble",
          "Suministro · periodo",
          "Fecha",
          "Imagen",
          "Lectura",
          "Consumo",
          "Incidencia",
        ],
        rows.map((meter, index) => {
          const readingDate = el("time", meter.date ? date(meter.date) : "—");
          readingDate.className = "fee-meter-date";
          if (meter.date) readingDate.dateTime = meter.date;
          readingDate.setAttribute("aria-label", `Fecha de lectura de ${meter.plot}`);
          const incident = document.createElement("input");
          incident.type = "text";
          incident.className = "fee-meter-incident-input";
          incident.maxLength = 500;
          incident.value = meter.incident || "";
          incident.placeholder = "Sin incidencias";
          incident.setAttribute("aria-label", `Incidencia de ${meter.plot}`);
          const statusText = el("span", "", "fee-meter-status");
          statusText.setAttribute("aria-live", "polite");
          const save = iconButton(
            `Guardar incidencia de ${meter.plot}`,
            async () => {
              const saved = await api.fees(
                `/services/${encodeURIComponent(meter.serviceBillId)}/readings/${encodeURIComponent(meter.propertyId)}`,
                "PATCH",
                { date: meter.date || "", incident: incident.value },
              );
              meter.date = saved.date;
              meter.incident = saved.incident;
              incident.value = saved.incident;
              save.disabled = true;
              save.dataset.feeDisabled = "true";
              statusText.textContent = "Guardado";
              toast("Incidencia del contador guardada.");
            },
            "save",
            "save",
          );
          save.classList.add("fee-meter-save");
          save.disabled = true;
          save.dataset.feeDisabled = "true";
          const markDirty = () => {
            save.disabled = incident.value === (meter.incident || "");
            save.dataset.feeDisabled = String(save.disabled);
            if (!save.disabled) statusText.textContent = "Cambios sin guardar";
          };
          incident.addEventListener("input", markDirty);
          const incidentCell = el("div", undefined, "fee-meter-incident");
          incidentCell.append(incident, save, statusText);
          return [
            String(index + 1),
            `<strong>${esc(meter.plot)}</strong>`,
            `${esc(meter.serviceLabel)}<small>${esc(meter.period)}</small>`,
            readingDate,
            meterPhotos(meter, root, ctx),
            `${formatReading(meter.current)} m³<small>Anterior ${formatReading(meter.previous)} m³</small>`,
            `${formatReading(meter.consumption)} m³`,
            incidentCell,
          ];
        }),
      ),
    );
  }
  supplyFilter.addEventListener("change", renderRows);
  search.addEventListener("input", renderRows);
  renderRows();
}

function serviceForm(ctx, service = null) {
  buildServiceEditor(ctx, service, {
    el,
    button,
    iconButton,
    tabBar,
    field,
    euroField,
    hint,
    info,
    money,
    amount,
    parseMoneyInput,
    parseReadingInput,
    formatReading,
    madridDate,
    serviceLabels,
    serviceMethods,
    serviceBillings,
    renderPanel,
    reloadAll,
    showService,
  });
}
function serviceRowsTable(
  items,
  method,
  serviceId = "",
  dataset = "service_breakdown",
  exportFilters = {},
) {
  const reading = method === "reading" || method === "mixed";
  const headers = ["Inmueble", "Coeficiente"];
  if (reading) headers.push("Lectura anterior", "Lectura actual", "Consumo");
  if (method === "mixed") headers.push("Parte fija", "Parte variable");
  headers.push("Importe");
  const result = table(
    headers,
    items.map((item) => {
      const previous = item.previous ?? item.reading?.previous,
        current = item.current ?? item.reading?.current,
        consumption = item.consumption ?? item.reading?.consumption,
        coefficient = item.effectiveCoefficient ?? item.snapshot?.coefficient ?? item.coefficient,
        row = [
          esc(item.plot || item.snapshot?.property || ""),
          coefficient === null || coefficient === undefined
            ? "—"
            : `${Number(coefficient).toFixed(2)} %`,
        ];
      if (reading)
        row.push(
          previous === null || previous === undefined ? "—" : `${formatReading(previous)} m³`,
          current === null || current === undefined ? "—" : `${formatReading(current)} m³`,
          consumption === null || consumption === undefined
            ? "—"
            : `${formatReading(consumption)} m³`,
        );
      if (method === "mixed") row.push(money(item.fixed || 0), money(item.variable || 0));
      row.push(money(item.amount));
      return row;
    }),
  );
  if (serviceId)
    exportList(
      result,
      dataset,
      items.map((i) => ({ id: `${serviceId}:${i.propertyId}` })),
      [
        "plot",
        "coefficient",
        ...(reading ? ["previous", "current", "consumption"] : []),
        ...(method === "mixed" ? ["fixed", "variable"] : []),
        "amount",
      ],
      exportFilters,
    );
  return result;
}
function informativeServiceSection(root, data, ctx) {
  const exportFilters = { ownerId: ctx.kind === "owner" ? ctx.id : "" };
  const list = data.informativeServices || [];
  if (!list.length) return;
  const section = el("section", undefined, "fee-services fee-informative-services");
  const heading = el("div", undefined, "fee-section-heading"),
    copy = el("div");
  copy.append(
    el("h3", "Repartos informativos", "fee-section-title"),
    el(
      "p",
      "Facturas de servicios repartidas solo a efectos informativos. No generan recibos ni deuda.",
      "form-intro",
    ),
  );
  heading.append(copy);
  section.append(heading);
  exportList(section, "informative_services", list, null, exportFilters);
  section.append(
    table(
      ["Servicio", "Periodo", "Total factura", "Tu parte", "Adjuntos", "Acción"],
      list.map((service) => {
        const mine = (service.properties || []).reduce((sum, property) => sum + property.amount, 0);
        return [
          `<strong>${esc(service.serviceLabel)}</strong><small>${esc(service.supplier || service.invoiceNumber || service.concept)}</small>${serviceReadingsHtml(service.properties)}`,
          `${esc(service.period)}<small>Vence ${esc(date(service.dueDate))}</small>`,
          money(service.totalAmount),
          `${money(mine)}<small>${esc(
            (service.properties || []).map((property) => property.plot).join(", "),
          )}</small>`,
          String((service.attachments || []).length || "—"),
          button("Ver reparto", () => showInformativeService(service, exportFilters)),
        ];
      }),
    ),
  );
  root.append(section);
}
function showInformativeService(service, exportFilters = {}) {
  const body = open("Reparto informativo");
  dialog.querySelector("h2").textContent =
    `Servicio de ${service.serviceLabel} · ${service.period}`;
  const header = el("div", undefined, "fee-receipt-header");
  header.innerHTML = `<h3>${esc(service.concept)}</h3><p>${esc(service.supplier || "Sin proveedor indicado")}${service.invoiceNumber ? ` · Factura ${esc(service.invoiceNumber)}` : ""} · Vence ${esc(date(service.dueDate))}</p><p><span class="fee-status fee-status-informative">Solo reparto informativo</span></p>`;
  body.append(header);
  info(
    body,
    "Este reparto no genera recibos ni deuda. El importe se muestra únicamente a efectos informativos.",
  );
  const mine = service.properties || [];
  const totals = el("div", undefined, "fee-summary");
  for (const [label, value] of [
    ["Total factura", service.totalAmount],
    ["Tu parte", mine.reduce((sum, property) => sum + property.amount, 0)],
  ]) {
    const cell = el("div");
    cell.append(el("span", label), el("strong", money(value)));
    totals.append(cell);
  }
  body.append(totals);
  if (service.legalBasis) info(body, `Base legal o acuerdo: ${service.legalBasis}`);
  if (service.notes) richInfo(body, service.notes);
  body.append(el("h3", "Tu reparto"));
  body.append(
    serviceRowsTable(mine, service.method, service.id, "informative_breakdown", exportFilters),
  );
  for (const warning of service.warnings || []) info(body, warning, true);
  if ((service.attachments || []).length) {
    body.append(el("h3", "Factura adjunta"));
    for (const attachment of service.attachments) {
      const row = el("div", undefined, "fee-proof"),
        link = el("a", attachment.fileName);
      link.href = `/api/fees/service-attachments/${encodeURIComponent(attachment.id)}/download`;
      link.download = attachment.fileName;
      row.append(link, el("span", date(attachment.createdAt)));
      body.append(row);
    }
  }
}
function informativeServiceNotice(root, ctx, data) {
  const count = (data.informativeServices || []).length;
  if (!count) return;
  const notice = el("div", undefined, "fee-informative-notice");
  notice.append(
    el(
      "p",
      `Tienes ${count} ${
        count === 1 ? "reparto informativo" : "repartos informativos"
      } de servicios sin deuda.`,
    ),
    button("Ver repartos informativos", () => {
      ctx.tab = "services";
      renderPanel(root, ctx);
    }),
  );
  root.append(notice);
}
async function showService(id, activePane = "overview") {
  const body = open("Servicio"),
    version = dialogVersion;
  info(body, "Cargando servicio…");
  try {
    const service = await api.fees(`/services/${encodeURIComponent(id)}`);
    if (version !== dialogVersion || !dialog.open) return;
    body.replaceChildren();
    dialog.querySelector("h2").textContent =
      `Servicio de ${service.serviceLabel} · ${service.period}`;
    const header = el("div", undefined, "fee-receipt-header");
    header.innerHTML = `<h3>${esc(service.concept)}</h3><div class="fee-header-meta"><p>${esc(service.supplier || "Sin proveedor indicado")}${service.invoiceNumber ? ` · Factura ${esc(service.invoiceNumber)}` : ""} · Vence ${esc(date(service.dueDate))}</p><span aria-hidden="true">-</span><p>${serviceStatus(service)}</p></div>`;
    body.append(header);
    const panes = new Map();
    const detailTabs = tabBar(
      body,
      [
        ["overview", "Resumen"],
        ["split", "Reparto"],
        ["receipts", "Recibos"],
        ["attachments", "Adjuntos"],
      ],
      activePane,
      (selected) => {
        for (const [key, pane] of panes) {
          pane.hidden = key !== selected;
          const tab = detailTabs.querySelector(`[data-tab="${key}"]`);
          tab.classList.toggle("active", key === selected);
          tab.setAttribute("aria-selected", String(key === selected));
          tab.tabIndex = key === selected ? 0 : -1;
        }
      },
      "Detalle del servicio",
    );
    for (const paneId of ["overview", "split", "receipts", "attachments"]) {
      const pane = el("section", undefined, "fee-detail-pane");
      pane.hidden = paneId !== activePane;
      pane.setAttribute("role", "tabpanel");
      pane.id = `fee-service-${paneId}`;
      const tab = detailTabs.querySelector(`[data-tab="${paneId}"]`);
      tab.id = `${pane.id}-tab`;
      tab.setAttribute("aria-controls", pane.id);
      pane.setAttribute("aria-labelledby", tab.id);
      panes.set(paneId, pane);
      body.append(pane);
    }
    const overview = panes.get("overview"),
      split = panes.get("split"),
      receipts = panes.get("receipts"),
      attachments = panes.get("attachments");
    if (service.cancelledAt)
      info(
        overview,
        `Anulado el ${date(service.cancelledAt)}. Motivo: ${service.cancellationReason}`,
        true,
      );
    for (const warning of service.warnings || []) info(overview, warning, true);
    if (service.needsRectification)
      info(
        overview,
        "Abre los recibos anulados para emitir su rectificación individual. También puedes anular el servicio completo si quedó sin efecto.",
        true,
      );
    const totals = el("div", undefined, "fee-summary");
    for (const [label, value] of [
      ["Total", service.totals.total],
      ...(service.totals.rectification ? [["Por rectificar", service.totals.rectification]] : []),
      ["Emitido", service.totals.issued],
      ["Cobrado", service.totals.paid],
      ["Pendiente", service.totals.outstanding],
      ["Anulado", service.totals.cancelled],
    ]) {
      const cell = el("div");
      cell.append(el("span", label), el("strong", money(value)));
      totals.append(cell);
    }
    overview.append(totals);
    info(
      overview,
      `Reparto ${serviceMethods[service.method] || service.method}. ${
        service.billing === "informative"
          ? "Solo reparto informativo: no genera recibos ni deuda."
          : "Cada inmueble recibe un recibo con su parte del reparto."
      }`,
    );
    if (service.legalBasis) info(overview, `Base legal o acuerdo: ${service.legalBasis}`);
    if (service.notes) richInfo(overview, service.notes);
    const serviceActions = el("div", undefined, "fee-service-actions");
    if (service.canEdit)
      serviceActions.append(
        button("Editar servicio", async () => {
          const current = dialogVersion;
          const data = await api.fees(`/communities/${encodeURIComponent(service.communityId)}`);
          if (current === dialogVersion && dialog.open) {
            const ctx = [...contexts.values()].find(
              (context) =>
                context.kind === "community" &&
                context.id === service.communityId &&
                context.root.isConnected,
            );
            if (ctx) {
              ctx.data = data;
              dialog.close();
              serviceForm(ctx, service);
            }
          }
        }),
      );
    if (!service.cancelledAt && service.status === "draft")
      serviceActions.append(button("Revisar y emitir", () => serviceEmission(service.id), true));
    if (!service.cancelledAt) {
      if (service.totals.paid > 0)
        info(overview, "Para anular el servicio primero revierte los cobros aplicados.", true);
      const cancel = iconButton(
        "Anular servicio",
        () =>
          reasonDialog(
            "Anular servicio",
            "Se anularán los recibos activos del servicio. Los cobros aplicados bloquean esta acción.",
            async (reason) => {
              await api.fees(`/services/${encodeURIComponent(service.id)}/cancel`, "POST", {
                reason,
              });
              dialog.close();
              await reloadAll();
              showService(service.id);
            },
          ),
        "delete",
        "void",
      );
      cancel.classList.add("btn-lg");
      cancel.disabled = service.totals.paid > 0;
      serviceActions.append(cancel);
    }
    if (serviceActions.childElementCount) overview.append(serviceActions);
    const splitHeading = el("div", undefined, "fee-section-heading fee-subheading");
    splitHeading.append(el("h3", "Reparto congelado"));
    const breakdown = serviceRowsTable(service.breakdown || [], service.method, service.id);
    const exportControl = breakdown.querySelector(":scope > .table-export-wrap");
    if (exportControl) splitHeading.append(exportControl);
    split.append(splitHeading, breakdown);
    if (service.subset)
      info(
        split,
        "El reparto incluye una selección de inmuebles; los coeficientes se renormalizaron entre los incluidos.",
      );
    for (const omitted of service.omitted || [])
      info(split, `${omitted.plot}: ${omitted.reason}.`, true);
    const readingPhotos = (service.attachments || []).filter(
      (attachment) => attachment.kind === "reading",
    );
    if (readingPhotos.length) {
      split.append(el("h3", "Fotos de contadores"));
      info(
        split,
        "Fotos aportadas como referencia de las lecturas. No alteran los importes del reparto.",
      );
      const plots = new Map(
        (service.breakdown || []).map((item) => [
          item.propertyId,
          item.plot || item.snapshot?.property || item.propertyId,
        ]),
      );
      for (const photo of readingPhotos) {
        const row = el("div", undefined, "fee-proof"),
          link = el("a", photo.fileName);
        link.href = `/api/fees/service-attachments/${encodeURIComponent(photo.id)}/download`;
        link.download = photo.fileName;
        row.append(el("span", plots.get(photo.propertyId) || photo.propertyId), link);
        split.append(row);
      }
    }
    if (service.receipts.length) {
      receipts.append(el("h3", "Recibos generados"));
      exportList(receipts, "receipts", service.receipts, [
        "property",
        "owners",
        "amount",
        "paid",
        "outstanding",
        "status",
      ]);
      receipts.append(
        table(
          ["Inmueble", "Titulares", "Importe", "Cobrado", "Pendiente", "Estado", "Acción"],
          service.receipts.map((receipt) => [
            esc(receipt.snapshot.property),
            esc(receipt.snapshot.owners.map((owner) => owner.name).join(", ")),
            money(receipt.amount),
            money(receipt.paid),
            money(receipt.outstanding),
            status(receipt),
            iconButton("Ver recibo", () => showReceipt(receipt.id), "info", "eye"),
          ]),
        ),
      );
    } else
      info(
        receipts,
        service.billing === "informative"
          ? "Este servicio es solo informativo y no genera recibos."
          : "Todavía no hay recibos emitidos de este servicio.",
      );
    attachments.append(el("h3", "Factura y adjuntos"));
    info(
      attachments,
      "Adjunta aquí la factura y los justificantes generales del servicio, en PDF, JPG, PNG o WebP. Para fotos de contadores, ve a Cuotas → Contadores y usa «Adjuntar fotos del contador» en la fila del inmueble; así quedan vinculadas a su lectura.",
    );
    const documents = (service.attachments || []).filter((item) => item.kind !== "reading");
    if (!documents.length) info(attachments, "Todavía no hay archivos adjuntos.");
    for (const attachment of documents) {
      const row = el("div", undefined, "fee-proof"),
        link = el("a", attachment.fileName);
      link.href = `/api/fees/service-attachments/${encodeURIComponent(attachment.id)}/download`;
      link.download = attachment.fileName;
      row.append(link, el("span", date(attachment.createdAt)));
      if (service.canEdit)
        row.append(
          iconButton(
            "Eliminar adjunto",
            async () => {
              await api.fees(`/service-attachments/${encodeURIComponent(attachment.id)}`, "DELETE");
              await reloadAll();
              await showService(service.id, "attachments");
              toast("Adjunto eliminado.");
            },
            "delete",
            "remove",
          ),
        );
      attachments.append(row);
    }
    if (!service.cancelledAt) {
      const upload = el("div", undefined, "fee-service-upload");
      upload.append(el("h4", "Añadir archivo"));
      const file = field(upload, "Seleccionar archivo", "file");
      file.accept = ".pdf,.jpg,.jpeg,.png,.webp";
      const formats = info(upload, "PDF, JPG, PNG o WebP. Máximo 10 MB por archivo.");
      formats.id = `${file.id}-formats`;
      file.setAttribute("aria-describedby", formats.id);
      const actions = el("div", undefined, "fee-service-actions");
      const close = iconButton("Cerrar adjuntos", () => dialog.close(), "cancel", "close");
      const save = iconButton(
        "Subir adjunto",
        async () => {
          if (!file.files[0]) throw new Error("Seleccioná un archivo.");
          if (file.files[0].size > 10 * 1024 * 1024) throw new Error("El archivo supera 10 MB.");
          const formData = new FormData();
          formData.append("file", file.files[0]);
          await api.fees(
            `/services/${encodeURIComponent(service.id)}/attachments`,
            "POST",
            formData,
          );
          await reloadAll();
          await showService(service.id, "attachments");
          toast("Adjunto guardado.");
        },
        "save",
        "disk",
        true,
      );
      close.classList.add("btn-lg");
      save.classList.add("btn-lg");
      actions.append(close, save);
      upload.append(actions);
      attachments.append(upload);
    }
  } catch (error) {
    if (version === dialogVersion) {
      body.replaceChildren();
      info(body, error.message, true);
    }
  }
}
async function serviceEmission(id) {
  const body = open("Emitir servicio"),
    version = dialogVersion;
  info(body, "Calculando la vista previa del reparto…");
  try {
    const batch = await api.fees(`/services/${encodeURIComponent(id)}/preview`, "POST");
    if (version !== dialogVersion || !dialog.open) return;
    body.replaceChildren();
    body.append(
      el("h3", `Vista previa · ${batch.serviceLabel} · ${batch.period} · ${money(batch.total)}`),
    );
    info(
      body,
      `Vencimiento ${date(batch.dueDate)}. ${
        batch.billing === "receipts"
          ? `Se crearán ${batch.rows.length} recibos, uno por inmueble, y se avisará a sus titulares.`
          : "Es un reparto informativo: no se crearán recibos ni deuda."
      }`,
    );
    for (const warning of batch.warnings) info(body, warning, true);
    body.append(serviceRowsTable(batch.rows, batch.method));
    body.append(
      button(
        batch.billing === "receipts"
          ? "Confirmar emisión de recibos"
          : "Confirmar reparto informativo",
        async () => {
          await api.fees(`/services/${encodeURIComponent(id)}/issue`, "POST", {
            token: batch.token,
          });
          dialog.close();
          await reloadAll();
          toast(
            batch.billing === "receipts"
              ? "Servicio emitido. Los recibos ya están disponibles para los propietarios."
              : "Reparto informativo guardado. No se generó deuda.",
          );
          showService(id);
        },
        true,
      ),
    );
  } catch (error) {
    if (version === dialogVersion) {
      body.replaceChildren();
      info(body, error.message, true);
    }
  }
}
function ownerName(id, data) {
  const owner = state.owners.find((o) => o.id === id);
  return owner
    ? `${owner.name} ${owner.surname}`
    : data.receipts.flatMap((r) => r.snapshot.owners).find((o) => o.id === id)?.name || id;
}
function periodicityLabel(months) {
  return (
    { 1: "Mensual", 3: "Trimestral", 6: "Semestral", 12: "Anual" }[Number(months)] ||
    `Cada ${months} meses`
  );
}
function modeLabel(mode) {
  return mode === "mixed"
    ? "Mixto: fijos y coeficiente"
    : mode === "manual"
      ? "Importes por inmueble"
      : "Por coeficiente";
}
/** Resumen del acuerdo que se va a aplicar, para no tener que leer la tabla. */
function planSummary(plan) {
  const months = Math.max(1, Number(plan.months) || 1);
  const perPeriod = Math.round((plan.annualAmount * months) / 12);
  const box = el("div", undefined, "fee-plan-summary");
  const title = el("p", undefined, "fee-plan-summary-title");
  title.textContent = `${plan.label ? `${plan.label} · ` : ""}Acuerdo aplicable desde ${date(plan.effectiveFrom)}`;
  const list = el("dl");
  for (const [label, value] of [
    ...(plan.label ? [["Nombre de la cuota", plan.label]] : []),
    ["Recaudación anual", money(plan.annualAmount)],
    ["Total por periodo", money(perPeriod)],
    ["Periodicidad", periodicityLabel(months)],
    ["Vencimiento", `Día ${plan.dueDay} de cada mes`],
    ["Reparto", modeLabel(plan.mode)],
  ]) {
    const item = el("div");
    item.append(el("dt", label), el("dd", value));
    list.append(item);
  }
  box.append(title, list);
  return box;
}
function configuration(ctx) {
  const body = open("Acuerdos de cuotas ordinarias"),
    data = ctx.data,
    manage = data.canManage && !ctx.readonly;
  info(
    body,
    manage
      ? "Aquí se define cuánto se cobra al año, cada cuánto se emite un recibo y cómo se reparte entre los inmuebles. Cada acuerdo es una versión con su fecha de aplicación: puedes corregirlo o quitarlo sin alterar los recibos ya emitidos."
      : "Cuotas acordadas por la comunidad: importe anual, periodicidad, reparto y día de vencimiento.",
  );
  if (data.plans.length) {
    body.append(el("h3", "Acuerdos guardados"));
    exportList(body, "plans", data.plans);
    body.append(
      table(
        [
          "Desde",
          "Recaudación anual",
          "Periodicidad",
          "Vence",
          "Acuerdo",
          manage ? "Acciones" : "",
        ],
        data.plans.map((plan) => {
          const cells = [
            `<strong>${esc(date(plan.effectiveFrom))}</strong><small>Rige desde ese mes</small>`,
            money(plan.annualAmount),
            esc(periodicityLabel(plan.months)),
            `Día ${esc(String(plan.dueDay))}`,
            esc(plan.agreement),
          ];
          if (manage) {
            const actions = el("div", undefined, "fee-row-actions");
            actions.append(
              iconButton("Editar acuerdo", () => planDialog(ctx, plan), "edit"),
              iconButton("Borrar acuerdo", () => removePlan(ctx, plan), "delete"),
            );
            cells.push(actions);
          }
          return cells;
        }),
      ),
    );
  } else {
    info(body, "Todavía no hay acuerdos guardados. Crea el primero para poder emitir recibos.");
  }
  if (!manage) return;
  // Mismo botón de añadir que el resto de la app, en la cabecera de la tabla:
  // así queda a la altura del botón de exportar y no suelto al final.
  const create = iconButton("Nuevo acuerdo", () => planDialog(ctx, null), "add");
  create.classList.add("btn-lg");
  const heading = body.querySelector(".fee-section-heading");
  if (heading) {
    let actions = heading.querySelector(":scope > .table-list-actions");
    if (!actions) {
      actions = el("div", undefined, "table-list-actions");
      for (const node of [...heading.children].filter(
        (node) => node.tagName !== "H3" && node.tagName !== "H4",
      ))
        actions.append(node);
      heading.append(actions);
    }
    actions.append(create);
  } else {
    const actions = el("div", undefined, "dialog-actions");
    actions.append(create);
    body.append(actions);
  }
}
function planDialog(ctx, plan = null) {
  const data = ctx.data,
    latest = data.plans[0],
    body = open(plan ? "Corregir acuerdo de cuotas" : "Nuevo acuerdo de cuotas");
  info(
    body,
    plan
      ? "Cambia los importes, la periodicidad o el reparto de este acuerdo. Los recibos ya emitidos conservan los importes con los que se generaron."
      : "El acuerdo fija el importe anual, cada cuánto se emite el recibo, qué día vence y cómo se reparte. Guardarlo no emite ningún recibo: después eliges el periodo.",
  );
  // 1. Importe y periodicidad
  body.append(el("h3", "1 · Importe y periodicidad", "fee-form-section"));
  const grid = el("div", undefined, "fee-form-grid");
  body.append(grid);
  // Recuadro con título: el total por recibo no queda como un párrafo suelto.
  const total = el("div", undefined, "fee-plan-total");
  const totalTitle = el("strong", "Total de cada recibo");
  const totalText = el("span");
  total.append(totalTitle, totalText);
  body.append(total);
  const planName = field(
    grid,
    "Nombre de la cuota (opcional)",
    "text",
    plan?.label || latest?.label || "",
  );
  planName.maxLength = 80;
  hint(
    planName,
    "Aparece como concepto en los recibos y en el resumen del acuerdo. Si lo dejas vacío se usa «Cuota <periodo>».",
  );
  const annual = euroField(
    grid,
    "Importe anual a recaudar (€)",
    plan?.annualAmount ?? latest?.annualAmount ?? "",
  );
  hint(annual, "Total anual aprobado en Junta para toda la comunidad.");
  const months = field(grid, "Periodicidad", "select", plan?.months || latest?.months || "1", [
    ["1", "Mensual (12 recibos al año)"],
    ["3", "Trimestral (4 recibos al año)"],
    ["6", "Semestral (2 recibos al año)"],
    ["12", "Anual (1 recibo al año)"],
  ]);
  hint(months, "Cada cuánto se emite un recibo con la parte proporcional del año.");
  const day = field(
    grid,
    "Día de vencimiento (1–28)",
    "number",
    plan?.dueDay || latest?.dueDay || 5,
  );
  day.min = "1";
  day.max = "28";
  day.required = true;
  hint(day, "Día del mes en que vence cada recibo.");
  // 2. Cuándo se aplica
  body.append(el("h3", "2 · Cuándo se aplica", "fee-form-section"));
  const when = el("div", undefined, "fee-form-grid");
  body.append(when);
  const hasReceipts =
    !!plan &&
    data.receipts.some(
      (r) =>
        !r.cancelledAt &&
        (r.kind || "ordinary") === "ordinary" &&
        (r.periodEnd || `${r.period}-28`) >= plan.effectiveFrom,
    );
  // El tipo debe ser «month» antes de asignar el valor: un input de fecha
  // descarta un valor AAAA-MM y el formulario de edición quedaría vacío.
  const from = field(
    when,
    "Aplicar desde (mes)",
    "month",
    plan ? plan.effectiveFrom.slice(0, 7) : "",
  );
  from.required = true;
  if (hasReceipts) {
    from.disabled = true;
    hint(
      from,
      "No se puede cambiar: ya hay recibos emitidos desde este mes. Crea un acuerdo nuevo para otra fecha.",
    );
  } else {
    hint(from, "Rige desde este mes; no modifica los recibos ya emitidos.");
  }
  const agreement = field(when, "Referencia del acuerdo de Junta", "text", plan?.agreement || "");
  agreement.maxLength = 300;
  agreement.required = true;
  hint(agreement, "Número de acta o fecha del acuerdo que respalda estos importes.");
  // 3. Reparto
  body.append(el("h3", "3 · Cómo se reparte", "fee-form-section"));
  const split = el("div", undefined, "fee-form-grid");
  body.append(split);
  const mode = field(split, "Reparto", "select", plan?.mode || latest?.mode || "coefficient", [
    ["coefficient", "Por coeficiente de participación"],
    ["manual", "Importes anuales aprobados por inmueble"],
  ]);
  hint(
    mode,
    "Coeficiente: reparte el importe anual según la participación de cada inmueble. Manual: fijas el importe anual de cada inmueble y debe sumar el total.",
  );
  const computeAmount = () => {
    const entered = Number(annual.value.replace(",", "."));
    const count = Math.max(1, Number(months.value) || 1);
    totalText.textContent =
      entered > 0 && Number.isFinite(entered)
        ? `Cada ${count === 1 ? "mes" : `${count} meses`} se emitirá un recibo por ${money(Math.round((entered * count * 100) / 12))} en total, repartido ${mode.value === "manual" ? "con los importes por inmueble que indiques" : "según el coeficiente de cada inmueble"}.`
        : "Completa el importe anual para ver cuánto se emitirá en cada periodo.";
  };
  const uniform = el("div", undefined, "fee-form-grid");
  body.append(uniform);
  const initialManual = data.properties.map(
    (p) => plan?.manual?.[p.id] ?? latest?.manual?.[p.id] ?? "",
  );
  const sameAmount =
    initialManual.length > 1 &&
    initialManual.every((value) => String(value || "").trim()) &&
    initialManual.every((value) => value === initialManual[0]);
  const sameForAll = field(
    uniform,
    "Mismo importe anual en todos los inmuebles",
    "checkbox",
    sameAmount,
  );
  const uniformAmount = euroField(
    uniform,
    "Importe anual por inmueble (€)",
    sameAmount ? initialManual[0] : "",
  );
  uniformAmount.closest(".fee-field").hidden = !sameAmount;
  hint(
    uniformAmount,
    "Se copia a todos los inmuebles. La suma total debe coincidir con el importe anual a recaudar.",
  );
  const manual = el("div", undefined, "fee-form-grid");
  body.append(manual);
  const manualInputs = {};
  for (const p of data.properties)
    manualInputs[p.id] = euroField(
      manual,
      `${p.plot} · importe anual (€)`,
      plan?.manual?.[p.id] ?? latest?.manual?.[p.id] ?? "",
    );
  const census = coefficientCensus(data.properties);
  const coefficientWarning = el("p", "", "fee-warning");
  coefficientWarning.textContent = `${coefficientCensusText(census)}. Puedes guardar el acuerdo, pero la emisión por coeficiente quedará bloqueada hasta que los coeficientes sumen 100 %.`;
  body.append(coefficientWarning);
  const syncManual = () => {
    const manualMode = mode.value === "manual";
    sameForAll.closest(".fee-check").hidden = !manualMode;
    uniformAmount.closest(".fee-field").hidden = !(manualMode && sameForAll.checked);
    manual.hidden = !manualMode || sameForAll.checked;
    coefficientWarning.hidden = manualMode || census.complete;
    if (manualMode && sameForAll.checked) {
      for (const input of Object.values(manualInputs)) input.value = uniformAmount.value;
    }
    computeAmount();
  };
  sameForAll.addEventListener("change", () => {
    if (sameForAll.checked && !uniformAmount.value.trim()) {
      uniformAmount.value =
        Object.values(manualInputs)
          .map((input) => input.value.trim())
          .find(Boolean) || "";
    }
    syncManual();
  });
  uniformAmount.addEventListener("input", () => {
    if (sameForAll.checked)
      for (const input of Object.values(manualInputs)) input.value = uniformAmount.value;
    computeAmount();
  });
  mode.addEventListener("change", syncManual);
  annual.addEventListener("input", computeAmount);
  months.addEventListener("change", computeAmount);
  syncManual();
  if (!plan && data.receipts.length) {
    const previous = data.receipts
      .filter((r) => !r.cancelledAt && (r.kind || "ordinary") === "ordinary")
      .map((r) => r.periodEnd || `${r.period}-28`)
      .sort()
      .at(-1);
    if (previous) {
      const end = new Date(`${previous}T12:00:00Z`);
      end.setUTCMonth(end.getUTCMonth() + 1, 1);
      from.min = end.toISOString().slice(0, 7);
    }
  }
  const save = iconButton(
    plan ? "Guardar cambios del acuerdo" : "Guardar acuerdo",
    async () => {
      await api.fees(
        plan ? `/communities/${ctx.id}/plans/${plan.id}` : `/communities/${ctx.id}/plans`,
        plan ? "PUT" : "POST",
        {
          label: planName.value.trim(),
          annualAmount: annual.value,
          months: Number(months.value),
          effectiveFrom: `${from.value}-01`,
          dueDay: Number(day.value),
          mode: mode.value,
          agreement: agreement.value,
          manual: Object.fromEntries(
            Object.entries(manualInputs).map(([id, input]) => [id, input.value]),
          ),
        },
      );
      dialog.close();
      await reloadAll();
      toast(plan ? "Acuerdo de cuotas actualizado." : "Acuerdo de cuotas guardado.");
      configuration(ctx);
    },
    "save",
    "disk",
    true,
  );
  save.classList.add("btn-lg");
  save.dataset.feeDefaultAction = "";
  const actions = el("div", undefined, "dialog-actions fee-dialog-actions");
  actions.append(save);
  body.append(actions);
}
function removePlan(ctx, plan) {
  const body = open("Quitar acuerdo de cuotas");
  info(
    body,
    `Se quitará el acuerdo que rige desde ${date(plan.effectiveFrom)} (${money(plan.annualAmount)} al año en ${periodicityLabel(plan.months).toLowerCase()}). Los recibos ya emitidos no se modifican.`,
    true,
  );
  const actions = el("div", undefined, "dialog-actions");
  actions.append(
    button("Cancelar", () => dialog.close()),
    button(
      "Quitar acuerdo",
      async () => {
        await api.fees(`/communities/${ctx.id}/plans/${plan.id}`, "DELETE");
        dialog.close();
        await reloadAll();
        toast("Acuerdo de cuotas quitado.");
        configuration(ctx);
      },
      true,
    ),
  );
  body.append(actions);
}
function emission(ctx) {
  const data = ctx.data;
  const census = coefficientCensus(data.properties);
  const body = open("Emitir cuotas de la comunidad");
  if (!data.plans.length) {
    info(
      body,
      "Guarda primero el acuerdo de cuotas: sin importe anual, reparto y periodicidad no se pueden emitir recibos.",
      true,
    );
    return;
  }
  info(
    body,
    "Se crea un recibo por cada inmueble para un periodo completo. Primero ves los importes y el vencimiento; después confirmas. La emisión no realiza ningún cargo bancario.",
  );
  body.append(el("h3", "1 · Elige el periodo", "fee-form-section"));
  // Por defecto el mes en curso; si el primer acuerdo rige más adelante, ese mes.
  const firstMonth = data.plans.at(-1)?.effectiveFrom.slice(0, 7) || madridDate().slice(0, 7),
    currentMonth = madridDate().slice(0, 7),
    month = field(
      body,
      "Mes de inicio del periodo",
      "month",
      currentMonth < firstMonth ? firstMonth : currentMonth,
    );
  month.required = true;
  hint(
    month,
    "Solo vale un mes que inicie un periodo del acuerdo aplicable: su mes de entrada en vigor y luego cada 1, 3, 6 o 12 meses. La vista previa todavía no crea recibos.",
  );
  // El acuerdo aplicable depende del mes elegido (los acuerdos son versiones).
  const summary = el("div");
  body.append(summary);
  const applicable = (period) => data.plans.find((plan) => plan.effectiveFrom <= `${period}-01`);
  const renderSummary = () => {
    summary.replaceChildren();
    const plan = applicable(month.value || madridDate().slice(0, 7));
    if (!plan) {
      info(
        summary,
        "Ningún acuerdo rige en ese mes. Elige un mes igual o posterior a la fecha de aplicación del acuerdo.",
        true,
      );
      return;
    }
    summary.append(planSummary(plan));
    if (plan.mode === "coefficient" && !census.complete)
      info(
        summary,
        `${coefficientCensusText(census)}. La emisión por coeficiente se bloqueará hasta que los coeficientes sumen 100 %.`,
        true,
      );
  };
  month.addEventListener("input", renderSummary);
  month.addEventListener("change", renderSummary);
  renderSummary();
  const output = el("div");
  let previewRequest = 0;
  const invalidate = () => {
    previewRequest++;
    output.replaceChildren();
  };
  month.addEventListener("input", invalidate);
  month.addEventListener("change", invalidate);
  body.append(el("h3", "2 · Revisa los importes", "fee-form-section"));
  const calculate = button("Calcular vista previa", async () => {
    if (!month.checkValidity() || !month.value) {
      month.reportValidity();
      return;
    }
    const version = dialogVersion,
      request = ++previewRequest,
      requestedPeriod = month.value,
      batch = await api.fees(`/communities/${ctx.id}/preview`, "POST", {
        period: requestedPeriod,
      });
    if (
      version !== dialogVersion ||
      !dialog.open ||
      request !== previewRequest ||
      month.value !== requestedPeriod
    )
      return;
    output.replaceChildren(
      el("h3", `Vista previa · ${batch.period} · Total ${money(batch.total)}`, "fee-form-section"),
    );
    info(
      output,
      `Se crearán ${batch.rows.length} ${batch.rows.length === 1 ? "recibo" : "recibos"} con vencimiento el ${date(batch.dueDate)}. Revisa el importe de cada inmueble antes de confirmar.`,
    );
    batch.warnings.forEach((w) => info(output, w, true));
    const confirmDebt = batch.requiresConfirmation
      ? field(
          output,
          "Confirmo la emisión aunque hay deuda pendiente de los titulares anteriores.",
          "checkbox",
          false,
        )
      : null;
    output.append(
      table(
        ["Inmueble", "Titulares", "Coeficiente", "Importe"],
        batch.rows.map((r) => [
          esc(r.snapshot.property),
          esc(r.snapshot.owners.map((o) => o.name).join(", ")),
          `${esc(r.snapshot.coefficient)} %`,
          money(r.amount),
        ]),
      ),
    );
    output.append(el("h3", "3 · Confirma la emisión", "fee-form-section"));
    const actions = el("div", undefined, "dialog-actions fee-dialog-actions");
    actions.append(
      button(
        "Confirmar emisión de estos recibos",
        async () => {
          if (month.value !== batch.period) {
            output.replaceChildren();
            throw new Error("El periodo cambió. Vuelve a calcular la vista previa.");
          }
          if (confirmDebt && !confirmDebt.checked)
            throw new Error("Marca la confirmación de la deuda pendiente antes de emitir.");
          await api.fees(`/communities/${ctx.id}/issue`, "POST", {
            period: batch.period,
            token: batch.token,
            confirmWarnings: !!batch.requiresConfirmation,
          });
          dialog.close();
          await reloadAll();
          toast("Recibos emitidos. No se ha realizado ningún cargo bancario.");
        },
        true,
      ),
    );
    output.append(actions);
  });
  calculate.dataset.feeDefaultAction = "";
  body.append(calculate);
  body.append(output);
}
function receiptSelector(parent, receipts, checked = false) {
  const inputs = [];
  for (const r of receipts
    .filter((r) => !r.cancelledAt && r.outstanding > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    const input = field(
      parent,
      `${r.snapshot.property} · ${r.concept || r.period} · pendiente ${money(r.outstanding)}`,
      "checkbox",
      checked,
    );
    inputs.push({ id: r.id, input, outstanding: r.outstanding });
  }
  const selected = () => inputs.filter((x) => x.input.checked).map((x) => x.id);
  selected.total = () =>
    inputs.filter((x) => x.input.checked).reduce((sum, x) => sum + x.outstanding, 0);
  selected.inputs = inputs;
  return selected;
}
function paymentForm(ctx, receipt = null) {
  const data = ctx.data,
    body = open("Registrar cobro o anticipo"),
    grid = el("div", undefined, "fee-form-grid");
  info(
    body,
    "Registra un dinero que ya has recibido (transferencia, ingreso o efectivo). Se aplica a los recibos pendientes del pagador y, si sobra, queda como saldo a favor para recibos futuros.",
  );
  body.append(el("h3", "1 · Quién paga y cuánto", "fee-form-section"));
  body.append(grid);
  const owners = new Map();
  for (const r of data.receipts) for (const o of r.snapshot.owners) owners.set(o.id, o.name);
  for (const p of state.properties.filter((p) => p.communityId === ctx.id))
    for (const id of p.ownerIds) owners.set(id, ownerName(id, data));
  if (!owners.size) {
    info(body, "La comunidad necesita inmuebles con propietarios para registrar cobros.");
    return;
  }
  const payer = field(
    grid,
    "Pagador *",
    "select",
    receipt?.snapshot.owners[0]?.id || [...owners.keys()][0],
    [...owners.entries()],
  );
  payer.required = true;
  const value = euroField(grid, "Importe recibido (€)", receipt?.outstanding ?? "");
  value.labels[0].textContent = "Importe recibido (€) *";
  hint(value, "El sobrante quedará como saldo a favor del pagador.");
  const paidOn = field(grid, "Fecha del cobro *", "date", madridDate());
  paidOn.max = madridDate();
  paidOn.required = true;
  const method = field(grid, "Forma de pago", "select", "transfer", Object.entries(methods));
  const reference = field(grid, "Referencia bancaria (opcional)", "text");
  reference.maxLength = 120;
  reference.closest(".fee-field").classList.add("fee-field-wide");
  hint(
    reference,
    "Nº de transferencia o concepto del ingreso. Si queda vacía, dos cobros con el mismo pagador, importe y fecha se consideran duplicados y pedirán confirmación.",
  );
  const duplicateBox = el("div", undefined, "fee-duplicate");
  duplicateBox.hidden = true;
  duplicateBox.append(
    el("strong", "Posible cobro duplicado"),
    el(
      "p",
      "Ya hay un cobro sin devolver con el mismo pagador, importe, fecha y referencia (la referencia vacía también cuenta). Si es un cobro distinto, confírmalo marcando la casilla.",
    ),
  );
  const duplicate = field(
    duplicateBox,
    "Confirmo que es otro cobro si coincide con uno registrado",
    "checkbox",
    false,
  );
  body.append(duplicateBox);
  body.append(el("h3", "2 · A qué recibos se aplica", "fee-form-section"));
  const debt = el("div", undefined, "fee-debt");
  debt.setAttribute("aria-live", "polite");
  const debtText = el("p");
  debt.append(el("span", "Situación del pagador", "fee-debt-label"), debtText);
  body.append(debt);
  info(
    body,
    "Se cubren primero los recibos más antiguos. Desmarca los que no quieras cobrar ahora.",
  );
  const selection = el("div", undefined, "fee-receipt-selection");
  body.append(selection);
  const distribution = el("div", undefined, "fee-payment-summary");
  distribution.setAttribute("aria-live", "polite");
  body.append(distribution);
  let ids;
  function updateDistribution() {
    const text = value.value.trim();
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(text) || Number(text.replace(",", ".")) <= 0) {
      distribution.classList.add("is-empty");
      distribution.replaceChildren(
        el(
          "p",
          text
            ? "Revisa el importe: debe ser positivo y tener como máximo dos decimales."
            : "Indica el importe recibido para ver cómo se reparte entre recibos y saldo a favor.",
        ),
      );
      return;
    }
    const entered = Number(text.replace(",", "."));
    const cents = Number.isFinite(entered) && entered > 0 ? Math.round(entered * 100) : 0;
    const applied = Math.min(cents, ids?.total() || 0);
    const appliedCell = el("div");
    appliedCell.append(el("span", "Aplicado a recibos"), el("strong", money(applied)));
    const creditCell = el("div");
    creditCell.append(el("span", "Saldo a favor"), el("strong", money(cents - applied)));
    distribution.classList.remove("is-empty");
    distribution.replaceChildren(appliedCell, creditCell);
  }
  function update() {
    selection.replaceChildren();
    ids = receiptSelector(
      selection,
      data.receipts.filter((r) => r.snapshot.owners.some((o) => o.id === payer.value)),
      true,
    );
    if (receipt && payer.value === receipt.snapshot.owners[0]?.id)
      for (const item of ids.inputs) item.input.checked = item.id === receipt.id;
    const pending = ids.inputs.reduce((sum, item) => sum + item.outstanding, 0);
    const payerName = owners.get(payer.value) || "";
    debtText.textContent = ids.inputs.length
      ? `${payerName} debe ${money(pending)} en ${ids.inputs.length} ${ids.inputs.length === 1 ? "recibo pendiente" : "recibos pendientes"}.`
      : `${payerName} no tiene recibos pendientes.`;
    if (ids.inputs.length) {
      const bulk = field(
        selection,
        "Seleccionar todos los recibos pendientes",
        "checkbox",
        ids.inputs.every((item) => item.input.checked),
      );
      bulk.closest("label").classList.add("fee-check-all");
      selection.prepend(bulk.closest("label"));
      bulk.addEventListener("change", () => {
        for (const item of ids.inputs) item.input.checked = bulk.checked;
        updateDistribution();
      });
      for (const item of ids.inputs)
        item.input.addEventListener("change", () => {
          bulk.checked = ids.inputs.every((x) => x.input.checked);
          updateDistribution();
        });
    } else {
      info(selection, "El cobro se guardará como saldo a favor del pagador.");
    }
    updateDistribution();
  }
  payer.addEventListener("change", update);
  value.addEventListener("input", updateDistribution);
  update();
  const requestId = crypto.randomUUID();
  // Mismo guardado que el resto de la app: icono de disquete, sin texto.
  const save = iconButton(
    "Guardar cobro",
    async () => {
      try {
        await api.fees(`/communities/${ctx.id}/payments`, "POST", {
          ownerId: payer.value,
          amount: value.value,
          paidOn: paidOn.value,
          method: method.value,
          reference: reference.value,
          receiptIds: ids(),
          requestId,
          confirmDuplicate: duplicate.checked,
        });
      } catch (error) {
        if (error.status === 409 && error.message.includes("Posible cobro duplicado"))
          duplicateBox.hidden = false;
        throw error;
      }
      dialog.close();
      await reloadAll();
      toast("Cobro registrado y aplicado a los recibos seleccionados.");
    },
    "save",
    "disk",
    true,
  );
  save.classList.add("btn-lg");
  // Enter en cualquier campo guarda, como en el resto de formularios de la app.
  save.dataset.feeDefaultAction = "";
  const cancel = iconButton("Cancelar", () => dialog.close(), "cancel", "close");
  cancel.classList.add("btn-lg");
  const actions = el("div", undefined, "dialog-actions fee-dialog-actions");
  actions.append(cancel, save);
  body.append(actions);
}
function creditForm(ctx, payment) {
  const body = open(`Aplicar saldo a favor · ${money(payment.credit)}`);
  const ids = receiptSelector(
    body,
    ctx.data.receipts.filter((r) => r.snapshot.owners.some((o) => o.id === payment.ownerId)),
    true,
  );
  if (!ids.inputs.length)
    info(body, "No hay recibos pendientes del pagador a los que aplicar este saldo.");
  const apply = button(
    "Aplicar saldo",
    async () => {
      if (!ids().length) throw new Error("Selecciona al menos un recibo pendiente.");
      await api.fees(`/payments/${payment.id}/allocate`, "POST", {
        receiptIds: ids(),
      });
      dialog.close();
      await reloadAll();
    },
    true,
  );
  const toggle = () => {
    apply.disabled = !ids().length;
  };
  for (const item of ids.inputs) item.input.addEventListener("change", toggle);
  toggle();
  body.append(apply);
}
function reasonDialog(title, description, action) {
  const body = open(title);
  info(body, description, true);
  const reason = field(body, "Motivo", "textarea");
  reason.maxLength = 500;
  reason.required = true;
  body.append(button("Cancelar", () => dialog.close()));
  body.append(
    button(
      "Confirmar",
      async () => {
        if (!reason.value.trim()) throw new Error("Indica el motivo.");
        await action(reason.value);
      },
      true,
    ),
  );
}
export async function showReceipt(id) {
  const body = open("Recibo"),
    version = dialogVersion;
  info(body, "Cargando recibo…");
  try {
    const r = await api.fees(`/receipts/${encodeURIComponent(id)}`);
    if (version !== dialogVersion || !dialog.open) return;
    body.replaceChildren();
    dialog.querySelector("h2").textContent =
      r.kind === "service"
        ? "Recibo de servicio"
        : r.kind === "assessment"
          ? "Recibo de derrama"
          : "Recibo de cuota ordinaria";
    // Acciones del recibo: se recogen y se colocan juntas al final, a la derecha.
    const bottomActions = [];
    const header = el("div", undefined, "fee-receipt-header");
    header.innerHTML = `<h3>${esc(r.snapshot.community)} · ${esc(r.snapshot.property)}</h3><p>${esc(r.concept || `Cuota ${r.period}`)} · Vencimiento ${esc(date(r.dueDate))}</p><p>${esc(r.snapshot.owners.map((o) => o.name).join(", "))}</p><p>${status(r)}</p>`;
    body.append(header);
    if (r.kind === "service") {
      const detail = el("div", undefined, "fee-service-receipt");
      // Todos los datos del servicio en un único párrafo, separados por guiones.
      const parts = [
        `${r.snapshot.serviceLabel || "Suministro"} - Periodo ${r.snapshot.servicePeriod || r.period}${
          r.snapshot.serviceSupplier ? ` - ${r.snapshot.serviceSupplier}` : ""
        }${r.snapshot.serviceInvoice ? ` - Factura ${r.snapshot.serviceInvoice}` : ""}`,
      ];
      if (
        r.snapshot.serviceReadingPrevious !== null &&
        r.snapshot.serviceReadingPrevious !== undefined &&
        r.snapshot.serviceReadingCurrent !== null &&
        r.snapshot.serviceReadingCurrent !== undefined
      )
        parts.push(
          `Lectura anterior: ${formatReading(r.snapshot.serviceReadingPrevious)} m³ - Lectura actual: ${formatReading(r.snapshot.serviceReadingCurrent)} m³${
            r.snapshot.serviceReadingConsumption !== null &&
            r.snapshot.serviceReadingConsumption !== undefined
              ? ` - Consumo: ${formatReading(r.snapshot.serviceReadingConsumption)} m³`
              : ""
          }`,
        );
      detail.append(el("p", parts.join(" - ")));
      body.append(detail);
      if ((r.serviceAttachments || []).length) {
        const attachments = el("div", undefined, "fee-service-receipt");
        attachments.append(el("strong", "Factura adjunta"));
        for (const attachment of r.serviceAttachments) {
          const row = el("div", undefined, "fee-proof"),
            link = el("a", attachment.fileName);
          link.href = `/api/fees/service-attachments/${encodeURIComponent(attachment.id)}/download`;
          link.download = attachment.fileName;
          row.append(link, el("span", date(attachment.createdAt)));
          attachments.append(row);
        }
        body.append(attachments);
      }
    }
    if (r.snapshot.assessmentPurpose) {
      const purpose = el("div", undefined, "fee-rich-content");
      purpose.innerHTML = richTextHtml(r.snapshot.assessmentPurpose);
      body.append(purpose);
    }
    const totals = el("div", undefined, "fee-summary");
    for (const [label, value] of [
      ["Importe", r.amount],
      ["Cobrado", r.paid],
      ["Pendiente", r.outstanding],
    ]) {
      const cell = el("div");
      cell.append(el("span", label), el("strong", money(value)));
      totals.append(cell);
    }
    body.append(totals);
    const community = state.communities.find((c) => c.id === r.communityId);
    const iban = r.snapshot.communityIban || community?.iban || "";
    if (iban) {
      const paymentInfo = el("div", undefined, "fee-payment-info");
      paymentInfo.append(el("strong", "Datos para transferencia"), el("span", iban));
      body.append(paymentInfo);
    }
    if (r.canManage && !r.cancelledAt && r.outstanding > 0) {
      const registerPayment = button("Registrar Cobro", async () => {
        const current = dialogVersion;
        const data = await api.fees(`/communities/${encodeURIComponent(r.communityId)}`);
        if (current === dialogVersion && dialog.open) paymentForm({ id: r.communityId, data }, r);
      });
      registerPayment.classList.add("fee-receipt-payment");
      bottomActions.push(registerPayment);
    }
    if (r.snapshot.agreement || r.id) {
      const reference = el("div", undefined, "fee-receipt-reference");
      reference.append(
        el("strong", "Acuerdo de la comunidad"),
        el("span", `${r.snapshot.agreement || "Sin referencia"} · Identificador: ${r.id}`),
      );
      body.append(reference);
    }
    if (r.cancelledAt)
      info(body, `Anulado el ${date(r.cancelledAt)}. Motivo: ${r.cancellationReason}`, true);
    if (r.rectifiesReceiptId) {
      info(body, `Rectifica al recibo ${r.rectifiesReceiptId}. Motivo: ${r.rectificationReason}`);
      body.append(button("Ver recibo original", () => showReceipt(r.rectifiesReceiptId)));
    }
    if (r.rectifiedBy)
      body.append(button("Ver recibo rectificado", () => showReceipt(r.rectifiedBy)));
    if (r.canManage && r.canRectify)
      body.append(button("Rectificar recibo anulado", () => receiptRectification(r)));
    if (r.payments.length)
      exportList(
        body,
        "receipt_payments",
        r.payments.map((p) => ({ id: `${r.id}:${p.id}` })),
      );
    if (r.payments.length)
      body.append(
        table(
          ["Fecha", "Movimiento", "Importe", "Estado"],
          r.payments.map((p) => [
            date(p.paidOn),
            esc(methods[p.method]),
            money(p.amount),
            p.reversedAt ? `Devuelto<small>${esc(p.reversalReason)}</small>` : "Aplicado",
          ]),
        ),
      );
    const download = iconButton(
      "Descargar extracto del recibo",
      () => downloadReceipt(r),
      "download",
      "download",
    );
    download.classList.add("btn-lg");
    bottomActions.push(download);
    body.append(el("h3", "Justificantes"));
    info(
      body,
      "Aceptar un justificante no registra un cobro. Administración confirma el movimiento bancario y registra el pago por separado.",
    );
    for (const proof of r.proofs) {
      const row = el("div", undefined, "fee-proof"),
        link = el("a", proof.fileName);
      link.href = `/api/fees/proofs/${encodeURIComponent(proof.id)}/download`;
      link.download = proof.fileName;
      row.append(
        link,
        el(
          "span",
          {
            pending: "Pendiente de revisión",
            accepted: "Aceptado para comprobación bancaria",
            rejected: "Rechazado",
          }[proof.status],
        ),
      );
      if (proof.note) row.append(el("p", proof.note));
      if (r.canManage && proof.status === "pending")
        for (const [status, label] of [
          ["accepted", "Aceptar justificante"],
          ["rejected", "Rechazar"],
        ])
          row.append(
            button(label, () =>
              reasonDialog(
                label,
                "Indica el resultado de la revisión. El cobro se registra por separado.",
                async (note) => {
                  await api.fees(`/proofs/${proof.id}/review`, "POST", {
                    status,
                    note,
                  });
                  await reloadAll();
                  await showReceipt(id);
                },
              ),
            ),
          );
      body.append(row);
    }
    const user = getCurrentUser(),
      own = r.snapshot.owners.some((o) =>
        state.owners.some((p) => p.id === o.id && p.userId === user?.id),
      );
    if (own && !r.cancelledAt && r.outstanding > 0) {
      const file = field(
        body,
        "Adjuntar justificante (PDF, JPG, PNG o WebP; máximo 10 MB)",
        "file",
      );
      file.accept = ".pdf,.jpg,.jpeg,.png,.webp";
      body.append(
        button(
          "Enviar justificante para revisión",
          async () => {
            if (!file.files[0]) throw new Error("Selecciona un archivo.");
            if (file.files[0].size > 10 * 1024 * 1024) throw new Error("El archivo supera 10 MB.");
            const form = new FormData();
            form.append("file", file.files[0]);
            await api.fees(`/receipts/${id}/proofs`, "POST", form);
            await reloadAll();
            await showReceipt(id);
            toast("Justificante enviado para revisión.");
          },
          true,
        ),
      );
    }
    if (r.canManage && !r.cancelledAt && r.paid === 0) {
      const cancelReceipt = button("Anular recibo", () =>
        reasonDialog(
          "Anular recibo",
          "El recibo conservará su historial y dejará de tener saldo pendiente.",
          async (reason) => {
            await api.fees(`/receipts/${id}/cancel`, "POST", { reason });
            await reloadAll();
            await showReceipt(id);
          },
        ),
      );
      cancelReceipt.className = "danger-button";
      bottomActions.push(cancelReceipt);
    }
    if (bottomActions.length) {
      const actions = el("div", undefined, "dialog-actions fee-dialog-actions fee-receipt-actions");
      actions.append(...bottomActions);
      body.append(actions);
    }
  } catch (error) {
    if (version === dialogVersion) {
      body.replaceChildren();
      info(body, error.message, true);
    }
  }
}
function receiptRectification(receipt) {
  const body = open("Rectificar recibo anulado"),
    version = dialogVersion;
  info(
    body,
    `Se emitirá un único recibo para ${receipt.snapshot.property}. El original conservará su historial.`,
  );
  const value = euroField(body, "Importe (€)", receipt.amount);
  value.readOnly = !!(receipt.assessmentId || receipt.serviceBillId);
  if (value.readOnly) info(body, "El importe está fijado por el reparto aprobado.");
  const dueDate = field(body, "Vencimiento", "date", receipt.dueDate);
  const reason = field(body, "Motivo de la rectificación", "textarea");
  const preview = el("div");
  const invalidate = () => preview.replaceChildren();
  for (const input of [value, dueDate, reason]) input.addEventListener("input", invalidate);
  body.append(
    button("Revisar rectificación", async () => {
      const input = { amount: value.value, dueDate: dueDate.value, reason: reason.value };
      const batch = await api.fees(
        `/receipts/${encodeURIComponent(receipt.id)}/rectification/preview`,
        "POST",
        input,
      );
      if (
        version !== dialogVersion ||
        !dialog.open ||
        value.value !== input.amount ||
        dueDate.value !== input.dueDate ||
        reason.value !== input.reason
      )
        return;
      preview.replaceChildren();
      info(
        preview,
        `${batch.snapshot.property}: ${money(batch.amount)}. Vencimiento: ${date(batch.dueDate)}. Motivo: ${batch.reason}`,
      );
      preview.append(
        button(
          "Emitir recibo rectificado",
          async () => {
            const replacement = await api.fees(
              `/receipts/${encodeURIComponent(receipt.id)}/rectify`,
              "POST",
              { ...input, token: batch.token },
            );
            await reloadAll();
            await showReceipt(replacement.id);
            toast("Recibo rectificado emitido.");
          },
          true,
        ),
      );
    }),
  );
  body.append(preview);
}
function downloadReceipt(r) {
  const community = state.communities.find((c) => c.id === r.communityId);
  const rows = [
    ["Comunidad", r.snapshot.community],
    ["Inmueble", r.snapshot.property],
    ["Titulares", r.snapshot.owners.map((o) => o.name).join(" / ")],
    ["Recibo", r.id],
    ["Concepto", r.concept || `Cuota ${r.period}`],
    ...(r.snapshot.assessmentPurpose
      ? [["Motivo de la derrama", htmlToText(r.snapshot.assessmentPurpose)]]
      : []),
    ...(r.kind === "service"
      ? [
          ["Servicio", r.snapshot.serviceLabel || ""],
          ["Periodo del servicio", r.snapshot.servicePeriod || r.period],
          ["Proveedor", r.snapshot.serviceSupplier || ""],
          ["Factura", r.snapshot.serviceInvoice || ""],
          [
            "Lectura anterior (m³)",
            r.snapshot.serviceReadingPrevious === null ||
            r.snapshot.serviceReadingPrevious === undefined
              ? ""
              : formatReading(r.snapshot.serviceReadingPrevious),
          ],
          [
            "Lectura actual (m³)",
            r.snapshot.serviceReadingCurrent === null ||
            r.snapshot.serviceReadingCurrent === undefined
              ? ""
              : formatReading(r.snapshot.serviceReadingCurrent),
          ],
          [
            "Consumo (m³)",
            r.snapshot.serviceReadingConsumption === null ||
            r.snapshot.serviceReadingConsumption === undefined
              ? ""
              : formatReading(r.snapshot.serviceReadingConsumption),
          ],
        ]
      : []),
    ["Periodo", r.period],
    ["Vencimiento", r.dueDate],
    ["Importe EUR", amount(r.amount)],
    ["Cobrado EUR", amount(r.paid)],
    ["Pendiente EUR", amount(r.outstanding)],
    ["Estado", labels[r.status]],
    ["Acuerdo", r.snapshot.agreement],
    ["IBAN para transferencia", r.snapshot.communityIban || community?.iban || ""],
    ["", ""],
    ["Fecha", "Método", "Aplicado EUR", "Estado"],
  ];
  for (const p of r.payments)
    rows.push([
      p.paidOn,
      methods[p.method],
      amount(p.amount),
      p.reversedAt ? "Devuelto" : "Aplicado",
    ]);
  const csv =
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map(
            (v) =>
              '"' +
              String(v)
                .replace(/^\s*[=+@-]/, "'$&")
                .replaceAll('"', '""') +
              '"',
          )
          .join(";"),
      )
      .join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
    a = document.createElement("a");
  a.href = url;
  a.download = `${
    r.kind === "service" ? "servicio" : r.kind === "assessment" ? "derrama" : "cuota"
  }-${r.period}-${r.id.slice(0, 8)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Links from both notification inboxes open the same authorized receipt detail.
window.addEventListener("fees:receipt", (event) => {
  // El recibo se abre sobre el buzón: al cerrarlo se vuelve al aviso de origen.
  if (feeNavigation().visible) window.location.hash = "#cuotas";
  showReceipt(event.detail.id);
});
