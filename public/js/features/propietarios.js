import { openCascadeWizard } from "./cascade-wizard.js";
import { sanitizeHtml, escapeHtml } from "../html.js";

import { api } from "../api.js";
import { mountFeeShortcut } from "./fees.js";
import {
  state,
  refreshState,
  getCurrentOwnerProfileId,
  ownerProperties,
  ownerTenants,
  getTenantContractStatus,
  propertyOwnerIds,
  getCurrencies,
  PROPERTY_TYPE_LABELS,
  hasPermission,
  roleHasPermission,
  requirePermission,
} from "../state.js";
import {
  toast,
  digitsOnly,
  digitsIban,
  formatPhone,
  formatIban,
  maskIbanField,
  isValidIdentityDocument,
  normalizeIdentityDocument,
  detectDocumentType,
  isValidIban,
  isValidPhone,
  isValidEmail,
  makeSelectSearchable,
  showValidationErrors,
  armarGuardia,
  limpiarGuardia,
  intentarCerrar,
} from "../utils.js";
import { setupTerritory, getLocationById, isValidPostalCode } from "../territory.js";
import { REQUIRED_DOCUMENTS, missingRequiredDocuments } from "../document-requirements.js";
import {
  ownerPropertyEditingLocked,
  ownershipChanged,
  ownerSavedMessage,
} from "../owner-self-service.js";
import {
  parseNotificationChannels,
  serializeNotificationChannels,
} from "../notification-channels.js";
import { createDataTable } from "../table.js";
import { createExportDropdown } from "../export-client.js";
import { createDocumentLibrary } from "../document-library.js";
import { createRichText } from "../rich-text.js";
import {
  editingDocs,
  renderOwnerDialogDocs,
  openDocViewer as engineOpenDocViewer,
} from "../docs-engine.js";
import {
  getOwnerDocStatus,
  getDocBadgeClass,
  getDocBadgeText,
  addOwnerNotification,
  sendAdminEmailNotification,
  openAdminEmail,
} from "./notificaciones.js";
import { openTenantEditor, openTenantDetail, openTenantDelete } from "./inquilinos.js";
import { openPropertyDetail, openPropertyEditor } from "./inmuebles.js";
import { openCommunityEditor } from "./comunidades.js";
import { renderConsentSummary, resetConsentSummary } from "./consent-summary.js";

// Icono de papelera estándar de la app para quitar una membresía.
const MEMBERSHIP_REMOVE_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

let ownerTable = null;
// Inmuebles asociados en el editor de propietario (modelo N:M) + % de titularidad por inmueble
let editingOwnerProperties = [];
let editingOwnerPropertyVersions = new Map();
let editingOwnerOriginalPropertyIds = [];
let editingOwnerOriginalPropertyPercentages = {};
let editingOwnerPropertyPercentages = {};
// Inmuebles vinculados al propietario en edición en los que este propietario reside (vive).
let editingOwnerResidentPropertyIds = new Set();
let editingOwnerOriginalResidentPropertyIds = new Set();
// Membresías en comunidades: una persona (un DNI) puede pertenecer a varias.
let editingOwnerMemberships = [];
const membershipRoles = {
  member: "Socio",
  president: "Presidente",
  vice_president: "Vicepresidente",
  secretary: "Secretario",
  treasurer: "Tesorero",
  administrator: "Administrador",
};
const membershipStatuses = {
  active: "Activo",
  inactive: "Inactivo",
  pending: "Pendiente",
};

// Icono de "ver" real (ojo) para los botones de acción de propietarios.
const ICON_VIEW = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICON_EDIT = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg>`;
const ICON_DELETE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;
const ICON_CASCADE_DELETE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h12M13 6v3M5 6v14a1 1 0 0 0 1 1h4M7 6V4h4v2"/><path d="M8 10v7"/><path d="M15 12h7M17 10v4M12 18h10M19 16v4"/></svg>`;
const ICON_DOCS = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"></path></svg>`;
const ICON_UNLINK_SM = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"> <line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

function iconBtn(className, title, ariaLabel, svg) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `icon-action-btn ${className}`;
  btn.title = title;
  btn.setAttribute("aria-label", ariaLabel);
  btn.innerHTML = sanitizeHtml(svg);
  return btn;
}

const contactVerify = {
  phone: { value: "", verified: false, pending: false, challengeId: "", verifiedAt: "" },
  email: { value: "", verified: false, pending: false, challengeId: "", verifiedAt: "" },
};

function populateCurrencySelect(selected) {
  const select = document.querySelector("#owner-form")?.elements.currency;
  if (!select) return;
  select.replaceChildren();
  getCurrencies().forEach((c) => select.add(new Option(c.name, c.code)));
  select.value = selected || state.settings?.monedaPorDefecto || "EUR";
}

// Elementos de Propietarios
const ownerCount = document.querySelector("#owner-result-count");
const ownerSearch = document.querySelector("#search-owners");
const ownerForm = document.querySelector("#owner-form");
const ownerDialog = document.querySelector("#owner-dialog");
const ownerDeleteDialog = document.querySelector("#owner-delete-dialog");
const ownerError = document.querySelector("#owner-form-error");
const ownerValidationDialog = document.querySelector("#owner-validation-dialog");
const ownerValidationList = document.querySelector("#owner-validation-list");
// Control territorial unificado: municipio → provincia → código postal.
const ownerTerritory = setupTerritory(ownerForm);
// Observaciones con formato (mismo editor que usa la ficha de comunidad).
const ownerNotes = createRichText({
  editor: document.querySelector("#owner-notes-editor"),
  input: ownerForm.elements.notes,
  toolbar: document.querySelector("#owner-notes-toolbar"),
});
const phoneVerifyStatus = document.querySelector("#phone-verify-status");
const emailVerifyStatus = document.querySelector("#email-verify-status");

const ownerDetailDialog = document.querySelector("#owner-detail-dialog");
const closeOwnerDetailDialog = document.querySelector("#close-owner-detail-dialog");
const closeOwnerDetailBtn = document.querySelector("#close-owner-detail-btn");
const ownerDetailEditBtn = document.querySelector("#owner-detail-edit-btn");
const ownerDetailDocsGrid = document.querySelector("#owner-detail-docs-grid");
const ownerDetailDocCount = document.querySelector("#owner-detail-doc-count");
const ownerDetailApprovalPanel = document.querySelector("#owner-detail-approval-panel");
const ownerDetailPropertyCommunity = document.querySelector("#owner-detail-property-community");
const ownerDetailPropertySelect = document.querySelector("#owner-detail-property-select");
const ownerDetailPropertyCount = document.querySelector("#owner-detail-property-count");
const ownerDetailViewPropertyBtn = document.querySelector("#owner-detail-view-property");
const ownerDetailTenantList = document.querySelector("#owner-detail-tenant-list");
const ownerDetailTenantEmpty = document.querySelector("#owner-detail-tenant-empty");
const ownerConsentSummary = document.querySelector("#owner-consent-summary");

// El diálogo de edición se reutiliza en modo lectura para «Ver» propietario.
let ownerDialogReadOnly = false;

// Biblioteca documental con carpetas, igual que la ficha de inquilinos.
const ownerDocumentLibraryHost = document.querySelector("#owner-document-library");

function ownerLibraryData(ownerId) {
  const owner = state.owners.find((item) => item.id === ownerId);
  return {
    documents: owner?.libraryDocuments || [],
    folders: owner?.documentFolders || [],
  };
}

async function refreshOwnerLibraries() {
  await refreshState();
  ownerDocumentsLibrary?.refresh();
}

const ownerDocumentsLibrary = ownerDocumentLibraryHost
  ? createDocumentLibrary({
      container: ownerDocumentLibraryHost,
      entityType: "owner",
      category: "document",
      getEntityId: () => state.ui.editingOwnerId,
      getData: () => ownerLibraryData(state.ui.editingOwnerId),
      settings: () => state.settings,
      countEl: "#owner-doc-count",
      // Editar la ficha no autoriza a tocar el expediente: el servidor exige
      // owner:manage o owner:documents:submit además de document:upload.
      // El expediente documental se rige por sus propios permisos: el titular
      // puede subir archivos aunque la ficha de datos esté en solo lectura.
      canWrite: () =>
        !!state.ui.editingOwnerId &&
        (hasPermission("owner:manage", state.ui.editingOwnerId) ||
          hasPermission("owner:documents:submit", state.ui.editingOwnerId)) &&
        hasPermission("document:upload", state.ui.editingOwnerId),
      canDelete: () =>
        !ownerDialogReadOnly &&
        !!state.ui.editingOwnerId &&
        hasPermission("document:delete", state.ui.editingOwnerId),
      onChange: refreshOwnerLibraries,
      emptyText: "Subí documentación adicional del propietario y organizala en carpetas.",
    })
  : null;

// Pestañas del Formulario de Propietario (5 tabs)
const ownerTabsRoot = document.querySelectorAll(".community-editor-tab[data-owner-tab]");
const ownerPanesRoot = document.querySelectorAll(".community-editor-pane[data-owner-pane]");
const tabDocsBadge = document.querySelector("#tab-docs-badge");
const ownerPropertiesList = document.querySelector("#owner-properties-list");
const ownerPropertyCount = document.querySelector("#owner-property-count");
const ownerPropertyLinkPanel = document.querySelector("#owner-property-link-panel");
const ownerPropertyLinkSelect = document.querySelector("#owner-property-link-select");

// Diálogos de Documentación y Aprobación
const docSuccessDialog = document.querySelector("#doc-success-dialog");
const closeDocSuccessBtn = document.querySelector("#close-doc-success-btn");
const btnViewAdminEmail = document.querySelector("#btn-view-admin-email");

const docViewerDialog = document.querySelector("#doc-viewer-dialog");
const closeDocViewerDialog = document.querySelector("#close-doc-viewer-dialog");
const closeDocViewerBtn = document.querySelector("#close-doc-viewer-btn");

const docRejectDialog = document.querySelector("#doc-reject-dialog");
const docRejectForm = document.querySelector("#doc-reject-form");
const closeDocRejectDialog = document.querySelector("#close-doc-reject-dialog");
const cancelDocRejectBtn = document.querySelector("#cancel-doc-reject-btn");
const docRejectReason = document.querySelector("#doc-reject-reason");

export function visibleOwners() {
  return state.owners.filter((owner) => hasPermission("owner:read", owner.id));
}

function ownerCommunityNames(owner) {
  const linked = ownerProperties(owner);
  const names = [
    ...new Set(
      linked
        .map(
          (property) =>
            property.communityName ||
            state.communities.find((community) => community.id === property.communityId)?.name ||
            "",
        )
        .filter(Boolean),
    ),
  ];
  if (names.length === 0 && owner.communityName) names.push(owner.communityName);
  return names;
}

export function renderOwners() {
  const newOwnerBtn = document.querySelector("#new-owner");
  if (newOwnerBtn)
    newOwnerBtn.hidden = state.activeRole === "owner" || !hasPermission("owner:create");
  if (!ownerTable) {
    ownerTable = createDataTable({
      addButton: document.querySelector("#new-owner"),
      mount: document.querySelector("#propietarios-table"),
      storageKey: "propietarios",
      searchInput: ownerSearch,
      countEl: ownerCount,
      entitySingular: "propietario",
      entityPlural: "propietarios",
      emptyTitle: "No hay propietarios que mostrar",
      emptyText: "Crea un propietario o ajusta los criterios de búsqueda.",
      getRows: () => visibleOwners(),
      columns: [
        {
          key: "community",
          label: "Comunidad",
          value: (owner) => ownerCommunityNames(owner).join(", ") || "Sin comunidad",
          defaultVisible: true,
          render: (owner) => {
            const names = ownerCommunityNames(owner);
            const cell = document.createElement("div");
            if (names.length === 0) {
              cell.textContent = "Sin comunidad";
              return cell;
            }
            names.forEach((name, idx) => {
              if (idx > 0) cell.append(", ");
              const community = state.communities.find((item) => item.name === name);
              if (!community) {
                cell.append(name);
                return;
              }
              const link = document.createElement("button");
              link.type = "button";
              link.className = "text-link-button";
              link.textContent = name;
              link.addEventListener("click", () =>
                openCommunityEditor(community.id, "details", true),
              );
              cell.append(link);
            });
            return cell;
          },
        },
        {
          key: "properties",
          label: "Inmueble",
          value: (owner) =>
            ownerProperties(owner)
              .map((property) => property.plot)
              .join(", ") || "Sin inmuebles",
          defaultVisible: true,
          render: (owner) => {
            const linkedProperties = ownerProperties(owner);
            const cell = document.createElement("div");
            if (linkedProperties.length === 0) {
              cell.textContent = "Sin inmuebles";
              return cell;
            }
            linkedProperties.forEach((property, idx) => {
              if (idx > 0) cell.append(", ");
              const link = document.createElement("button");
              link.type = "button";
              link.className = "text-link-button";
              link.textContent = property.plot || "Inmueble";
              link.addEventListener("click", () =>
                openPropertyEditor(property.id, "general", true),
              );
              cell.append(link);
            });
            return cell;
          },
        },
        {
          key: "name",
          label: "Propietario",
          value: (owner) => `${owner.name} ${owner.surname}`,
          defaultVisible: true,
          render: (owner) => {
            const name = document.createElement("span");
            name.className = "community-name";
            name.textContent = `${owner.name} ${owner.surname}`;
            return name;
          },
        },
        {
          key: "dni",
          label: "DNI / NIE / CIF",
          value: (owner) => owner.dni,
        },
        {
          key: "address",
          label: "Dirección",
          value: (owner) => owner.address,
          defaultVisible: true,
        },
        { key: "city", label: "Municipio", value: (owner) => owner.city, defaultVisible: true },
        {
          key: "member",
          label: "Condición",
          value: (owner) => (owner.isMember ? "Asociado" : "No asociado"),
          render: (owner) => {
            const badge = document.createElement("span");
            badge.className = `status-badge ${owner.isMember ? "member" : "non-member"}`;
            badge.textContent = owner.isMember ? "Asociado" : "No asociado";
            return badge;
          },
        },
        {
          key: "docs",
          label: "Documentación",
          value: (owner) => getDocBadgeText(getOwnerDocStatus(owner), owner),
          render: (owner) => {
            const docStatus = getOwnerDocStatus(owner);
            const badge = document.createElement("span");
            badge.className = `status-badge ${getDocBadgeClass(docStatus)}`;
            badge.textContent = getDocBadgeText(docStatus, owner);
            return badge;
          },
        },
        {
          key: "contact",
          label: "Contacto",
          value: (owner) => `${owner.phone || ""} ${owner.email || ""}`,
          render: (owner) => {
            const cell = document.createElement("div");
            const phoneSpan = document.createElement("span");
            phoneSpan.textContent = owner.phone ? formatPhone(owner.phone) : "—";
            cell.append(phoneSpan);
            if (owner.email) {
              const emailSpan = document.createElement("span");
              emailSpan.className = "community-notes";
              emailSpan.textContent = owner.email;
              cell.append(emailSpan);
            }
            return cell;
          },
        },
        {
          key: "actions",
          label: "Acciones",
          srOnlyLabel: true,
          defaultVisible: true,
          hideable: false,
          groupable: false,
          sortable: false,
          value: () => "",
          render: (owner) => {
            const isOwner = state.activeRole === "owner";
            const wrap = document.createElement("div");
            wrap.className = "row-actions";
            const btnInfo = iconBtn(
              "btn-info",
              isOwner ? "Ver mi expediente y documentos" : "Más info y aprobación",
              `Ficha detallada de ${owner.name} ${owner.surname}`,
              ICON_VIEW,
            );
            btnInfo.addEventListener("click", () => openOwnerDetail(owner.id));
            wrap.append(btnInfo);
            const canEdit = hasPermission(isOwner ? "owner:edit" : "owner:manage", owner.id);
            if (canEdit) {
              const btnDocs = iconBtn(
                "btn-docs",
                isOwner ? "Gestionar / subir mi documentación" : "Subir y gestionar documentación",
                `Documentación de ${owner.name} ${owner.surname}`,
                ICON_DOCS,
              );
              btnDocs.addEventListener("click", () => openOwnerEditor(owner.id, "docs"));
              const btnEdit = iconBtn(
                "btn-edit",
                isOwner ? "Editar mis datos personales" : "Editar datos personales",
                `Editar ${owner.name} ${owner.surname}`,
                ICON_EDIT,
              );
              btnEdit.addEventListener("click", () => openOwnerEditor(owner.id, "general"));
              wrap.append(btnDocs, btnEdit);
            }
            if (!isOwner && hasPermission("owner:delete", owner.id)) {
              const btnDelete = iconBtn(
                "btn-delete",
                "Eliminar",
                `Eliminar ${owner.name} ${owner.surname}`,
                ICON_DELETE,
              );
              btnDelete.addEventListener("click", () => openOwnerDelete(owner.id));
              wrap.append(btnDelete);
            }
            if (
              hasPermission("cascade-delete", owner.id) &&
              hasPermission("owner:delete", owner.id)
            ) {
              const advanced = iconBtn(
                "btn-delete",
                "Eliminar (avanzado)",
                `Eliminar con asistente`,
                ICON_CASCADE_DELETE,
              );

              advanced.addEventListener("click", () => openCascadeWizard("owners", owner.id));
              wrap.append(advanced);
            }
            return wrap;
          },
        },
      ],
    });
  } else {
    ownerTable.refresh();
  }
  document.querySelector('[data-export-table="owners"]')?.remove?.();
  const exportWrap = createExportDropdown({
    tableId: "owners",
    getView: () => ownerTable?.getExportState(),
    getFilters: () => ({ query: ownerSearch?.value || "" }),
  });
  ownerTable.setExportControl?.(exportWrap);
}

export function switchOwnerDialogTab(tab) {
  ownerTabsRoot.forEach((btn) => {
    const active = btn.dataset.ownerTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  ownerPanesRoot.forEach((pane) => {
    pane.hidden = pane.dataset.ownerPane !== tab;
  });
  if (tab === "docs") {
    renderOwnerDialogDocs();
  }
  if (tab === "property") {
    renderOwnerPropertiesTab();
  }
}

/** Pestaña que contiene un campo determinado (para saltar al validar). */
function ownerTabForField(name) {
  const field = ownerForm.elements[name];
  const pane = field ? field.closest("[data-owner-pane]") : null;
  return pane ? pane.dataset.ownerPane : "general";
}

/** Control visible y enfocable de un campo (los combos usan un buscador). */
function ownerFieldFocusTarget(field) {
  const element = typeof field === "string" ? ownerForm.elements[field] : field;
  if (!element) return null;
  const combo = element.closest?.(".combo-box");
  const search = combo?.querySelector(".combo-box-input");
  if (search && !search.disabled && !search.hidden) return search;
  if (!element.disabled && !element.hidden) return element;
  const label = element.closest?.("label");
  return (
    label?.querySelector("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)") ||
    null
  );
}

// --- Pestaña Inmueble: badges como en comunidad (mismo UX) ---
function renderOwnerPropertiesTab() {
  if (!ownerPropertiesList) return;
  const propertyLocked = ownerPropertyEditingLocked({
    readOnly: ownerDialogReadOnly,
    activeRole: state.activeRole,
  });
  if (ownerPropertyCount) ownerPropertyCount.textContent = String(editingOwnerProperties.length);
  ownerPropertiesList.replaceChildren();
  if (ownerPropertyLinkPanel) ownerPropertyLinkPanel.hidden = true;

  if (editingOwnerProperties.length === 0) {
    const empty = document.createElement("p");
    empty.className = "form-intro";
    empty.textContent = propertyLocked
      ? "Este propietario aún no tiene inmuebles asociados."
      : "Este propietario aún no tiene inmuebles asociados. Asocia uno existente o crea uno nuevo.";
    ownerPropertiesList.append(empty);
    return;
  }

  editingOwnerProperties.forEach((propertyId) => {
    const property = state.properties.find((item) => item.id === propertyId);
    if (!property) return;
    const communityName =
      property.communityName ||
      state.communities.find((community) => community.id === property.communityId)?.name ||
      "Sin comunidad";
    const capacity = ownerPropertyCapacity(property);
    const currentPct = editingOwnerPropertyPercentages[propertyId] ?? capacity;

    const card = document.createElement("div");
    card.className = "community-property-card";

    const info = document.createElement("div");
    info.className = "community-property-info";
    const title = document.createElement("span");
    title.className = "community-property-title";
    title.textContent = `${property.plot || "Inmueble"} (${PROPERTY_TYPE_LABELS[property.propertyType] || "Unidad"})`;
    const sub = document.createElement("span");
    sub.className = "community-property-sub";
    sub.textContent = `${communityName} · ${property.address || "Sin dirección"}`;
    info.append(title, sub);

    const pctWrap = document.createElement("label");
    pctWrap.className = "owner-property-pct";
    const pctInput = document.createElement("input");
    pctInput.type = "number";
    pctInput.min = "0";
    pctInput.max = "100";
    pctInput.step = "0.0001";
    pctInput.inputMode = "decimal";
    pctInput.value = String(currentPct);
    pctInput.title = "Porcentaje de titularidad de este propietario sobre el inmueble";
    pctInput.setAttribute("aria-label", `Porcentaje de titularidad en ${property.plot}`);
    // En solo lectura el control debe verse inerte, no como un campo editable
    // que aparenta aceptar cambios y luego no los guarda.
    pctInput.disabled = propertyLocked;
    pctInput.addEventListener("change", () => {
      if (propertyLocked) return;
      let value = Number(pctInput.value.replace(",", "."));
      const previous = editingOwnerPropertyPercentages[propertyId] ?? capacity;
      if (!Number.isFinite(value) || value <= 0) {
        pctInput.value = String(previous);
        toast(
          "Un propietario vinculado debe tener un porcentaje de titularidad mayor a 0. Si no es titular, desvinculalo.",
        );
        return;
      }
      if (value > capacity) {
        value = capacity;
        toast(
          `El inmueble "${property.plot}" tiene ${capacity}% de titularidad disponible para este propietario.`,
        );
      }
      pctInput.value = String(value);
      editingOwnerPropertyPercentages[propertyId] = value;
    });
    pctWrap.append(pctInput, document.createTextNode("%"));
    info.append(pctWrap);

    // ¿Este propietario reside en este inmueble? Es la misma marca que la
    // ocupación del editor de inmueble, vista desde el propietario.
    const isResident = editingOwnerResidentPropertyIds.has(propertyId);
    const locked =
      propertyLocked ||
      !hasPermission("property:manage", propertyId) ||
      property.occupancy === "tenant";
    const residentLabel = document.createElement("label");
    residentLabel.className = "property-resident-toggle owner-property-resident";
    const residentInput = document.createElement("input");
    residentInput.type = "checkbox";
    residentInput.name = "residentPropertyIds";
    residentInput.value = propertyId;
    residentInput.checked = isResident;
    residentInput.disabled = locked;
    residentInput.setAttribute(
      "aria-label",
      `${property.plot || "Inmueble"}: ¿reside este propietario aquí?`,
    );
    if (locked) {
      const motivo =
        property.occupancy === "tenant"
          ? "Tiene un inquilino vinculado. Revisa primero la ocupación y los contratos desde Inmuebles."
          : "Necesitas permiso para gestionar este inmueble y editar la residencia.";
      residentLabel.title = motivo;
      residentInput.title = motivo;
    }
    residentInput.addEventListener("change", () => {
      if (locked) return;
      if (residentInput.checked) editingOwnerResidentPropertyIds.add(propertyId);
      else editingOwnerResidentPropertyIds.delete(propertyId);
      renderOwnerPropertiesTab();
    });
    residentLabel.append(
      residentInput,
      document.createTextNode("Este propietario vive en este inmueble"),
    );
    if (property.occupancy === "tenant") {
      const hint = document.createElement("small");
      hint.className = "field-hint";
      hint.textContent =
        "Tiene un inquilino vinculado. Revisa su ocupación desde Inmuebles para cambiarla.";
      info.append(hint);
    }

    const actions = document.createElement("div");
    actions.className = "community-property-actions";

    const viewBtn = iconBtn("btn-info", "Ver inmueble", `Ver inmueble ${property.plot}`, ICON_VIEW);
    viewBtn.addEventListener("click", () => openPropertyDetail(property.id));

    actions.append(residentLabel, viewBtn);
    if (!propertyLocked) {
      const unlinkBtn = iconBtn(
        "btn-delete",
        "Desvincular de este propietario",
        `Desvincular ${property.plot}`,
        ICON_UNLINK_SM,
      );
      unlinkBtn.addEventListener("click", () => {
        editingOwnerProperties = editingOwnerProperties.filter((id) => id !== propertyId);
        delete editingOwnerPropertyPercentages[propertyId];
        renderOwnerPropertiesTab();
      });
      actions.append(unlinkBtn);
    }
    card.append(info, actions);
    ownerPropertiesList.append(card);
  });

  // Nota explicativa de la marca de residencia: es la misma ocupación del
  // editor de inmueble, vista desde el propietario.
  for (const hint of ownerPropertiesList.querySelectorAll(".owner-property-residence-hint"))
    hint.remove();
  if (editingOwnerProperties.length > 0) {
    const hint = document.createElement("p");
    hint.className = "form-intro owner-property-residence-hint";
    hint.textContent =
      "Marca los inmuebles en los que vive este propietario. Al guardar se actualiza también su residencia en la ficha del inmueble, sin cambiar la titularidad ni crear un alquiler. Si estaba vacío, pasará a «Vive el propietario». Desmarcar solo quita a este residente; no declara el inmueble vacío ni quita a otros residentes.";
    ownerPropertiesList.prepend(hint);
  }
}

/**
 * Titularidad disponible de un inmueble para el propietario en edición:
 * 100% menos lo que ya tienen los DEMÁS propietarios vinculados.
 */
function ownerPropertyCapacity(property) {
  const usedByOthers = propertyOwnerIds(property)
    .filter((ownerId) => ownerId !== state.ui.editingOwnerId)
    .reduce((sum, ownerId) => sum + ownerPropertyShare(property, ownerId), 0);
  return Math.max(0, Math.round((100 - usedByOthers) * 10000) / 10000);
}

/**
 * Porcentaje del propietario en el inmueble. Si la ficha no lo guarda
 * (datos heredados) se reparte por partes iguales, nunca 100% para cada uno.
 */
function ownerPropertyShare(property, ownerId) {
  const saved = Number(property.ownerPercentages?.[ownerId]);
  if (saved > 0) return saved;
  const ids = propertyOwnerIds(property);
  return ids.length ? Math.round(10000 / ids.length) / 100 : 100;
}

function openOwnerPropertyLinkPanel() {
  if (!ownerPropertyLinkPanel || !ownerPropertyLinkSelect) return;
  if (ownerPropertyEditingLocked({ readOnly: ownerDialogReadOnly, activeRole: state.activeRole }))
    return;
  ownerPropertyLinkPanel.hidden = !ownerPropertyLinkPanel.hidden;
  if (!ownerPropertyLinkPanel.hidden) {
    ownerPropertyLinkSelect.replaceChildren();
    const available = state.properties
      .filter((property) => !editingOwnerProperties.includes(property.id))
      .filter((property) => ownerPropertyCapacity(property) > 0);
    const blocked = state.properties
      .filter((property) => !editingOwnerProperties.includes(property.id))
      .filter((property) => ownerPropertyCapacity(property) <= 0).length;
    if (available.length === 0) {
      ownerPropertyLinkSelect.add(
        new Option(
          blocked > 0
            ? "Los inmuebles disponibles ya alcanzaron el 100% de titularidad"
            : "No hay más inmuebles disponibles",
          "",
        ),
      );
    } else {
      ownerPropertyLinkSelect.add(new Option("Selecciona un inmueble…", ""));
      [...available]
        .sort((a, b) => (a.plot || "").localeCompare(b.plot || "", "es"))
        .forEach((property) => {
          const communityName =
            property.communityName ||
            state.communities.find((community) => community.id === property.communityId)?.name ||
            "Sin comunidad";
          ownerPropertyLinkSelect.add(
            new Option(`${property.plot} · ${communityName}`, property.id),
          );
        });
    }
  }
}

/** Llamado desde inmuebles.js cuando se guarda un inmueble creado desde esta pestaña. */
export function addPropertyToOwnerEditor(ownerId, propertyId) {
  if (state.ui.editingOwnerId !== ownerId) return;
  if (ownerPropertyEditingLocked({ readOnly: ownerDialogReadOnly, activeRole: state.activeRole }))
    return;
  if (!editingOwnerProperties.includes(propertyId)) {
    editingOwnerProperties.push(propertyId);
  }
  // Un inmueble recién creado desde este formulario todavía no tenía versión.
  if (!editingOwnerPropertyVersions.has(propertyId))
    editingOwnerPropertyVersions.set(
      propertyId,
      state.properties.find((p) => p.id === propertyId)?.version,
    );
  renderOwnerPropertiesTab();
}

export function clearOwnerFieldErrors() {
  ownerForm.querySelectorAll("label.field-error").forEach((label) => {
    label.classList.remove("field-error");
  });
  ownerForm.querySelectorAll("[aria-invalid='true']").forEach((field) => {
    field.removeAttribute("aria-invalid");
  });
  ownerTabsRoot.forEach((tab) => {
    tab.classList.remove("has-error");
    tab.removeAttribute("aria-invalid");
  });
  ownerError.textContent = "";
}

export function markOwnerFieldError(name) {
  const el = ownerForm.elements[name];
  const label = el ? el.closest("label") : null;
  if (label) {
    label.classList.add("field-error");
    el.setAttribute("aria-invalid", "true");
  }
}

export function setVerifyStatus(kind, state, message) {
  const statusEl = kind === "phone" ? phoneVerifyStatus : emailVerifyStatus;
  statusEl.classList.remove("is-verified", "is-error");
  if (state === "verified") statusEl.classList.add("is-verified");
  if (state === "error") statusEl.classList.add("is-error");
  statusEl.textContent = message;
}

export function resetContactVerification(o) {
  const phone = o ? digitsOnly(o.phone, 9) : "";
  const email = o ? (o.email || "").trim().toLowerCase() : "";
  contactVerify.phone = {
    value: phone,
    verified: !!(o && o.phoneVerified && o.phoneVerifiedAt),
    pending: false,
    challengeId: "",
    verifiedAt: o?.phoneVerifiedAt || "",
  };
  contactVerify.email = {
    value: email,
    verified: !!(o && o.emailVerified && o.emailVerifiedAt),
    pending: false,
    challengeId: "",
    verifiedAt: o?.emailVerifiedAt || "",
  };
  setVerifyStatus(
    "phone",
    contactVerify.phone.verified ? "verified" : "pending",
    contactVerify.phone.verified ? "Teléfono verificado" : "Pendiente de verificación",
  );
  setVerifyStatus(
    "email",
    contactVerify.email.verified ? "verified" : "pending",
    contactVerify.email.verified ? "Correo verificado" : "Pendiente de verificación",
  );
}

export function propertiesForCommunity(communityId) {
  return state.properties.filter((p) => !communityId || p.communityId === communityId);
}

export function openOwnerEditor(id = null, defaultTab = "general", { readOnly = false } = {}) {
  const isOwner = state.activeRole === "owner";
  if (isOwner) {
    id = getCurrentOwnerProfileId();
  }
  const permission = readOnly
    ? "owner:read"
    : isOwner
      ? "owner:edit"
      : id
        ? "owner:manage"
        : "owner:create";
  if (!requirePermission(permission, id || "")) return;
  ownerDialogReadOnly = readOnly;
  state.ui.editingOwnerId = id;
  ownerDocumentsLibrary?.setEntity(id || "");
  editingOwnerPropertyVersions = new Map(
    state.properties.map((property) => [property.id, property.version]),
  );
  ownerForm.dataset.editVersion = state.owners.find((item) => item.id === id)?.version || "";
  ownerForm.reset();
  clearOwnerFieldErrors();
  populateCurrencySelect("EUR");

  const o = state.owners.find((item) => item.id === id);
  editingOwnerOriginalPropertyIds = o ? ownerProperties(o).map((property) => property.id) : [];
  if (readOnly) {
    document.querySelector("#owner-dialog-title").textContent = "Ficha del propietario";
    ownerForm.elements.isMember.disabled = true;
  } else if (isOwner) {
    document.querySelector("#owner-dialog-title").textContent = "Editar mi perfil de propietario";
    ownerForm.elements.isMember.disabled = true;
  } else {
    document.querySelector("#owner-dialog-title").textContent = o
      ? "Editar propietario"
      : "Nuevo propietario";
    ownerForm.elements.isMember.disabled = false;
  }

  if (o) {
    Object.entries(o).forEach(([key, value]) => {
      if (
        ownerForm.elements[key] &&
        key !== "city" &&
        key !== "postalCode" &&
        key !== "province" &&
        key !== "phone" &&
        key !== "otherPhone" &&
        key !== "iban"
      ) {
        if (key === "isMember") {
          ownerForm.elements[key].value = String(value);
        } else if (key === "notificationPreference") {
          setOwnerNotificationChannels(value);
        } else {
          ownerForm.elements[key].value = value || "";
        }
      }
    });
    ownerForm.elements.phone.value = formatPhone(o.phone);
    ownerForm.elements.otherPhone.value = formatPhone(o.otherPhone);
    ownerForm.elements.iban.value = o.iban ? formatIban(o.iban) : "";
    ownerForm.elements.documentType.value = o.documentType || detectDocumentType(o.dni);
    populateCurrencySelect(o.currency || "EUR");
    ownerTerritory?.set(o.city, o.province, o.postalCode);
    editingDocs.current = o.documents ? JSON.parse(JSON.stringify(o.documents)) : {};
    editingOwnerProperties = ownerProperties(o).map((property) => property.id);
    editingOwnerOriginalResidentPropertyIds = new Set(
      editingOwnerProperties.filter((propertyId) => {
        const property = state.properties.find((p) => p.id === propertyId);
        return property && (property.residentOwnerIds || []).includes(state.ui.editingOwnerId);
      }),
    );
    editingOwnerResidentPropertyIds = new Set(editingOwnerOriginalResidentPropertyIds);
    editingOwnerPropertyPercentages = {};
    editingOwnerOriginalPropertyPercentages = {};
    ownerProperties(o).forEach((property) => {
      const percentage = ownerPropertyShare(property, o.id);
      editingOwnerPropertyPercentages[property.id] = percentage;
      editingOwnerOriginalPropertyPercentages[property.id] = percentage;
    });
    updateOwnerCommunitySelect(o.communityId || "");
    editingOwnerMemberships = Array.isArray(o.memberships)
      ? o.memberships.map((membership) => ({ ...membership }))
      : [];
    if (!editingOwnerMemberships.length && o.isMember && o.communityId)
      editingOwnerMemberships = [
        {
          communityId: o.communityId,
          role: "member",
          status: "active",
          joinedAt: "",
          leftAt: "",
        },
      ];
  } else {
    editingOwnerMemberships = [];
    editingDocs.current = {};
    editingOwnerProperties = [];
    editingOwnerOriginalResidentPropertyIds = new Set();
    editingOwnerResidentPropertyIds = new Set();
    editingOwnerPropertyPercentages = {};
    editingOwnerOriginalPropertyPercentages = {};
    updateOwnerCommunitySelect("");
    ownerTerritory?.reset();
  }
  ownerNotes?.setValue(ownerForm.elements.notes.value || "");

  if (tabDocsBadge)
    tabDocsBadge.textContent = `${["dni", "bankReceipt", "propertyDeed"].filter((key) => editingDocs.current[key]).length}/3`;
  updateOwnerUserSelect(o ? o.userId || "" : "");
  updateCommunityTabGating();
  renderOwnerMemberships();
  resetContactVerification(o);
  updateOwnerLphFieldAccess();
  updateCanalOptions();

  // Si el último inmueble guardado en el editor de inmueble quedó pendiente de vincular
  if (state.ui.ownerEditorPropertyContext && state.ui.ownerEditorPropertyContext !== id) {
    state.ui.ownerEditorPropertyContext = null;
  }

  applyOwnerDialogReadOnly(readOnly);
  switchOwnerDialogTab(defaultTab);
  // El consentimiento por canal solo se muestra al consultar la ficha, nunca
  // al editarla: la administración no puede modificarlo desde aquí.
  if (readOnly && o) void renderConsentSummary(ownerConsentSummary, { ownerId: o.id });
  else resetConsentSummary(ownerConsentSummary);
  // La foto del formulario se toma una vez cargados todos los datos: así abrir
  // el editor sin tocar nada no se interpreta como cambios pendientes.
  armarGuardia(ownerForm, ownerDialog);
  if (!ownerDialog.open) ownerDialog.showModal();
  mountFeeShortcut(document.querySelector("#owner-editor-fees"), "owner", id);
  if (defaultTab === "general" && !readOnly) {
    ownerForm.elements.name.focus();
  }
}

/** Selector de cuenta de sistema vinculada al propietario. */
function updateOwnerUserSelect(selectedUserId = "") {
  const select = document.querySelector("#owner-user-select");
  if (!select) return;
  const current = selectedUserId || ownerForm.elements.userId?.value || "";
  select.replaceChildren(new Option("Sin cuenta de usuario", ""));
  state.users
    .filter((user) => user.activo)
    .forEach((user) => {
      const isFree = !state.owners.some(
        (o) => o.userId === user.id && o.id !== state.ui.editingOwnerId,
      );
      const label = `${user.nombre || user.usuario} (${user.usuario})${isFree ? "" : " · ya vinculado"}`;
      const option = new Option(label, user.id);
      if (!isFree && user.id !== current) option.disabled = true;
      select.add(option);
    });
  if (current && ![...select.options].some((option) => option.value === current))
    select.add(new Option("Cuenta vinculada", current));
  if (current) select.value = current;
  select.disabled = !hasPermission("admin:users");
}

export function closeOwnerEditor() {
  applyOwnerDialogReadOnly(false);
  ownerDialog.close();
  resetConsentSummary(ownerConsentSummary);
  if (ownerDialogReadOnly) {
    state.ui.viewingOwnerId = null;
  }
  ownerDialogReadOnly = false;
  state.ui.editingOwnerId = null;
  state.ui.ownerEditorPropertyContext = null;
}

/**
 * Aplica o quita el modo lectura al diálogo de propietario.
 * Reutiliza el mismo formulario y las mismas pestañas que la edición.
 */
function applyOwnerDialogReadOnly(readOnly) {
  const propertyLocked = ownerPropertyEditingLocked({
    readOnly,
    activeRole: state.activeRole,
  });
  ownerDialog.classList.toggle("is-readonly", readOnly);
  ownerDialog.classList.toggle("is-property-locked", propertyLocked);
  ownerNotes?.setReadOnly?.(readOnly);
  ownerForm.querySelectorAll("input, select, textarea").forEach((control) => {
    // La biblioteca documental conserva su propia edición y permisos.
    if (control.closest(".fee-panel") || control.closest(".doc-library")) return;
    if (readOnly) {
      if (control.dataset.readonlyWasDisabled === undefined) {
        control.dataset.readonlyWasDisabled = control.disabled ? "1" : "0";
      }
      if (control.dataset.readonlyWasReadOnly === undefined) {
        control.dataset.readonlyWasReadOnly = control.readOnly ? "1" : "0";
      }
      const isChoice =
        control.tagName === "SELECT" ||
        ["file", "checkbox", "radio"].includes(control.type) ||
        control.classList.contains("combo-box-input");
      if (isChoice) {
        control.disabled = true;
      } else {
        control.readOnly = true;
      }
      return;
    }
    if (control.dataset.readonlyWasDisabled !== undefined) {
      control.disabled = control.dataset.readonlyWasDisabled === "1";
      delete control.dataset.readonlyWasDisabled;
    }
    if (control.dataset.readonlyWasReadOnly !== undefined) {
      control.readOnly = control.dataset.readonlyWasReadOnly === "1";
      delete control.dataset.readonlyWasReadOnly;
    }
  });

  const saveBtn = document.querySelector("#btn-save-owner");
  const editBtn = document.querySelector("#owner-readonly-edit-btn");
  const note = document.querySelector("#owner-readonly-note");
  const cancelBtn = document.querySelector("#cancel-owner-dialog");
  if (saveBtn) saveBtn.hidden = readOnly;
  if (editBtn) editBtn.hidden = !readOnly;
  if (note) note.hidden = !readOnly;
  if (cancelBtn) {
    cancelBtn.title = readOnly ? "Cerrar" : "Cancelar";
    cancelBtn.setAttribute("aria-label", readOnly ? "Cerrar" : "Cancelar");
  }
  if (propertyLocked && ownerPropertyLinkPanel) ownerPropertyLinkPanel.hidden = true;
  const addPropertyBtn = document.querySelector("#btn-owner-add-property");
  const linkPropertyBtn = document.querySelector("#btn-owner-link-property");
  if (addPropertyBtn) addPropertyBtn.hidden = propertyLocked;
  if (linkPropertyBtn) linkPropertyBtn.hidden = propertyLocked;
  const propertyLockNote = document.querySelector("#owner-property-lock-note");
  if (propertyLockNote) propertyLockNote.hidden = !(state.activeRole === "owner" && !readOnly);
  if (ownerForm.elements.userId)
    ownerForm.elements.userId.disabled = readOnly || !hasPermission("admin:users");
  renderOwnerMemberships();
}

/** Selector único de comunidad del tab Comunidad. */
function updateOwnerCommunitySelect(selectedId = "") {
  const select = ownerForm.elements.communityId;
  if (!select) return;
  const current = selectedId || select.value;
  select.replaceChildren(new Option("Selecciona una comunidad…", ""));
  state.communities.forEach((community) => select.add(new Option(community.name, community.id)));
  if (current) select.value = current;
}

/** Editor de membresías: comunidad, rol, estado y fechas por fila. */
function renderOwnerMemberships() {
  const host = document.querySelector("#owner-membership-rows");
  if (!host) return;
  host.replaceChildren();
  const locked = ownerDialogReadOnly || state.activeRole === "owner";
  editingOwnerMemberships.forEach((membership, index) => {
    const card = document.createElement("div");
    card.className = "owner-membership-row";
    card.dataset.membershipIndex = String(index);
    const grid = document.createElement("div");
    grid.className = "form-grid";
    card.append(grid);
    const add = (label, control) => {
      const wrap = document.createElement("label");
      wrap.append(document.createTextNode(label), control);
      grid.append(wrap);
      return control;
    };
    const community = document.createElement("select");
    community.required = true;
    community.append(new Option("Selecciona una comunidad…", ""));
    state.communities.forEach((item) => community.add(new Option(item.name, item.id)));
    community.value = membership.communityId || "";
    community.disabled = locked;
    community.addEventListener("change", () => {
      membership.communityId = community.value;
    });
    add("Comunidad *", community);

    const role = document.createElement("select");
    Object.entries(membershipRoles).forEach(([value, label]) => role.add(new Option(label, value)));
    role.value = membership.role || "member";
    role.disabled = locked;
    role.addEventListener("change", () => {
      membership.role = role.value;
    });
    add("Rol", role);

    const status = document.createElement("select");
    Object.entries(membershipStatuses).forEach(([value, label]) =>
      status.add(new Option(label, value)),
    );
    status.value = membership.status || "active";
    status.disabled = locked;
    status.addEventListener("change", () => {
      membership.status = status.value;
    });
    add("Estado", status);

    const joined = document.createElement("input");
    joined.type = "date";
    joined.value = membership.joinedAt || "";
    joined.disabled = locked;
    joined.addEventListener("change", () => {
      membership.joinedAt = joined.value;
    });
    add("Alta", joined);

    const left = document.createElement("input");
    left.type = "date";
    left.value = membership.leftAt || "";
    left.disabled = locked;
    left.addEventListener("change", () => {
      membership.leftAt = left.value;
    });
    add("Baja (opcional)", left);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-action-btn btn-delete owner-membership-remove";
    remove.title = "Quitar membresía";
    remove.setAttribute("aria-label", "Quitar membresía");
    remove.innerHTML = MEMBERSHIP_REMOVE_ICON;
    remove.disabled = locked;
    remove.addEventListener("click", () => {
      editingOwnerMemberships.splice(index, 1);
      renderOwnerMemberships();
    });
    card.append(remove);
    host.append(card);
  });
  const addButton = document.querySelector("#btn-owner-add-membership");
  if (addButton) addButton.hidden = locked;
}

/** Lista completa que viaja a la API; incluye la comunidad principal. */
function ownerMembershipPayload() {
  const seen = new Set();
  const rows = [];
  const push = (membership) => {
    const communityId = String(membership.communityId || "").trim();
    if (!communityId || seen.has(communityId)) return;
    seen.add(communityId);
    rows.push({
      communityId,
      role: membership.role || "member",
      status: membership.status || "active",
      joinedAt: membership.joinedAt || "",
      leftAt: membership.leftAt || "",
    });
  };
  editingOwnerMemberships.forEach(push);
  const isMember = ownerForm.elements.isMember?.value === "true";
  const primary = isMember ? ownerForm.elements.communityId?.value || "" : "";
  if (primary)
    push({ communityId: primary, role: "member", status: "active", joinedAt: "", leftAt: "" });
  return rows;
}

/** Condición de asociado: solo el vínculo con la comunidad depende de ser asociado. */
function updateCommunityTabGating() {
  const isMember = ownerForm.elements.isMember?.value === "true";
  const community = ownerForm.elements.communityId;
  if (!community) return;
  community.disabled = !isMember;
  community.closest("label")?.classList.toggle("field-locked", !isMember);
  // Un propietario no asociado no pertenece a la comunidad: se deselecciona.
  if (!isMember) community.value = "";
}

/** Los datos LPH los gestiona la administración; el propietario solo consulta los suyos. */
function updateOwnerLphFieldAccess() {
  const locked = ownerDialogReadOnly || state.activeRole === "owner";
  ["votingRights", "legalRepresentative"].forEach((name) => {
    const field = ownerForm.elements[name];
    if (!field) return;
    field.disabled = locked;
    field.closest("label")?.classList.toggle("field-locked", locked);
  });
  for (const input of ownerNotificationInputs()) {
    input.disabled = locked;
    input.closest("label")?.classList.toggle("field-locked", locked);
  }
}

function ownerNotificationInputs() {
  return [...ownerForm.querySelectorAll('input[name="notificationPreference"]')];
}

function setOwnerNotificationChannels(value) {
  const selected = new Set(parseNotificationChannels(value));
  for (const input of ownerNotificationInputs()) input.checked = selected.has(input.value);
}

/** Devuelve undefined si el bloque está bloqueado para no imponer un valor. */
function ownerNotificationPreferenceValue() {
  const enabled = ownerNotificationInputs().filter((input) => !input.disabled);
  if (!enabled.length) return undefined;
  return serializeNotificationChannels(
    enabled.filter((input) => input.checked).map((input) => input.value),
  );
}

/** Opciones del canal habilitadas solo con el contacto correspondiente verificado. */
function updateCanalOptions() {
  const inputs = ownerNotificationInputs();
  if (!inputs.length) return;
  const locked = ownerDialogReadOnly || state.activeRole === "owner";
  const verifiedByChannel = {
    email: contactVerify.email.verified,
    phone: contactVerify.phone.verified,
    postal: true,
  };
  const labels = {
    email: "Correo electrónico",
    postal: "Domicilio postal",
    phone: "Teléfono / Mensajería",
  };
  for (const input of inputs) {
    const verified = verifiedByChannel[input.value] !== false;
    const unavailable = locked || !verified;
    input.disabled = unavailable;
    input.closest("label")?.classList.toggle("field-locked", unavailable);
    const text = input.closest("label")?.querySelector(".checkbox-line-text");
    if (text)
      text.textContent =
        !verified && !locked
          ? `${labels[input.value] || input.value} (pendiente de verificación)`
          : labels[input.value] || input.value;
    if (!verified && !locked) input.checked = false;
  }
  if (!locked && !inputs.some((input) => input.checked && !input.disabled)) {
    const postal = inputs.find((input) => input.value === "postal");
    if (postal) postal.checked = true;
  }
}

export function openOwnerDetail(id) {
  if (!requirePermission("owner:read", id)) return;
  const o = state.owners.find((item) => item.id === id);
  if (!o) return;
  state.ui.viewingOwnerId = id;
  // «Ver» abre el mismo diálogo de edición, pero en modo lectura.
  openOwnerEditor(id, "general", { readOnly: true });
}

export function renderOwnerPropertySelectors(owner) {
  const linkedProperties = ownerProperties(owner);
  const communityIds = [...new Set(linkedProperties.map((property) => property.communityId))];
  const currentCommunity = ownerDetailPropertyCommunity.value;
  ownerDetailPropertyCommunity.replaceChildren(new Option("Todas las comunidades", ""));
  state.communities
    .filter((community) => communityIds.includes(community.id))
    .forEach((community) =>
      ownerDetailPropertyCommunity.add(new Option(community.name, community.id)),
    );
  if (communityIds.includes(currentCommunity))
    ownerDetailPropertyCommunity.value = currentCommunity;

  const selectedCommunity = ownerDetailPropertyCommunity.value;
  const availableProperties = linkedProperties.filter(
    (property) => !selectedCommunity || property.communityId === selectedCommunity,
  );
  ownerDetailPropertySelect.replaceChildren();
  if (availableProperties.length === 0) {
    ownerDetailPropertySelect.add(new Option("No hay inmuebles asociados", ""));
    ownerDetailPropertySelect.disabled = true;
    ownerDetailViewPropertyBtn.disabled = true;
  } else {
    availableProperties.forEach((property) => {
      const communityName =
        property.communityName ||
        state.communities.find((community) => community.id === property.communityId)?.name ||
        "Sin comunidad";
      ownerDetailPropertySelect.add(new Option(`${property.plot} · ${communityName}`, property.id));
    });
    ownerDetailPropertySelect.disabled = false;
    ownerDetailViewPropertyBtn.disabled = false;
  }
  ownerDetailPropertyCount.textContent = `${linkedProperties.length} ${linkedProperties.length === 1 ? "inmueble" : "inmuebles"}`;
}

export function renderOwnerTenants(owner) {
  const tenants = ownerTenants(owner);
  const linkedProperties = ownerProperties(owner);
  const canManageTenants = hasPermission("tenant:manage", owner.id);
  const canDeleteTenants = hasPermission("tenant:delete", owner.id);
  ownerDetailTenantList.replaceChildren();
  ownerDetailTenantEmpty.hidden = tenants.length > 0;
  ownerDetailTenantEmpty.textContent = linkedProperties.length
    ? "Este propietario todavía no tiene inquilinos registrados."
    : "Asocia primero una unidad a este propietario para poder crear un inquilino.";

  tenants.forEach((tenant) => {
    const property = linkedProperties.find((item) => item.id === tenant.propertyId);
    const card = document.createElement("article");
    card.className = "tenant-card";

    const content = document.createElement("div");
    const name = document.createElement("h4");
    name.textContent = `${tenant.name} ${tenant.surname}`;
    const details = document.createElement("p");
    details.textContent = `${property ? property.plot : "Unidad no disponible"} · Contrato ${getTenantContractStatus(tenant).toLocaleLowerCase("es")}`;
    content.append(name, details);

    const actions = document.createElement("div");
    actions.className = "tenant-card-actions";
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "icon-action-btn btn-info";
    viewButton.dataset.tenantAction = "view";
    viewButton.dataset.tenantId = tenant.id;
    viewButton.title = "Ver información";
    viewButton.setAttribute("aria-label", `Ver información de ${tenant.name} ${tenant.surname}`);
    viewButton.innerHTML = sanitizeHtml(`
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10"></circle>
        <line x1="12" y1="16" x2="12" y2="12"></line>
        <line x1="12" y1="8" x2="12.01" y2="8"></line>
      </svg>
    `);
    actions.append(viewButton);

    if (canManageTenants) {
      const editButton = document.createElement("button");
      editButton.type = "button";
      editButton.className = "icon-action-btn btn-edit";
      editButton.dataset.tenantAction = "edit";
      editButton.dataset.tenantId = tenant.id;
      editButton.title = "Editar";
      editButton.setAttribute("aria-label", `Editar inquilino ${tenant.name} ${tenant.surname}`);
      editButton.innerHTML = sanitizeHtml(`
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path>
          <path d="m15 5 4 4"></path>
        </svg>
      `);
      actions.append(editButton);
    }
    if (canDeleteTenants) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "icon-action-btn btn-delete";
      deleteButton.dataset.tenantAction = "delete";
      deleteButton.dataset.tenantId = tenant.id;
      deleteButton.title = "Eliminar";
      deleteButton.setAttribute(
        "aria-label",
        `Eliminar inquilino ${tenant.name} ${tenant.surname}`,
      );
      deleteButton.innerHTML = sanitizeHtml(`
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 6h18"></path>
          <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path>
          <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path>
        </svg>
      `);
      actions.append(deleteButton);
    }

    card.append(content, actions);
    ownerDetailTenantList.append(card);
  });
}

export function renderDetailDocsGrid(o) {
  ownerDetailDocsGrid.replaceChildren();
  const docs = o.documents || {};
  const docKeys = [
    { key: "dni", title: "Copia de DNI (ambas caras)" },
    { key: "bankReceipt", title: "Recibo bancario o certificado de titularidad" },
    { key: "propertyDeed", title: "Copia de la escritura del inmueble" },
  ];
  let uploadedCount = 0;

  docKeys.forEach(({ key, title }) => {
    const doc = docs[key];
    const isApproved = doc?.adminApproval?.status === "approved";
    const isRejected = doc?.adminApproval?.status === "rejected";
    const statusClass = doc ? (isApproved ? "approved" : isRejected ? "rejected" : "pending") : "";
    const card = document.createElement("div");
    card.className = `detail-doc-card ${statusClass}`.trim();

    if (doc) {
      uploadedCount++;
      let approvalBadge =
        '<span class="status-badge doc-pending-admin">Pendiente de revisión</span>';
      let reviewNote = "Pendiente de evaluación administrativa";
      if (isApproved) {
        approvalBadge = '<span class="status-badge doc-approved">Aprobado por Admin</span>';
        reviewNote = "Aprobada por el administrador";
      }
      if (isRejected) {
        approvalBadge = '<span class="status-badge doc-rejected">Rechazado</span>';
        const reason = doc.adminApproval?.notes ? `: ${escapeHtml(doc.adminApproval.notes)}` : "";
        reviewNote = `Rechazada${reason}`;
      }

      card.innerHTML = sanitizeHtml(`
        <div class="detail-doc-card-top">
          <div>
            <h4 class="detail-doc-name">${title}</h4>
            <p class="detail-doc-sub">${escapeHtml(doc.fileName)} (${Math.round(doc.fileSize / 1024)} KB)</p>
          </div>
          ${approvalBadge}
        </div>
        <div class="detail-doc-metrics">
          <strong>Revisión:</strong> ${reviewNote} · Subido el ${escapeHtml(doc.uploadedAt)}
        </div>
        <div class="detail-doc-actions">
          <button class="icon-action-btn btn-sm btn-info" type="button" data-action="view-doc" data-key="${key}" title="Ver documento" aria-label="Ver documento">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
              <circle cx="12" cy="12" r="3"></circle>
            </svg>
          </button>
          <button class="icon-action-btn btn-sm btn-edit" type="button" data-action="replace-doc" data-key="${key}" title="Cambiar documento" aria-label="Cambiar documento">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="17 1 21 5 17 9"></polyline>
              <path d="M3 11V9a4 4 0 0 1 4-4h14"></path>
              <polyline points="7 23 3 19 7 15"></polyline>
              <path d="M21 13v2a4 4 0 0 1-4 4H3"></path>
            </svg>
          </button>
        </div>
      `);

      card.querySelector('[data-action="view-doc"]').addEventListener("click", () => {
        openDocViewer(o, key, doc);
      });
      card.querySelector('[data-action="replace-doc"]').addEventListener("click", () => {
        closeOwnerDetail();
        openOwnerEditor(o.id, "docs");
      });
    } else {
      card.innerHTML = sanitizeHtml(`
        <div class="detail-doc-card-top">
          <div>
            <h4 class="detail-doc-name">${title}</h4>
            <p class="detail-doc-sub">No aportado por el propietario</p>
          </div>
          <span class="status-badge doc-none">No subido</span>
        </div>
        <div class="detail-doc-metrics detail-doc-metrics--empty">
          El asociado todavía no ha subido este documento a la plataforma.
        </div>
        <div class="detail-doc-actions">
          <button class="icon-action-btn btn-sm btn-add" type="button" data-action="upload-doc" data-key="${key}" title="Subir documento" aria-label="Subir documento">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="17 8 12 3 7 8"></polyline>
              <line x1="12" y1="3" x2="12" y2="15"></line>
            </svg>
          </button>
        </div>
      `);
      card.querySelector('[data-action="upload-doc"]').addEventListener("click", () => {
        closeOwnerDetail();
        openOwnerEditor(o.id, "docs");
      });
    }

    ownerDetailDocsGrid.append(card);
  });

  if (ownerDetailDocCount) {
    ownerDetailDocCount.textContent = `${uploadedCount}/${docKeys.length}`;
  }
}

export function renderDetailApprovalPanel(o, docStatus) {
  ownerDetailApprovalPanel.replaceChildren();

  // En modo Propietario: solo información de estado para el usuario (sin controles administrativos)
  if (state.activeRole === "owner") {
    if (docStatus === "approved") {
      ownerDetailApprovalPanel.className = "admin-approval-panel approved-box";
      ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
        <div class="approval-flex-row">
          <div class="approval-info-col">
            <h4 style="color: #15803d;">✓ Expediente Documental Aprobado Oficialmente</h4>
            <p>Toda tu documentación reglamentaria ha sido verificada y formalmente <strong>convalidada por el Administrador</strong>. Tu perfil de asociado está al día.</p>
          </div>
        </div>
      `);
    } else if (docStatus === "pending_admin") {
      ownerDetailApprovalPanel.className = "admin-approval-panel pending-box";
      ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
        <div class="approval-flex-row">
          <div class="approval-info-col">
            <h4>⏳ Documentación en Revisión por el Administrador</h4>
            <p>Tus documentos se han recibido y están pendientes de revisión. El Administrador ha sido notificado y resolverá la aprobación de tu expediente en breve.</p>
          </div>
        </div>
      `);
    } else if (docStatus === "rejected") {
      const reason =
        o.documents?.dni?.adminApproval?.notes || "Documentación no conforme o incompleta.";
      ownerDetailApprovalPanel.className = "admin-approval-panel rejected-box";
      ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
        <div class="approval-flex-row">
          <div class="approval-info-col">
            <h4 style="color: #b91c1c;">⚠️ Requerimiento de Subsanación</h4>
            <p>El Administrador solicita correcciones en tu documentación: <em>“${escapeHtml(reason)}”</em>. Por favor, pulsa en 'Editar propietario' para volver a adjuntar los archivos requeridos.</p>
          </div>
        </div>
      `);
    } else {
      ownerDetailApprovalPanel.className = "admin-approval-panel";
      ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
        <div class="approval-flex-row">
          <div class="approval-info-col">
            <h4>⚠️ Documentación Obligatoria Pendiente</h4>
            <p>Por favor, sube la copia de tu DNI (ambas caras), recibo bancario y escritura para que el Administrador pueda convalidar tu expediente.</p>
          </div>
        </div>
      `);
    }
    ownerDetailEditBtn.title = "Editar mis datos";
    ownerDetailEditBtn.setAttribute("aria-label", "Editar mis datos");
    return;
  }

  // En modo Administrador: controles completos de verificación, convalidación y rechazo
  ownerDetailEditBtn.title = "Editar propietario";
  ownerDetailEditBtn.setAttribute("aria-label", "Editar propietario");

  if (docStatus === "pending_admin") {
    ownerDetailApprovalPanel.className = "admin-approval-panel pending-box";
    ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
      <div class="approval-flex-row">
        <div class="approval-info-col">
          <h4>Resolución Administrativa de Expediente:</h4>
          <p>La documentación está <strong>pendiente de revisión administrativa</strong>. Como Administrador, verifique el expediente y apruebe o solicite subsanación.</p>
        </div>
        <div class="approval-buttons-wrap">
          <button class="btn-reject-danger" type="button" id="btn-detail-reject">
            ❌ Rechazar / Requerir
          </button>
          <button class="btn-approve-success" type="button" id="btn-detail-approve">
            ✅ Aprobar Documentación Oficial
          </button>
        </div>
      </div>
    `);

    ownerDetailApprovalPanel.querySelector("#btn-detail-approve").addEventListener("click", () => {
      if (
        confirm(`¿Aprobar formalmente toda la documentación aportada por ${o.name} ${o.surname}?`)
      ) {
        approveAllOwnerDocs(o.id);
      }
    });

    ownerDetailApprovalPanel.querySelector("#btn-detail-reject").addEventListener("click", () => {
      openDocRejectDialog(o.id);
    });
  } else if (docStatus === "approved") {
    const firstDoc = o.documents?.dni;
    const reviewedDate =
      firstDoc?.adminApproval?.reviewedAt || new Date().toLocaleDateString("es-ES");
    const reviewedBy = firstDoc?.adminApproval?.reviewedBy || "Administrador";

    ownerDetailApprovalPanel.className = "admin-approval-panel approved-box";
    ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
      <div class="approval-flex-row">
        <div class="approval-info-col">
          <h4 style="color: #15803d;">✓ Documentación Aprobada Formalmente</h4>
          <p>Expediente revisado y verificado con éxito por <strong>${escapeHtml(reviewedBy)}</strong> el ${escapeHtml(reviewedDate)}. El asociado dispone de su documentación debidamente convalidada.</p>
        </div>
        <div class="approval-buttons-wrap">
          <button class="secondary-button" style="font-size: 12px;" type="button" id="btn-detail-reopen">Reabrir para revisión</button>
        </div>
      </div>
    `);

    ownerDetailApprovalPanel.querySelector("#btn-detail-reopen").addEventListener("click", () => {
      if (confirm("¿Deseas volver a marcar la documentación como pendiente de revisión?")) {
        reopenOwnerDocs(o.id);
      }
    });
  } else if (docStatus === "rejected") {
    const reason =
      o.documents?.dni?.adminApproval?.notes || "Documentación no conforme o incompleta.";
    ownerDetailApprovalPanel.className = "admin-approval-panel rejected-box";
    ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
      <div class="approval-flex-row">
        <div class="approval-info-col">
          <h4 style="color: #b91c1c;">✗ Documentación Rechazada / Pendiente de Subsanación</h4>
          <p>Motivo indicado al propietario: <em>“${escapeHtml(reason)}”</em></p>
        </div>
        <div class="approval-buttons-wrap">
          <button class="primary-button" style="font-size: 12px;" type="button" id="btn-detail-reopen">Revisar de nuevo</button>
        </div>
      </div>
    `);

    ownerDetailApprovalPanel.querySelector("#btn-detail-reopen").addEventListener("click", () => {
      reopenOwnerDocs(o.id);
    });
  } else {
    ownerDetailApprovalPanel.className = "admin-approval-panel";
    ownerDetailApprovalPanel.innerHTML = sanitizeHtml(`
      <div class="approval-flex-row">
        <div class="approval-info-col">
          <h4>Expediente en curso:</h4>
          <p>El propietario aún no ha completado la subida de los tres documentos requeridos.</p>
        </div>
        <div class="approval-buttons-wrap">
          <button class="primary-button" style="font-size: 12px;" type="button" id="btn-detail-subir-docs">Subir documentación</button>
        </div>
      </div>
    `);

    ownerDetailApprovalPanel
      .querySelector("#btn-detail-subir-docs")
      .addEventListener("click", () => {
        closeOwnerDetail();
        openOwnerEditor(o.id, "docs");
      });
  }
}

async function applyOwnerDocsResolution(ownerId, resolution) {
  const owner = state.owners.find((o) => o.id === ownerId);
  if (!owner) return;
  const newDocs = { ...owner.documents };
  ["dni", "bankReceipt", "propertyDeed"].forEach((k) => {
    if (newDocs[k]) {
      newDocs[k] = { ...newDocs[k], adminApproval: resolution };
    }
  });
  try {
    await api.updateOwner(ownerId, { ...owner, documents: newDocs });
  } catch (error) {
    toast(error.message);
    return;
  }
  await refreshState();
}

export async function approveAllOwnerDocs(ownerId) {
  if (!requirePermission("document:approve")) return;
  const dateStr = new Date().toLocaleString("es-ES", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  await applyOwnerDocsResolution(ownerId, {
    status: "approved",
    reviewedAt: dateStr,
    reviewedBy: "Administrador",
    notes: "Aprobado conforme a los requisitos de la asociación.",
  });

  // Notificar al buzón personal del propietario
  addOwnerNotification({
    ownerId,
    title: "Documentación oficial convalidada",
    type: "success",
    message:
      "El Administrador ha verificado y aprobado formalmente toda tu documentación (DNI, domiciliación bancaria y escritura). Tu expediente está al corriente.",
  });

  openOwnerDetail(ownerId);
  toast("¡Documentación aprobada formalmente por el Administrador!");
}

export async function reopenOwnerDocs(ownerId) {
  if (!requirePermission("document:approve")) return;
  await applyOwnerDocsResolution(ownerId, {
    status: "pending",
    reviewedAt: null,
    reviewedBy: null,
    notes: "",
  });
  openOwnerDetail(ownerId);
  toast("Expediente reabierto para revisión.");
}

export function openDocRejectDialog(ownerId) {
  if (!requirePermission("document:approve")) return;
  docRejectReason.value = "";
  docRejectDialog.showModal();

  docRejectForm.onsubmit = async (e) => {
    e.preventDefault();
    if (!requirePermission("document:approve")) {
      docRejectDialog.close();
      return;
    }
    const reason = docRejectReason.value.trim();
    if (!reason) return;

    const dateStr = new Date().toLocaleString("es-ES", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });

    await applyOwnerDocsResolution(ownerId, {
      status: "rejected",
      reviewedAt: dateStr,
      reviewedBy: "Administrador",
      notes: reason,
    });

    // Notificar al buzón personal del propietario
    addOwnerNotification({
      ownerId,
      title: "Requerimiento de subsanación documental",
      type: "warning",
      message: `El Administrador ha revisado tu documentación y solicita subsanación: “${reason}”. Por favor, accede a tu perfil y vuelve a adjuntar los documentos solicitados.`,
    });

    docRejectDialog.close();
    openOwnerDetail(ownerId);
    toast("Documentación rechazada. Se ha solicitado subsanación al propietario.");
  };
}

export function openDocViewer(owner, docKey, docObj = null) {
  const doc = docObj || (owner?.documents && owner.documents[docKey]);
  if (!doc) return;
  engineOpenDocViewer(owner, docKey, doc);
}

export function closeOwnerDetail() {
  if (ownerDialogReadOnly && ownerDialog.open) {
    closeOwnerEditor();
  }
  ownerDetailDialog.close();
  state.ui.viewingOwnerId = null;
}

/** Tabs de la ficha de lectura de propietario (misma estructura que la edición). */
function switchOwnerDetailTab(tab) {
  document.querySelectorAll("#owner-detail-dialog [data-od-tab]").forEach((btn) => {
    const active = btn.dataset.odTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("#owner-detail-dialog [data-od-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.odPane !== tab;
  });
}

document.querySelectorAll("#owner-detail-dialog [data-od-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchOwnerDetailTab(btn.dataset.odTab));
});

export function openOwnerDelete(id) {
  if (!requirePermission("owner:delete", id)) return;
  const o = state.owners.find((item) => item.id === id);
  if (!o) return;
  const conInquilino = ownerProperties(o).filter((property) =>
    state.tenants.some((tenant) => tenant.propertyId === property.id),
  );
  if (conInquilino.length > 0) {
    toast(
      `No se puede eliminar a “${o.name} ${o.surname}”: el inmueble “${conInquilino[0].plot}” tiene un inquilino asociado. Desvincula primero al inquilino.`,
    );
    return;
  }
  state.ui.deletingOwnerId = id;
  document.querySelector("#owner-delete-message").textContent =
    `Vas a eliminar a “${o.name} ${o.surname}”. Esta acción no se puede deshacer.`;
  ownerDeleteDialog.showModal();
}

export function collectOwnerErrors() {
  const errors = [];
  const marks = [];
  const el = (name) => ownerForm.elements[name];

  // 1. Identificación
  const nameVal = (el("name")?.value || "").trim();
  if (!nameVal) {
    errors.push("El nombre es obligatorio.");
    marks.push("name");
  }

  const surnameVal = (el("surname")?.value || "").trim();
  if (!surnameVal) {
    errors.push("Los apellidos son obligatorios.");
    marks.push("surname");
  }

  const docType = el("documentType")?.value || "DNI";
  const dniVal = normalizeIdentityDocument(el("dni")?.value);
  if (!dniVal) {
    errors.push("El " + docType + " es obligatorio.");
    marks.push("dni");
  } else if (!isValidIdentityDocument(dniVal, docType)) {
    errors.push(`El ${docType} "${dniVal}" no es válido según algoritmo oficial.`);
    marks.push("dni");
  } else if (
    state.owners.some(
      (o) => normalizeIdentityDocument(o.dni) === dniVal && o.id !== state.ui.editingOwnerId,
    )
  ) {
    errors.push("Ya existe otro propietario registrado con el documento " + dniVal + ".");
    marks.push("dni");
  }

  // 2. Inmuebles asociados (pestaña Inmueble, modelo N:M)
  const invalidPropertyIds = editingOwnerProperties.filter(
    (propertyId) => !state.properties.find((property) => property.id === propertyId),
  );
  if (invalidPropertyIds.length > 0) {
    errors.push(
      "Alguno de los inmuebles asociados ya no existe. Revísalos en la pestaña Inmueble.",
    );
    marks.push("__tab:property");
  }

  // 3. Comunidad del censo (obligatoria para asociados)
  if (el("isMember")?.value === "true" && !el("communityId")?.value) {
    errors.push("La comunidad es obligatoria para los asociados.");
    marks.push("communityId");
  }

  // 4. Contacto y verificación
  const phoneVal = digitsOnly(el("phone")?.value || "", 9);
  if (!phoneVal || !isValidPhone(phoneVal)) {
    errors.push(
      "El teléfono principal es obligatorio y debe ser un número español válido de 9 dígitos.",
    );
    marks.push("phone");
  }

  const otherPhoneVal = digitsOnly(el("otherPhone")?.value || "", 9);
  if (el("otherPhone")?.value.trim() && !isValidPhone(otherPhoneVal)) {
    errors.push("El teléfono secundario debe ser un número español válido de 9 dígitos.");
    marks.push("otherPhone");
  }

  // Email opcional: solo se valida formato (y su verificación habilita el canal de correo)
  const emailVal = (el("email")?.value || "").trim();
  if (!emailVal) {
    errors.push("El email es obligatorio.");
    marks.push("email");
  } else if (!isValidEmail(emailVal)) {
    errors.push("El email no tiene un formato válido (ejemplo: usuario@dominio.es).");
    marks.push("email");
  }

  // 5. Dirección y territorio
  const addressVal = (el("address")?.value || "").trim();
  if (!addressVal) {
    errors.push("La dirección es obligatoria.");
    marks.push("address");
  }

  const provVal = el("province")?.value;
  if (!provVal) {
    errors.push("La provincia es obligatoria.");
    marks.push("province");
  }

  const cityVal = el("city")?.value;
  const selectedLocation = getLocationById(cityVal);
  if (!cityVal || !selectedLocation) {
    errors.push("Debes seleccionar un municipio válido.");
    marks.push("city");
  } else if (selectedLocation.province !== provVal) {
    errors.push("El municipio debe pertenecer a la provincia seleccionada.");
    marks.push("province", "city");
  }

  const cpVal = el("postalCode")?.value;
  if (!cpVal || !isValidPostalCode(cpVal) || !selectedLocation?.postalCodes.includes(cpVal)) {
    errors.push("El código postal debe ser válido para el municipio seleccionado.");
    marks.push("postalCode");
  }

  // 6. Domiciliación e IBAN
  const ibanVal = digitsIban(el("iban")?.value || "");
  if (ibanVal && !isValidIban(ibanVal)) {
    errors.push(
      "El IBAN debe tener formato español y superar la validación de control (ES + 22 dígitos).",
    );
    marks.push("iban");
  }

  // 7. Documentación obligatoria según los permisos del rol en Roles → Propietarios.
  // Cuenta tanto el expediente fijo como los archivos de la biblioteca del
  // propietario (por nombre de archivo o de carpeta).
  const editingOwner = state.owners.find((owner) => owner.id === state.ui.editingOwnerId);
  const ownerPermissions = new Set(
    REQUIRED_DOCUMENTS.owner
      .filter((requirement) => roleHasPermission(requirement.permission))
      .map((requirement) => requirement.permission),
  );
  const missingOwnerDocs = missingRequiredDocuments("owner", ownerPermissions, {
    embeddedDocuments: editingDocs.current,
    libraryDocuments: editingOwner?.libraryDocuments,
    folders: editingOwner?.documentFolders,
  });
  for (const label of missingOwnerDocs) {
    errors.push(`El documento “${label}” es obligatorio. Súbalo antes de guardar.`);
    marks.push("__tab:docs");
  }

  return { errors, marks, selectedLocation };
}

ownerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (ownerDialogReadOnly) return;
  const isSelfService = state.activeRole === "owner";
  if (
    isSelfService &&
    ownershipChanged({
      originalIds: editingOwnerOriginalPropertyIds,
      currentIds: editingOwnerProperties,
      originalPercentages: editingOwnerOriginalPropertyPercentages,
      currentPercentages: editingOwnerPropertyPercentages,
    })
  ) {
    ownerError.textContent =
      "La titularidad y los vínculos de inmuebles solo los puede cambiar la administración.";
    switchOwnerDialogTab("property");
    return;
  }
  if (
    !requirePermission(
      state.ui.editingOwnerId
        ? state.activeRole === "owner"
          ? "owner:edit"
          : "owner:manage"
        : "owner:create",
      state.ui.editingOwnerId || "",
    )
  ) {
    return;
  }
  clearOwnerFieldErrors();

  const { errors, marks, selectedLocation } = collectOwnerErrors();

  if (errors.length > 0) {
    const fieldMarks = marks.filter((mark) => !String(mark).startsWith("__tab:"));
    const tabMark = marks.find((mark) => typeof mark === "string" && mark.startsWith("__tab:"));
    const firstTab = tabMark ? tabMark.slice(6) : ownerTabForField(fieldMarks[0] || "name");
    switchOwnerDialogTab(firstTab);
    fieldMarks.forEach(markOwnerFieldError);
    const markedTabs = new Set(fieldMarks.map((mark) => ownerTabForField(mark)));
    if (tabMark) markedTabs.add(firstTab);
    ownerTabsRoot.forEach((tab) => {
      if (!markedTabs.has(tab.dataset.ownerTab)) return;
      tab.classList.add("has-error");
      tab.setAttribute("aria-invalid", "true");
    });
    const focusTarget = ownerFieldFocusTarget(fieldMarks[0]);
    if (focusTarget) focusTarget.focus();

    if (ownerValidationList && ownerValidationDialog) {
      ownerValidationList.replaceChildren();
      errors.forEach((errText) => {
        const li = document.createElement("li");
        li.textContent = errText;
        ownerValidationList.append(li);
      });
      ownerValidationDialog.showModal();
      if (focusTarget)
        ownerValidationDialog.addEventListener("close", () => focusTarget.focus(), { once: true });
    } else {
      alert("Corrige los siguientes errores:\n\n" + errors.join("\n"));
    }
    return;
  }

  const formData = new FormData(ownerForm);
  const data = Object.fromEntries(formData);
  // Las casillas participan en el aviso de cambios sin guardar; la API recibe
  // las diferencias tipadas, con la versión de cada inmueble, más abajo.
  delete data.residentPropertyIds;
  const notificationPreference = ownerNotificationPreferenceValue();
  if (notificationPreference !== undefined) data.notificationPreference = notificationPreference;

  [
    "name",
    "surname",
    "dni",
    "phone",
    "otherPhone",
    "email",
    "address",
    "postalCode",
    "iban",
    "notes",
  ].forEach((key) => {
    data[key] = (data[key] || "").trim();
  });

  data.dni = normalizeIdentityDocument(data.dni);
  data.isMember = ownerForm.elements.isMember.value === "true";
  data.phone = digitsOnly(data.phone, 9);
  data.otherPhone = digitsOnly(data.otherPhone, 9);
  data.email = data.email.toLowerCase();
  data.iban = digitsIban(data.iban);
  data.city = selectedLocation.name;
  data.province = ownerForm.elements.province.value;

  const isEditing = !!state.ui.editingOwnerId;
  data.id = state.ui.editingOwnerId || crypto.randomUUID();

  // Asignar documentación validada y relacionada solo y únicamente para este usuario
  data.documents = editingDocs.current;

  const docKeys = ["dni", "bankReceipt", "propertyDeed"];
  const uploadedCount = docKeys.filter((k) => !!editingDocs.current[k]).length;
  const previousDocs =
    state.owners.find((owner) => owner.id === state.ui.editingOwnerId)?.documents || {};
  const isCompleteDocs =
    uploadedCount === 3 && JSON.stringify(previousDocs) !== JSON.stringify(editingDocs.current);

  // El autoservicio no envía titularidad: el servidor la ignora y la interfaz
  // ya no debe sugerir que se guardó. La administración conserva esta vía.
  if (!isSelfService) {
    data.memberships = ownerMembershipPayload();
    data.propertyResidencies = editingOwnerProperties
      .filter(
        (propertyId) =>
          editingOwnerOriginalResidentPropertyIds.has(propertyId) !==
          editingOwnerResidentPropertyIds.has(propertyId),
      )
      .map((propertyId) => ({
        propertyId,
        version: editingOwnerPropertyVersions.get(propertyId),
        resides: editingOwnerResidentPropertyIds.has(propertyId),
      }));
    data.propertyIds = editingOwnerProperties.slice();
    data.propertyVersions = Object.fromEntries(
      [...new Set([...editingOwnerOriginalPropertyIds, ...editingOwnerProperties])]
        .filter((propertyId) => hasPermission("property:manage", propertyId))
        .map((propertyId) => [propertyId, editingOwnerPropertyVersions.get(propertyId)]),
    );
    data.propertyShares = editingOwnerProperties
      .filter((propertyId) => hasPermission("property:manage", propertyId))
      .map((propertyId) => ({
        propertyId,
        version: editingOwnerPropertyVersions.get(propertyId),
        percentage: Number(editingOwnerPropertyPercentages[propertyId] ?? 100),
      }));
  }
  data.userId = ownerForm.elements.userId?.value || "";
  data.phoneVerified = contactVerify.phone.verified;
  data.phoneVerifiedAt = contactVerify.phone.verifiedAt;
  data.emailVerified = contactVerify.email.verified;
  data.emailVerifiedAt = contactVerify.email.verifiedAt;

  try {
    if (isEditing) {
      await api.updateOwner(data.id, { ...data, version: Number(ownerForm.dataset.editVersion) });
    } else {
      await api.createOwner(data);
    }
  } catch (error) {
    ownerError.textContent = error.message;
    return;
  }

  await refreshState();

  limpiarGuardia(ownerForm);
  closeOwnerEditor();
  toast(ownerSavedMessage({ isEditing, isOwner: isSelfService }));

  // Si se han subido y validado los documentos requeridos:
  if (isCompleteDocs) {
    // 1. Remitir aviso por correo electrónico al Administrador
    let emailSent;
    try {
      emailSent = await sendAdminEmailNotification(data, editingDocs.current);
    } catch (error) {
      toast(`Los datos se guardaron; el aviso no pudo enviarse: ${error.message}`);
      return;
    }

    // 2. Notificar en el buzón personal del propietario
    addOwnerNotification({
      ownerId: data.id,
      title: "Documentación enviada para aprobación",
      type: "info",
      message: "Tus documentos se han recibido y están pendientes de revisión administrativa.",
    });

    // 3. Mostrar mensaje emergente al usuario confirmando el proceso completado con éxito
    document.querySelector("#success-audit-dni").textContent =
      `Documentación recibida: pendiente de revisión administrativa.`;
    document.querySelector("#success-audit-bank").textContent =
      `Documentación recibida: pendiente de revisión administrativa.`;
    document.querySelector("#success-audit-deed").textContent =
      `Documentación recibida: pendiente de revisión administrativa.`;

    if (btnViewAdminEmail) {
      btnViewAdminEmail.style.display = state.activeRole === "owner" ? "none" : "";
      btnViewAdminEmail.onclick = () => {
        docSuccessDialog.close();
        openAdminEmail(emailSent.id);
      };
    }

    docSuccessDialog.showModal();
  }
});

// --- Propietarios ---
const ownDniInput = ownerForm.elements.dni;
const ownPhoneInput = ownerForm.elements.phone;
const ownOtherPhoneInput = ownerForm.elements.otherPhone;
const ownIbanInput = ownerForm.elements.iban;

ownDniInput.addEventListener("input", () => {
  ownDniInput.value = ownDniInput.value.toUpperCase();
  ownDniInput.setCustomValidity("");
});

[ownPhoneInput, ownOtherPhoneInput].forEach((inp) => {
  inp.addEventListener("input", () => {
    inp.value = inp.value.replace(/\D/g, "");
    inp.setCustomValidity("");
  });
});

ownIbanInput.addEventListener("input", () => {
  ownIbanInput.value = ownIbanInput.value.toUpperCase();
  ownIbanInput.setCustomValidity("");
});

ownerForm.elements.email.addEventListener("input", () => {
  ownerForm.elements.email.setCustomValidity("");
});

document
  .querySelector("#new-owner")
  .addEventListener("click", () => openOwnerEditor(null, "general"));
document
  .querySelector("#close-owner-dialog")
  .addEventListener("click", () => intentarCerrar(ownerForm, ownerDialog));
document
  .querySelector("#cancel-owner-dialog")
  .addEventListener("click", () => intentarCerrar(ownerForm, ownerDialog));

// Cierre nativo del diálogo (Esc): restaura el modo lectura y el estado.
ownerDialog.addEventListener("close", () => {
  applyOwnerDialogReadOnly(false);
  if (ownerDialogReadOnly) state.ui.viewingOwnerId = null;
  ownerDialogReadOnly = false;
  state.ui.editingOwnerId = null;
  state.ui.ownerEditorPropertyContext = null;
});

closeOwnerDetailDialog.addEventListener("click", closeOwnerDetail);
closeOwnerDetailBtn.addEventListener("click", closeOwnerDetail);
ownerDetailEditBtn.addEventListener("click", () => {
  const targetId = state.ui.viewingOwnerId;
  closeOwnerDetail();
  if (targetId) openOwnerEditor(targetId, "general");
});
const ownerReadonlyEditBtn = document.querySelector("#owner-readonly-edit-btn");
if (ownerReadonlyEditBtn) {
  ownerReadonlyEditBtn.addEventListener("click", () => {
    const targetId = state.ui.editingOwnerId;
    if (!targetId) return;
    const activeTab =
      document.querySelector("#owner-dialog .community-editor-tab.active")?.dataset.ownerTab ||
      "general";
    closeOwnerEditor();
    openOwnerEditor(targetId, activeTab);
  });
}
ownerDetailTenantList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-tenant-action]");
  if (!button) return;
  const tenantId = button.dataset.tenantId;
  if (button.dataset.tenantAction === "view") {
    openTenantDetail(state.ui.viewingOwnerId, tenantId);
  } else if (button.dataset.tenantAction === "edit") {
    openTenantEditor(tenantId);
  } else if (button.dataset.tenantAction === "delete") {
    openTenantDelete(tenantId);
  }
});

ownerDetailPropertyCommunity.addEventListener("change", () => {
  const owner = state.owners.find((item) => item.id === state.ui.viewingOwnerId);
  if (owner) renderOwnerPropertySelectors(owner);
});
ownerDetailViewPropertyBtn.addEventListener("click", () => {
  if (ownerDetailPropertySelect.value) openPropertyDetail(ownerDetailPropertySelect.value);
});

document.querySelector("#confirm-owner-delete").addEventListener("click", async () => {
  if (!requirePermission("owner:delete", state.ui.deletingOwnerId || "")) {
    ownerDeleteDialog.close();
    state.ui.deletingOwnerId = null;
    return;
  }
  try {
    await api.deleteOwner(state.ui.deletingOwnerId);
  } catch (error) {
    toast(error.message);
    ownerDeleteDialog.close();
    state.ui.deletingOwnerId = null;
    return;
  }
  await refreshState();
  toast("Propietario eliminado.");
  state.ui.deletingOwnerId = null;
  ownerDeleteDialog.close();
});

// Condición de asociado habilita/deshabilita los controles LPH
ownerForm.elements.isMember?.addEventListener("change", updateCommunityTabGating);

document.querySelector("#btn-owner-add-membership")?.addEventListener("click", () => {
  editingOwnerMemberships.push({
    communityId: "",
    role: "member",
    status: "active",
    joinedAt: "",
    leftAt: "",
  });
  renderOwnerMemberships();
});

// Pestañas del Formulario de Propietario (6 tabs)
ownerTabsRoot.forEach((btn) => {
  btn.addEventListener("click", () => switchOwnerDialogTab(btn.dataset.ownerTab));
});

// --- Pestaña Inmueble: asociar existente / crear nuevo ---
if (ownerPropertyLinkSelect) makeSelectSearchable(ownerPropertyLinkSelect, "Buscar inmueble…");
makeSelectSearchable(document.querySelector("#owner-user-select"), "Buscar cuenta de usuario…");
makeSelectSearchable(ownerDetailPropertySelect, "Buscar inmueble…");
const btnOwnerAddProperty = document.querySelector("#btn-owner-add-property");
if (btnOwnerAddProperty) {
  btnOwnerAddProperty.addEventListener("click", () => {
    if (ownerPropertyEditingLocked({ readOnly: ownerDialogReadOnly, activeRole: state.activeRole }))
      return;
    // Abre el editor de inmueble sobre el editor de propietario; al guardar se vincula aquí
    if (state.ui.editingOwnerId) {
      state.ui.ownerEditorPropertyContext = state.ui.editingOwnerId;
    }
    openPropertyEditor(null);
  });
}
const btnOwnerLinkProperty = document.querySelector("#btn-owner-link-property");
if (btnOwnerLinkProperty) {
  btnOwnerLinkProperty.addEventListener("click", openOwnerPropertyLinkPanel);
}
const btnOwnerConfirmProperty = document.querySelector("#btn-owner-confirm-property");
if (btnOwnerConfirmProperty) {
  btnOwnerConfirmProperty.addEventListener("click", () => {
    if (ownerPropertyEditingLocked({ readOnly: ownerDialogReadOnly, activeRole: state.activeRole }))
      return;
    const propertyId = ownerPropertyLinkSelect?.value;
    if (!propertyId) {
      toast("Selecciona un inmueble para asociar.");
      return;
    }
    if (editingOwnerProperties.includes(propertyId)) {
      toast("Ese inmueble ya está asociado a este propietario.");
      return;
    }
    const property = state.properties.find((item) => item.id === propertyId);
    const capacity = property ? ownerPropertyCapacity(property) : 0;
    if (capacity <= 0) {
      toast(
        `No se puede asociar el inmueble "${property?.plot}": ya alcanzó el 100% de titularidad entre sus propietarios.`,
      );
      showValidationErrors(
        [
          `El inmueble "${property?.plot}" ya alcanzó el 100% de titularidad entre sus propietarios, por lo que no se puede vincular a este propietario.`,
        ],
        "No se puede vincular el inmueble",
      );
      return;
    }
    editingOwnerProperties.push(propertyId);
    // Por defecto, el propietario toma la titularidad disponible
    editingOwnerPropertyPercentages[propertyId] = capacity;
    renderOwnerPropertiesTab();
    if (capacity <= 0) {
      toast(
        `La titularidad de "${property.plot}" llegó al 100%: no se pueden agregar más propietarios.`,
      );
    }
  });
}
const btnOwnerCancelProperty = document.querySelector("#btn-owner-cancel-property");
if (btnOwnerCancelProperty) {
  btnOwnerCancelProperty.addEventListener("click", () => {
    if (ownerPropertyLinkPanel) ownerPropertyLinkPanel.hidden = true;
  });
}

// Diálogo de Éxito al usuario
closeDocSuccessBtn.addEventListener("click", () => docSuccessDialog.close());

// Visor de Documento
if (closeDocViewerDialog)
  closeDocViewerDialog.addEventListener("click", () => docViewerDialog.close());
if (closeDocViewerBtn) closeDocViewerBtn.addEventListener("click", () => docViewerDialog.close());

// Diálogo de Rechazo
if (closeDocRejectDialog)
  closeDocRejectDialog.addEventListener("click", () => docRejectDialog.close());
if (cancelDocRejectBtn) cancelDocRejectBtn.addEventListener("click", () => docRejectDialog.close());

// ==========================================
// LISTENERS DE VERIFICACIÓN, COMBOS Y MÁSCARAS
// ==========================================

// Cierre de modal de validación en bloque
const closeOwnerValidationBtn = document.querySelector("#close-owner-validation-btn");
const closeOwnerValidationDialogBtn = document.querySelector("#close-owner-validation-dialog");
[closeOwnerValidationBtn, closeOwnerValidationDialogBtn].forEach((button) => {
  if (button && ownerValidationDialog) {
    button.addEventListener("click", () => ownerValidationDialog.close());
  }
});

// 1. Verificación de Teléfono / Email mediante diálogo modal (OTP)
const verificationDialog = document.querySelector("#verification-dialog");
const verificationTitle = document.querySelector("#verification-title");
const verificationDesc = document.querySelector("#verification-desc");
const verificationTarget = document.querySelector("#verification-target");
const verificationDemo = document.querySelector("#verification-demo");
const verificationDemoCode = document.querySelector("#verification-demo-code");
const verificationCodeInput = document.querySelector("#verification-code-input");
const verificationError = document.querySelector("#verification-error");
const verificationResendBtn = document.querySelector("#verification-resend-btn");
const verificationConfirmBtn = document.querySelector("#verification-confirm-btn");
const closeVerificationDialogBtn = document.querySelector("#close-verification-dialog");

let verificationKind = "phone"; // "phone" | "email"

const RESEND_LABEL = "Reenviar código";
let reenvioTimer = 0;

/** Restaura el botón de reenvío (sin cuenta atrás). */
function detenerCuentaAtras() {
  if (reenvioTimer) {
    clearInterval(reenvioTimer);
    reenvioTimer = 0;
  }
  if (verificationResendBtn) {
    verificationResendBtn.disabled = false;
    verificationResendBtn.textContent = RESEND_LABEL;
  }
}

/** Deshabilita el reenvío durante el cooldown informado por el servidor. */
function iniciarCuentaAtras(segundos) {
  detenerCuentaAtras();
  if (!verificationResendBtn || !Number.isFinite(segundos) || segundos <= 0) return;
  let restante = Math.ceil(segundos);
  verificationResendBtn.disabled = true;
  verificationResendBtn.textContent = `${RESEND_LABEL} (${restante}s)`;
  reenvioTimer = setInterval(() => {
    restante -= 1;
    if (restante <= 0) {
      detenerCuentaAtras();
      return;
    }
    verificationResendBtn.textContent = `${RESEND_LABEL} (${restante}s)`;
  }, 1000);
}

const VERIFICATION_TEXTS = {
  phone: {
    title: "Verificar teléfono",
    desc: "Enviaremos un código de 6 dígitos por SMS al número indicado. El código caduca en pocos minutos y es de un solo uso; el botón de reenvío se reactiva cuando corresponda.",
    label: "Teléfono",
    value: () => digitsOnly(ownPhoneInput?.value || "", 9),
    isValid: (value) => isValidPhone(value),
    send: (value) => api.contact.sendPhoneCode(value),
    confirm: (challengeId, code) => api.contact.confirmPhone(challengeId, code),
  },
  email: {
    title: "Verificar email",
    desc: "Enviaremos un código de 6 dígitos por correo electrónico a la dirección indicada. El código caduca en pocos minutos y es de un solo uso; el botón de reenvío se reactiva cuando corresponda.",
    label: "Email",
    value: () => (ownerForm.elements.email?.value || "").trim().toLowerCase(),
    isValid: (value) => isValidEmail(value),
    send: (value) => api.contact.sendEmailCode(value),
    confirm: (challengeId, code) => api.contact.confirmEmail(challengeId, code),
  },
};

function setVerificationError(message) {
  if (verificationError) verificationError.textContent = message || "";
}

async function sendVerificationCode() {
  const config = VERIFICATION_TEXTS[verificationKind];
  const value = config.value();
  if (!config.isValid(value)) {
    const message = `Introduce un ${config.label.toLowerCase()} válido antes de solicitar el código.`;
    setVerificationError(message);
    setVerifyStatus(verificationKind, "error", message);
    return false;
  }
  setVerificationError("");
  verificationResendBtn.disabled = true;
  try {
    const res = await config.send(value);
    if (!res.challengeId) {
      throw new Error("El servicio de verificación no devolvió el identificador del reto.");
    }
    Object.assign(contactVerify[verificationKind], {
      pending: true,
      value,
      challengeId: res.challengeId,
      verified: false,
      verifiedAt: "",
    });
    setVerifyStatus(
      verificationKind,
      "pending",
      `Código enviado${res.maskedDestination ? ` a ${res.maskedDestination}` : ""}.`,
    );
    if (res.devCode && verificationDemo && verificationDemoCode) {
      verificationDemo.hidden = false;
      verificationDemoCode.textContent = res.devCode;
    }
    // El cooldown real lo fija el servidor (otpReenvioSegundos).
    iniciarCuentaAtras(res.reenvioSegundos);
    return true;
  } catch (error) {
    contactVerify[verificationKind].challengeId = "";
    const message = error instanceof Error ? error.message : String(error);
    setVerificationError(message);
    setVerifyStatus(verificationKind, "error", message);
    // El envío falló y no se consumió el cooldown: reenvío disponible ya.
    verificationResendBtn.disabled = false;
    return false;
  }
}

function openVerificationDialog(kind) {
  if (!verificationDialog) return;
  verificationKind = kind;
  detenerCuentaAtras();
  const config = VERIFICATION_TEXTS[kind];
  const value = config.value();
  if (!config.isValid(value)) {
    const message = `Introduce un ${config.label.toLowerCase()} válido antes de verificar.`;
    setVerifyStatus(kind, "error", message);
    return;
  }
  verificationTitle.textContent = config.title;
  verificationDesc.textContent = config.desc;
  verificationTarget.textContent = `${config.label}: ${kind === "phone" ? formatPhone(value) : value}`;
  verificationDemo.hidden = true;
  verificationCodeInput.value = "";
  setVerificationError("");
  verificationDialog.showModal();
  sendVerificationCode().then((sent) => {
    if (sent) verificationCodeInput.focus();
  });
}

if (verificationResendBtn) {
  verificationResendBtn.addEventListener("click", async () => {
    await sendVerificationCode();
    verificationCodeInput.focus();
  });
}

if (verificationConfirmBtn) {
  verificationConfirmBtn.addEventListener("click", async () => {
    const config = VERIFICATION_TEXTS[verificationKind];
    const code = verificationCodeInput.value.trim();
    if (!/^\d{6}$/.test(code)) {
      setVerificationError("Introduce el código de 6 dígitos recibido.");
      return;
    }
    if (
      !contactVerify[verificationKind].pending ||
      !contactVerify[verificationKind].challengeId ||
      contactVerify[verificationKind].value !== config.value()
    ) {
      setVerificationError("Solicita un código nuevo para el valor actual.");
      return;
    }
    verificationConfirmBtn.disabled = true;
    try {
      const res = await config.confirm(contactVerify[verificationKind].challengeId, code);
      if (res.verified !== true || !res.verifiedAt) {
        throw new Error("El código de verificación no es válido.");
      }
      contactVerify[verificationKind].verified = true;
      contactVerify[verificationKind].pending = false;
      contactVerify[verificationKind].verifiedAt = res.verifiedAt;
      updateCanalOptions();
      setVerifyStatus(
        verificationKind,
        "verified",
        verificationKind === "phone"
          ? "✓ Teléfono verificado por SMS"
          : "✓ Correo electrónico verificado",
      );
      toast(
        verificationKind === "phone"
          ? "Teléfono verificado correctamente."
          : "Correo electrónico verificado con éxito.",
      );
      verificationDialog.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setVerificationError(message);
      setVerifyStatus(verificationKind, "error", message);
    } finally {
      verificationConfirmBtn.disabled = false;
    }
  });
}

[closeVerificationDialogBtn].forEach((button) => {
  if (button) button.addEventListener("click", () => verificationDialog.close());
});
verificationDialog?.addEventListener("close", () => detenerCuentaAtras());
verificationDialog?.addEventListener("click", (event) => {
  if (event.target === verificationDialog) verificationDialog.close();
});

const btnVerifyPhone = document.querySelector("#btn-verify-phone");
if (btnVerifyPhone) {
  btnVerifyPhone.addEventListener("click", () => openVerificationDialog("phone"));
}
const btnVerifyEmail = document.querySelector("#btn-verify-email");
if (btnVerifyEmail) {
  btnVerifyEmail.addEventListener("click", () => openVerificationDialog("email"));
}

// Reset de estado verificado si el usuario cambia el teléfono o el email
if (ownPhoneInput) {
  ownPhoneInput.addEventListener("input", () => {
    const clean = digitsOnly(ownPhoneInput.value, 9);
    ownPhoneInput.value = formatPhone(ownPhoneInput.value);
    if (clean !== contactVerify.phone.value) {
      contactVerify.phone.verified = false;
      contactVerify.phone.verifiedAt = "";
      contactVerify.phone.pending = false;
      contactVerify.phone.challengeId = "";
      setVerifyStatus("phone", "pending", "Pendiente de verificación");
    }
  });
}

if (ownOtherPhoneInput) {
  ownOtherPhoneInput.addEventListener("input", () => {
    ownOtherPhoneInput.value = formatPhone(ownOtherPhoneInput.value);
  });
}

if (ownerForm.elements.email) {
  ownerForm.elements.email.addEventListener("input", () => {
    const current = (ownerForm.elements.email.value || "").trim().toLowerCase();
    if (current !== contactVerify.email.value) {
      contactVerify.email.verified = false;
      contactVerify.email.verifiedAt = "";
      contactVerify.email.pending = false;
      contactVerify.email.challengeId = "";
      setVerifyStatus("email", "pending", "Pendiente de verificación");
    }
  });
}

// 3. Máscara de IBAN
if (ownIbanInput) {
  ownIbanInput.addEventListener("input", () => {
    maskIbanField(ownIbanInput);
  });
}

// 4. Máscara de Referencia Catastral (20 caracteres alfanuméricos)
if (ownerForm.elements.cadastralRef) {
  ownerForm.elements.cadastralRef.addEventListener("input", () => {
    ownerForm.elements.cadastralRef.value = ownerForm.elements.cadastralRef.value
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 20);
  });
}

// 5. La dependencia Provincia → Municipio → Código Postal (con búsqueda y
//    autocompletado bidireccional) la gestiona territory.js (setupTerritory).
