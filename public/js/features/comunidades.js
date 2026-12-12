import { openCascadeWizard } from "./cascade-wizard.js";
import { sanitizeHtml, richTextHtml } from "../html.js";
import { api } from "../api.js";
import { mountFeeShortcut } from "./fees.js";
import {
  state,
  refreshState,
  requirePermission,
  hasPermission,
  propertyOwnerIds,
  ownerProperties,
  PROPERTY_TYPE_LABELS,
  getCurrencies,
} from "../state.js";
import {
  toast,
  makeSelectSearchable,
  showValidationErrors,
  fieldLabel,
  mensajeDeValidez,
  maskIbanField,
  armarGuardia,
  limpiarGuardia,
  intentarCerrar,
  setFormReadonly,
  isValidCommunityNif,
  normalizeIdentityDocument,
} from "../utils.js";
import { setupTerritory, getLocationById, isValidPostalCode } from "../territory.js";
import { createDataTable } from "../table.js";
import { createExportDropdown } from "../export-client.js";
import { openPropertyDetail, openPropertyEditor } from "./inmuebles.js";
import { crearVerificadorContacto } from "../verificacion-contacto.js";
import { createRichText } from "../rich-text.js";
import {
  coefficientCensus,
  coefficientCensusText,
  coefficientCensusDetail,
} from "../coefficient-census.js";
import { createDocumentLibrary } from "../document-library.js";
import { MAX_NOTICE_DAYS, noticeMinimumDays } from "./meeting-notice-rules.js";

let editingCommunityId = null;
let deletingCommunityId = null;
let communityTable = null;
let communityReadonly = false;

const ICON_VIEW = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const ICON_EDIT = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg>`;
const ICON_DELETE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;
const ICON_CASCADE_DELETE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h12M13 6v3M5 6v14a1 1 0 0 0 1 1h4M7 6V4h4v2"/><path d="M8 10v7"/><path d="M15 12h7M17 10v4M12 18h10M19 16v4"/></svg>`;
const ICON_DOCS = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"></path></svg>`;

function formatCommunityAmount(value, currency = "EUR") {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return value ? `${value} ${currency}`.trim() : "—";
  try {
    return new Intl.NumberFormat("es-ES", {
      style: "currency",
      currency: currency || "EUR",
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${value} ${currency}`.trim();
  }
}

function populateCommunityCurrencySelect(selected) {
  const select = communityForm.elements.currency;
  if (!select) return;
  select.replaceChildren();
  getCurrencies().forEach((currency) => select.add(new Option(currency.name, currency.code)));
  select.value = selected || state.settings?.monedaPorDefecto || "EUR";
}

// Etiquetas y valores de la configuración jurídica. Los valores deben coincidir
// con src/legal-config.js: el servidor rechaza cualquier opción desconocida.
const LEGAL_SELECT_OPTIONS = {
  legalRegimen: [
    ["lph", "Comunidad de propietarios (LPH)"],
    ["asociacion", "Asociación"],
  ],
  legalDebtExpression: [
    ["inmueble", "Deuda del inmueble (recomendado)"],
    ["cuota", "Cuota individual proporcional"],
  ],
  legalDebtHistorical: [
    ["no_consta", "Indicar «no consta» (recomendado)"],
    ["ultimo_conocido", "Usar el último porcentaje conocido"],
    ["omitir", "Omitir el reparto interno"],
  ],
  legalCreditPolicy: [
    ["bloquear", "Bloquear hasta conciliar el saldo (recomendado)"],
    ["advertir", "Advertir y dejar constancia"],
    ["permitir", "Permitir sin conciliación previa"],
  ],
  legalCreditDestination: [
    ["devolucion", "Devolución al titular"],
    ["compensacion", "Compensación con deudas vencidas, líquidas y exigibles"],
    ["cesion", "Cesión documentada a un tercero"],
    ["fondo_reserva", "Aportación al fondo de reserva"],
    ["otro", "Otro destino documentado"],
  ],
  legalTransferDebt: [
    ["conservar_origen", "Dejar constancia: conservar la deuda en origen (recomendado)"],
    ["trasladar", "Dejar constancia: trasladar la deuda al destino"],
  ],
  legalVotingUnit: [
    ["coeficiente", "Por coeficiente de participación (LPH)"],
    ["inmueble", "Un voto por inmueble"],
    ["propietario", "Un voto por propietario"],
    ["cuenta", "Una respuesta por cuenta (informativo)"],
  ],
  legalCoownership: [
    ["representante", "Un voto por inmueble (representante común)"],
    ["todos", "Voto separado de cada cotitular según su cuota"],
  ],
  legalMajority: [
    ["simple", "Mayoría simple de los asistentes"],
    ["absoluta", "Mayoría absoluta de propietarios y cuotas"],
    ["dos_tercios", "Dos tercios de los presentes o representados"],
    ["tres_quintos", "Tres quintos de propietarios y cuotas"],
    ["unanimidad", "Unanimidad"],
  ],
};

const ASSOCIATION_VOTING_OPTIONS = [
  ["propietario", "Un voto por socio"],
  ["cuenta", "Una respuesta por cuenta"],
];
const ASSOCIATION_MAJORITY_OPTIONS = [
  ["simple", "Mayoría simple de socios"],
  ["absoluta", "Mayoría absoluta de socios"],
  ["dos_tercios", "Dos tercios de los socios presentes o representados"],
  ["tres_quintos", "Tres quintos de socios"],
  ["unanimidad", "Unanimidad de socios"],
];

const LEGAL_NOTICE_FIELDS = {
  ordinary: "legalNoticeOrdinaryDays",
  extraordinary: "legalNoticeExtraordinaryDays",
  urgent: "legalNoticeUrgentDays",
};

function setLegalOptions(name, options) {
  const select = communityForm.elements[name];
  if (!select) return;
  const current = select.value;
  select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
  if (options.some(([value]) => value === current)) select.value = current;
}

/** En una asociación el censo manda: no se ofrecen coeficientes ni copropiedad. */
function syncLegalRegimeFields() {
  const regime = communityForm.elements.legalRegimen?.value;
  const association = regime === "asociacion";
  setLegalOptions(
    "legalVotingUnit",
    association ? ASSOCIATION_VOTING_OPTIONS : LEGAL_SELECT_OPTIONS.legalVotingUnit,
  );
  setLegalOptions(
    "legalMajority",
    association ? ASSOCIATION_MAJORITY_OPTIONS : LEGAL_SELECT_OPTIONS.legalMajority,
  );
  const coownership = communityForm.elements.legalCoownership;
  if (coownership) {
    if (association) {
      coownership.value = "representante";
      coownership.disabled = true;
    } else coownership.disabled = false;
  }
  for (const [type, name] of Object.entries(LEGAL_NOTICE_FIELDS)) {
    const field = communityForm.elements[name];
    const minimum = noticeMinimumDays(type, regime);
    field.min = minimum;
    field.max = MAX_NOTICE_DAYS;
    field.placeholder = `${minimum} por defecto`;
  }
}

function populateLegalSelects() {
  for (const [name, options] of Object.entries(LEGAL_SELECT_OPTIONS)) {
    const select = communityForm.elements[name];
    if (!select) continue;
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
  }
  communityForm.elements.legalRegimen?.addEventListener("change", syncLegalRegimeFields);
}

function fillLegalConfigForm(legal = {}) {
  const debt = legal.deudaCopropietarios || {};
  const credit = legal.creditoTitular || {};
  const transfers = legal.traslados || {};
  const votes = legal.votaciones || {};
  const statutes = legal.estatutos || {};
  const setValue = (name, value) => {
    const field = communityForm.elements[name];
    if (field) field.value = value;
  };
  setValue("legalRegimen", legal.regimen || "lph");
  setValue("legalDebtExpression", debt.expresion || "inmueble");
  setValue("legalDebtHistorical", debt.porcentajesHistoricos || "no_consta");
  setValue("legalCreditPolicy", credit.politica || "bloquear");
  setValue("legalCreditDestination", credit.destinoPorDefecto || "devolucion");
  setValue("legalTransferDebt", transfers.deuda || "conservar_origen");
  setValue("legalVotingUnit", votes.unidad || "coeficiente");
  setValue("legalCoownership", votes.copropiedad || "representante");
  setValue("legalMajority", votes.mayoriaOrdinaria || "simple");
  setValue("legalStatutesReference", statutes.referencia || "");
  setValue("legalStatutesDate", statutes.fechaAprobacion || "");
  for (const [type, name] of Object.entries(LEGAL_NOTICE_FIELDS))
    setValue(name, legal.convocatorias?.[type] ?? "");
  communityForm.elements.legalDebtShowInternal.checked = debt.mostrarRepartoInterno !== false;
  communityForm.elements.legalTransferDocument.checked = transfers.exigirDocumento !== false;
  syncLegalRegimeFields();
}

function readLegalConfigForm() {
  const fields = communityForm.elements;
  return {
    regimen: fields.legalRegimen.value,
    deudaCopropietarios: {
      expresion: fields.legalDebtExpression.value,
      mostrarRepartoInterno: fields.legalDebtShowInternal.checked,
      porcentajesHistoricos: fields.legalDebtHistorical.value,
    },
    creditoTitular: {
      politica: fields.legalCreditPolicy.value,
      destinoPorDefecto: fields.legalCreditDestination.value,
    },
    traslados: {
      deuda: fields.legalTransferDebt.value,
      exigirDocumento: fields.legalTransferDocument.checked,
    },
    votaciones: {
      unidad: fields.legalVotingUnit.value,
      copropiedad: fields.legalCoownership.value,
      mayoriaOrdinaria: fields.legalMajority.value,
    },
    convocatorias: Object.fromEntries(
      Object.entries(LEGAL_NOTICE_FIELDS).map(([type, name]) => [
        type,
        fields[name].value === "" ? null : fields[name].valueAsNumber,
      ]),
    ),
    estatutos: {
      referencia: fields.legalStatutesReference.value.trim(),
      fechaAprobacion: fields.legalStatutesDate.value,
    },
  };
}

/** Selector de Administrador de Comunidad (usuario del sistema). */
function updateCommunityAdminSelect(selectedUserId = "") {
  const select = communityForm.elements.adminUserId;
  if (!select) return;
  const current = selectedUserId || select.value;
  select.replaceChildren(new Option("Sin administrador asignado", ""));
  state.users
    .filter(
      (user) =>
        user.activo &&
        (user.rol === "super_admin" ||
          state.roles
            .find((role) => role.nombre === user.rol || role.id === user.rol)
            ?.permisos.includes("community:manage")),
    )
    .forEach((user) => {
      const label =
        `${user.nombre || user.usuario} ${user.apellido || ""} (${user.usuario})`.trim();
      select.add(new Option(label, user.id));
    });
  if (current && ![...select.options].some((option) => option.value === current))
    select.add(new Option("Administrador asignado", current));
  if (current) select.value = current;
  // Al asignar un usuario, precarga el campo Administrador de fincas
  select.removeEventListener("change", onAdminUserChange);
  select.addEventListener("change", onAdminUserChange);
}

function onAdminUserChange() {
  const user = state.users.find((u) => u.id === communityForm.elements.adminUserId.value);
  if (user && !communityForm.elements.administrator.value) {
    communityForm.elements.administrator.value =
      `${user.nombre || ""} ${user.apellido || ""}`.trim();
  }
  if (!communityForm.elements.adminUserId.value) return;
}

function iconBtn(className, title, ariaLabel, svg) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `icon-action-btn ${className}`;
  btn.title = title;
  btn.setAttribute("aria-label", ariaLabel);
  btn.innerHTML = sanitizeHtml(svg);
  return btn;
}

// Elementos de Comunidades
const newCommunityBtn = document.querySelector("#new-community");
const communityCount = document.querySelector("#result-count");
const communitySearch = document.querySelector("#search");
const communityForm = document.querySelector("#community-form");
const communityDialog = document.querySelector("#community-dialog");
const communityDeleteDialog = document.querySelector("#delete-dialog");
const communityError = document.querySelector("#form-error");

const communityNotes = createRichText({
  editor: document.querySelector("#community-notes-editor"),
  input: communityForm.elements.notes,
  toolbar: document.querySelector("#community-notes-toolbar"),
});
function applyCommunityReadonly() {
  if (!communityReadonly) return;
  communityForm
    .querySelectorAll(
      "input,select,textarea,button,a,[tabindex],[role=combobox],[role=button],[contenteditable]",
    )
    .forEach((element) => {
      const allowed =
        element.closest("#community-editor-fees") ||
        element.closest(".doc-library") ||
        element.matches(
          "button[data-community-tab],button[data-community-statutes-tab],#close-dialog,#community-edit-property-search",
        ) ||
        (element.matches('[data-action="view"]') && element.closest("#community-tab-docs"));
      if (!allowed && "disabled" in element && !element.disabled) {
        if (element.matches("button")) element.dataset.communityReadonlyDisabled = "true";
        element.disabled = true;
      }
      if (!allowed && element.hasAttribute("contenteditable")) {
        if (!element.dataset.communityReadonlyEditable)
          element.dataset.communityReadonlyEditable =
            element.getAttribute("contenteditable") || "true";
        element.setAttribute("contenteditable", "false");
        element.setAttribute("aria-readonly", "true");
      }
      if (!allowed && !("disabled" in element)) {
        if (!element.dataset.communityReadonlyProxy)
          element.dataset.communityReadonlyProxy = JSON.stringify({
            tabindex: element.getAttribute("tabindex"),
            ariaDisabled: element.getAttribute("aria-disabled"),
            href: element.getAttribute("href"),
          });
        element.tabIndex = -1;
        element.setAttribute("aria-disabled", "true");
        if (element.matches("a")) element.removeAttribute("href");
      }
    });
}
new MutationObserver(applyCommunityReadonly).observe(communityForm, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["disabled"],
});
communityForm.addEventListener(
  "click",
  (event) => {
    if (!communityReadonly) return;
    const allowed = event.target.closest(
      'button[data-community-tab],button[data-community-statutes-tab],#close-dialog,#community-edit-property-search,#community-tab-docs [data-action="view"],#community-editor-fees,.doc-library',
    );
    if (!allowed) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },
  true,
);
makeSelectSearchable(communityForm.elements.adminUserId, "Buscar administrador…");
// Control territorial unificado: municipio → provincia → código postal
// con sincronización bidireccional, igual en todas las pantallas.
const communityTerritory = setupTerritory(communityForm);
populateLegalSelects();

const communityDetailDialog = document.querySelector("#detail-dialog");
const closeDetailDialog = document.querySelector("#close-detail-dialog");
const closeDetailBtn = document.querySelector("#close-detail-btn");
const detailEditBtn = document.querySelector("#detail-edit-btn");
const detailOwnersCount = document.querySelector("#detail-owners-count");
const detailItemPhone = document.querySelector("#detail-item-phone");
const detailItemOtherPhone = document.querySelector("#detail-item-otherPhone");
const detailItemEmail = document.querySelector("#detail-item-email");

export function visibleCommunities() {
  return state.communities.filter((community) => hasPermission("community:read", community.id));
}

export function renderCommunities() {
  // Crear comunidades: solo Super Admin y Admin General
  if (newCommunityBtn) newCommunityBtn.hidden = !hasPermission("community:create");
  if (!communityTable) {
    communityTable = createDataTable({
      addButton: document.querySelector("#new-community"),
      mount: document.querySelector("#comunidades-table"),
      storageKey: "comunidades",
      searchInput: communitySearch,
      countEl: communityCount,
      entitySingular: "comunidad",
      entityPlural: "comunidades",
      emptyTitle:
        state.activeRole === "owner" && state.communities.length === 0
          ? "Sin comunidad asignada"
          : "No hay comunidades que mostrar",
      emptyText:
        state.activeRole === "owner" && state.communities.length === 0
          ? "Un administrador debe vincular tu perfil a un inmueble o comunidad para que aparezca aquí."
          : "No hay resultados. Revisa los criterios de búsqueda.",
      getRows: () => visibleCommunities(),
      columns: [
        {
          key: "name",
          label: "Comunidad",
          value: (community) => community.name,
          defaultVisible: true,
          render: (community) => {
            const name = document.createElement("span");
            name.className = "community-name";
            name.textContent = community.name;
            return name;
          },
        },
        {
          key: "nif",
          label: "NIF",
          value: (community) => community.nif,
        },
        {
          key: "address",
          label: "Dirección",
          value: (community) => community.address,
          defaultVisible: true,
        },
        {
          key: "city",
          label: "Municipio",
          value: (community) => community.city,
          defaultVisible: true,
        },
        { key: "province", label: "Provincia", value: (community) => community.province },
        { key: "postalCode", label: "C. Postal", value: (community) => community.postalCode },
        {
          key: "email",
          label: "Email",
          value: (community) => community.email,
          defaultVisible: true,
        },
        { key: "phone", label: "Teléfono", value: (community) => community.phone },
        {
          key: "properties",
          label: "Inmuebles",
          groupable: false,
          value: (community) =>
            String(
              state.properties.filter((property) => property.communityId === community.id).length,
            ),
        },
        {
          key: "documents",
          label: "Documentación",
          value: (community) => String((community.documents || []).length),
          render: (community) => {
            const count = (community.documents || []).length;
            const badge = document.createElement("span");
            badge.className = "status-badge " + (count ? "doc-approved" : "doc-none");
            badge.textContent = count
              ? "✓ " + count + (count === 1 ? " documento" : " documentos")
              : "⚪ Sin documentos";
            return badge;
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
          render: (community) => {
            const isOwner = state.activeRole === "owner";
            const wrap = document.createElement("div");
            wrap.className = "row-actions";
            const btnInfo = iconBtn(
              "btn-info",
              isOwner ? "Ver datos de mi comunidad" : "Ver comunidad",
              `Ver ${community.name}`,
              ICON_VIEW,
            );
            btnInfo.addEventListener("click", () =>
              openCommunityEditor(community.id, "details", true),
            );
            wrap.append(btnInfo);
            if (!isOwner) {
              if (hasPermission("document:read", community.id)) {
                const btnDocs = iconBtn(
                  "btn-docs",
                  "Ver documentación",
                  `Documentación de ${community.name}`,
                  ICON_DOCS,
                );
                btnDocs.addEventListener("click", () =>
                  openCommunityEditor(
                    community.id,
                    "docs",
                    !hasPermission("community:edit", community.id),
                  ),
                );
                wrap.append(btnDocs);
              }
              if (hasPermission("community:edit", community.id)) {
                const btnEdit = iconBtn(
                  "btn-edit",
                  "Editar",
                  `Editar ${community.name}`,
                  ICON_EDIT,
                );
                btnEdit.addEventListener("click", () => openCommunityEditor(community.id));
                wrap.append(btnEdit);
              }
              if (hasPermission("community:delete", community.id)) {
                const btnDelete = iconBtn(
                  "btn-delete",
                  "Eliminar",
                  `Eliminar ${community.name}`,
                  ICON_DELETE,
                );
                btnDelete.addEventListener("click", () => openCommunityDelete(community.id));
                wrap.append(btnDelete);
              }
              if (
                hasPermission("cascade-delete", community.id) &&
                hasPermission("community:delete", community.id)
              ) {
                const advanced = iconBtn(
                  "btn-delete",
                  "Eliminar (avanzado)",
                  `Eliminar con asistente`,
                  ICON_CASCADE_DELETE,
                );

                advanced.addEventListener("click", () =>
                  openCascadeWizard("communities", community.id),
                );
                wrap.append(advanced);
              }
            }
            return wrap;
          },
        },
      ],
    });
  } else {
    communityTable.refresh();
  }
  document.querySelector('[data-export-table="communities"]')?.remove?.();
  const exportWrap = createExportDropdown({
    tableId: "communities",
    getView: () => communityTable?.getExportState(),
    getFilters: () => ({ query: communitySearch?.value || "" }),
  });
  communityTable.setExportControl?.(exportWrap);
}

export function openCommunityEditor(id = null, defaultTab = "details", readonly = false) {
  if (
    !requirePermission(
      id ? (readonly ? "community:read" : "community:edit") : "community:create",
      id || "",
    )
  )
    return;
  editingCommunityId = id;
  clearCommunityValidationMarks();
  communityForm.dataset.editVersion =
    state.communities.find((item) => item.id === id)?.version || "";
  communityReadonly = readonly;
  // Los controles dinámicos de una apertura anterior también recuperan su estado.
  communityForm.querySelectorAll("button[data-community-readonly-disabled]").forEach((button) => {
    button.disabled = false;
    delete button.dataset.communityReadonlyDisabled;
  });
  communityForm.querySelectorAll("[data-community-readonly-proxy]").forEach((element) => {
    const previous = JSON.parse(element.dataset.communityReadonlyProxy);
    for (const [key, attr] of [
      ["tabindex", "tabindex"],
      ["ariaDisabled", "aria-disabled"],
      ["href", "href"],
    ]) {
      if (previous[key] === null) element.removeAttribute(attr);
      else element.setAttribute(attr, previous[key]);
    }
    delete element.dataset.communityReadonlyProxy;
  });
  communityForm.querySelectorAll("[data-community-readonly-editable]").forEach((element) => {
    element.setAttribute("contenteditable", element.dataset.communityReadonlyEditable);
    element.removeAttribute("aria-readonly");
    delete element.dataset.communityReadonlyEditable;
  });
  communityForm.reset();
  communityError.textContent = "";
  communityContactVerify.phone.verified = false;
  communityContactVerify.email.verified = false;
  communitySetVerifyStatus("phone", "pending", "Pendiente de verificación");
  communitySetVerifyStatus("email", "pending", "Pendiente de verificación");
  const c = state.communities.find((item) => item.id === id);
  const propertySearch = document.querySelector("#community-edit-property-search");
  if (propertySearch) propertySearch.value = "";
  const yearSelect = communityForm.elements.constitutionYear;
  yearSelect.replaceChildren(new Option("Sin especificar", ""));
  for (let year = new Date().getFullYear(); year >= 1000; year--)
    yearSelect.add(new Option(String(year), String(year)));
  if (
    c?.constitutionYear &&
    ![...yearSelect.options].some((o) => o.value === String(c.constitutionYear))
  )
    yearSelect.add(new Option(`Revisar: ${c.constitutionYear}`, c.constitutionYear));
  document.querySelector("#dialog-title").textContent = c
    ? readonly
      ? "Ver comunidad"
      : "Editar comunidad"
    : "Nueva comunidad";

  switchCommunityEditorTab(defaultTab);
  switchCommunityStatutesTab("regime");
  setFormReadonly(communityForm, readonly);
  if (propertySearch) propertySearch.disabled = false;
  const propertyResults = document.querySelector("#community-edit-property-results");
  if (propertyResults) propertyResults.textContent = "";

  if (c) {
    Object.entries(c).forEach(([key, value]) => {
      if (
        communityForm.elements[key] &&
        key !== "city" &&
        key !== "province" &&
        key !== "postalCode" &&
        key !== "logoDataUrl"
      ) {
        communityForm.elements[key].value = value ?? "";
      }
    });
    communityTerritory?.set(c.city, c.province, c.postalCode);
    for (const kind of ["phone", "email"]) {
      communityContactVerify[kind].verified = !!c[`${kind}Verified`];
      communitySetVerifyStatus(
        kind,
        c[`${kind}Verified`] ? "verified" : "pending",
        c[`${kind}Verified`]
          ? kind === "phone"
            ? "✓ Teléfono verificado"
            : "✓ Correo electrónico verificado"
          : "Pendiente de verificación",
      );
    }
    renderCommunityEditorProperties(c);
  } else {
    const countEl = document.querySelector("#community-edit-property-count");
    if (countEl) countEl.textContent = "0";
    const tabEl = document.querySelector("#community-properties-tab");
    if (tabEl) tabEl.textContent = "Inmuebles (0)";
    const listEl = document.querySelector("#community-edit-properties-list");
    if (listEl) listEl.replaceChildren();
    const panel = document.querySelector("#community-edit-link-panel");
    if (panel) panel.hidden = true;
  }
  communityNotes?.setValue(c?.notes || "");
  syncCommunityLibraries();
  populateCommunityCurrencySelect(c?.currency || "EUR");
  fillLegalConfigForm(c?.legalConfig);
  const currency = communityForm.elements.currency;
  const currentCurrency = String(c?.currency || "EUR")
    .trim()
    .toUpperCase();
  for (const option of currency.options)
    option.disabled =
      !!c?.hasFinancialActivity && option.value !== "EUR" && option.value !== currentCurrency;
  const currencyHint = document.querySelector("#community-currency-hint");
  if (currencyHint)
    currencyHint.textContent = c?.hasFinancialActivity
      ? "Esta comunidad tiene actividad financiera. Solo se puede conservar su moneda o corregirla a EUR; los importes históricos no se convierten."
      : "Las cuotas se gestionan solo en EUR. Con actividad financiera registrada no se puede cambiar a otra moneda.";
  updateCommunityAdminSelect(c?.adminUserId || "");
  applyCommunityReadonly();
  armarGuardia(communityForm, communityDialog);
  communityDialog.showModal();
  mountFeeShortcut(document.querySelector("#community-editor-fees"), "community", id);
  if (!readonly) communityForm.elements.name.focus();
}

function switchCommunityEditorTab(tab) {
  document.querySelectorAll(".community-editor-tab[data-community-tab]").forEach((btn) => {
    const active = btn.dataset.communityTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".community-editor-pane[data-community-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.communityPane !== tab;
  });
}

/** Pestaña del editor que contiene un control del formulario. */
function communityTabForField(element) {
  return element?.closest("[data-community-pane]")?.dataset.communityPane || "details";
}

/** Quita las marcas de una validación anterior del editor de comunidad. */
function clearCommunityValidationMarks() {
  document.querySelectorAll("#community-dialog .community-editor-tab.has-error").forEach((tab) => {
    tab.classList.remove("has-error");
    tab.removeAttribute("aria-invalid");
  });
  communityForm.querySelectorAll("label.field-error").forEach((label) => {
    label.classList.remove("field-error");
    label.querySelectorAll("[aria-invalid='true']").forEach((field) => {
      field.removeAttribute("aria-invalid");
    });
  });
}

/** Control visible y enfocable de un campo (los combos usan un buscador). */
function communityFieldFocusTarget(element) {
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

/**
 * Abre la primera pestaña con error, marca todas las pestañas afectadas y sus
 * campos, enfoca el primer campo inválido y mantiene el resumen habitual.
 */
function revealCommunityValidationProblems(problems) {
  clearCommunityValidationMarks();
  const tabs = [
    ...document.querySelectorAll("#community-dialog .community-editor-tab[data-community-tab]"),
  ];
  const problemsByTab = new Map();
  problems.forEach((problem) => {
    const tab = communityTabForField(problem.element);
    if (!problemsByTab.has(tab)) problemsByTab.set(tab, []);
    problemsByTab.get(tab).push(problem);
  });
  tabs.forEach((tab) => {
    if (!problemsByTab.has(tab.dataset.communityTab)) return;
    tab.classList.add("has-error");
    tab.setAttribute("aria-invalid", "true");
  });
  const firstTab = tabs.find((tab) => problemsByTab.has(tab.dataset.communityTab))?.dataset
    .communityTab;
  if (firstTab) switchCommunityEditorTab(firstTab);

  const marked = new Set();
  problems.forEach(({ element }) => {
    if (!element || marked.has(element)) return;
    marked.add(element);
    const label = element.closest("label");
    if (!label) return;
    label.classList.add("field-error");
    element.setAttribute("aria-invalid", "true");
  });

  const firstProblem = firstTab
    ? problems.find((problem) => communityTabForField(problem.element) === firstTab)
    : problems[0];
  const focusTarget = communityFieldFocusTarget(firstProblem?.element);
  if (focusTarget) focusTarget.focus();
  showValidationErrors(
    problems.map((problem) => problem.message),
    "Revisa los datos de la comunidad",
  );
  const summary = document.querySelector("#validation-dialog");
  if (summary?.open && focusTarget) {
    summary.addEventListener("close", () => focusTarget.focus(), { once: true });
  }
}

/** Lista de inmuebles vinculados dentro del diálogo de EDICIÓN (tab Inmuebles). */
function renderCommunityEditorProperties(c) {
  const commProps = state.properties.filter((p) => p.communityId === c.id);
  const normalizeSearch = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  const query = normalizeSearch(
    document.querySelector("#community-edit-property-search")?.value,
  ).trim();
  const matches = commProps.filter((property) => {
    const owners = propertyOwnerIds(property).map((id) =>
      state.owners.find((owner) => owner.id === id),
    );
    return normalizeSearch(
      [
        property.plot,
        property.address,
        property.cadastralRef,
        ...owners.map(
          (owner) => `${owner?.name || ""} ${owner?.surname || ""} ${owner?.dni || ""}`,
        ),
      ].join(" "),
    ).includes(query);
  });
  const results = document.querySelector("#community-edit-property-results");
  if (results) results.textContent = `${matches.length} de ${commProps.length} inmuebles`;
  const countEl = document.querySelector("#community-edit-property-count");
  if (countEl) countEl.textContent = String(commProps.length);
  const tabEl = document.querySelector("#community-properties-tab");
  if (tabEl) tabEl.textContent = `Inmuebles (${commProps.length})`;

  const listEl = document.querySelector("#community-edit-properties-list");
  if (!listEl) return;
  listEl.replaceChildren();
  const panel = document.querySelector("#community-edit-link-panel");
  if (panel) panel.hidden = true;

  if (commProps.length === 0) {
    const emptyP = document.createElement("p");
    emptyP.className = "form-intro";
    emptyP.textContent =
      "Esta comunidad aún no tiene inmuebles asociados. Puedes crear uno nuevo o asociar existentes.";
    listEl.append(emptyP);
    return;
  }

  if (!matches.length) {
    const empty = document.createElement("p");
    empty.className = "form-intro";
    empty.textContent = "No hay inmuebles que coincidan con la búsqueda.";
    listEl.append(empty);
  }
  matches.forEach((prop) => {
    const card = document.createElement("div");
    card.className = "community-property-card";

    const info = document.createElement("div");
    info.className = "community-property-info";

    const title = document.createElement("span");
    title.className = "community-property-title";
    title.textContent = `${prop.plot || "Inmueble"} (${PROPERTY_TYPE_LABELS[prop.propertyType] || "Unidad"})`;

    const sub = document.createElement("span");
    sub.className = "community-property-sub";
    const propOwners = propertyOwnerIds(prop)
      .map((oid) => state.owners.find((o) => o.id === oid))
      .filter(Boolean)
      .map((o) => `${o.name} ${o.surname}`)
      .join(", ");
    sub.textContent = `Propietario(s): ${propOwners || "Sin propietario"} · ${prop.address || ""}`;
    info.append(title, sub);

    if (communityReadonly) {
      card.append(info);
      listEl.append(card);
      return;
    }

    const actions = document.createElement("div");
    actions.className = "community-property-actions";

    const viewBtn = iconBtn("btn-info", "Ver inmueble", `Ver ${prop.plot}`, ICON_VIEW);
    viewBtn.addEventListener("click", () => {
      openPropertyDetail(prop.id);
    });

    const unlinkBtn = document.createElement("button");
    unlinkBtn.type = "button";
    unlinkBtn.className = "icon-action-btn btn-delete";
    unlinkBtn.title = "Desvincular de esta comunidad";
    unlinkBtn.innerHTML = sanitizeHtml(
      `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"> <line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
    );
    unlinkBtn.addEventListener("click", async () => {
      try {
        await api.updateProperty(prop.id, { ...prop, communityId: "", communityName: "" });
      } catch (error) {
        toast(error.message);
        return;
      }
      await refreshState();
      const comm = state.communities.find((item) => item.id === c.id);
      if (comm) renderCommunityEditorProperties(comm);
      toast(`Inmueble ${prop.plot} desvinculado de la comunidad.`);
    });

    actions.append(viewBtn, unlinkBtn);
    card.append(info, actions);
    listEl.append(card);
  });
}

document.querySelector("#community-edit-property-search")?.addEventListener("input", () => {
  const community = state.communities.find((item) => item.id === editingCommunityId);
  if (community) renderCommunityEditorProperties(community);
});

// --- Tabs del editor de comunidad ---
function switchCommunityStatutesTab(tab) {
  document.querySelectorAll("[data-community-statutes-tab]").forEach((button) => {
    const active = button.dataset.communityStatutesTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll("[data-community-statutes-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.communityStatutesPane !== tab;
  });
}
const communityStatutesTabs = [...document.querySelectorAll("[data-community-statutes-tab]")];
communityStatutesTabs.forEach((button, index) => {
  button.addEventListener("click", () =>
    switchCommunityStatutesTab(button.dataset.communityStatutesTab),
  );
  button.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? communityStatutesTabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + communityStatutesTabs.length) %
            communityStatutesTabs.length;
    communityStatutesTabs[next].click();
    communityStatutesTabs[next].focus();
  });
});
document.querySelectorAll(".community-editor-tab[data-community-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchCommunityEditorTab(btn.dataset.communityTab));
});

// --- Crear nuevo inmueble desde el editor de comunidad ---
const btnEditAddProp = document.querySelector("#btn-community-edit-add-property");
if (btnEditAddProp) {
  btnEditAddProp.addEventListener("click", async () => {
    const communityId = await ensureCommunitySavedForProperties();
    if (!communityId) return;
    // El diálogo de comunidad queda abierto debajo; al guardar el inmueble se refresca el tab
    state.ui.communityEditorPropertyContext = communityId;
    openPropertyEditor(null);
    if (propertyFormSelector()) propertyFormSelector().value = communityId;
  });
}

function propertyFormSelector() {
  return document.querySelector("#property-form")?.elements.communityId;
}

/** Refresca el tab de inmuebles del editor de comunidad tras guardar un inmueble. */
export function refreshCommunityEditorAfterPropertySave() {
  const commId = state.ui.communityEditorPropertyContext;
  if (!commId || !communityDialog.open) return;
  state.ui.communityEditorPropertyContext = null;
  const comm = state.communities.find((item) => item.id === commId);
  if (comm) renderCommunityEditorProperties(comm);
}

// --- Asociar inmueble existente desde el editor de comunidad ---
const btnEditLinkProp = document.querySelector("#btn-community-edit-link-property");
const editLinkPanel = document.querySelector("#community-edit-link-panel");
const editLinkSelect = document.querySelector("#community-edit-link-property-select");
if (editLinkSelect) makeSelectSearchable(editLinkSelect, "Buscar inmueble…");
if (btnEditLinkProp) {
  btnEditLinkProp.addEventListener("click", async () => {
    const communityId = await ensureCommunitySavedForProperties();
    if (!communityId || !editLinkPanel) return;
    const isHidden = editLinkPanel.hidden;
    editLinkPanel.hidden = !isHidden;
    if (isHidden && editLinkSelect) {
      editLinkSelect.replaceChildren();
      const otherProps = state.properties.filter((p) => p.communityId !== communityId);
      if (otherProps.length === 0) {
        editLinkSelect.add(new Option("No hay inmuebles disponibles de otras comunidades", ""));
      } else {
        editLinkSelect.add(new Option("Selecciona un inmueble para reasignar…", ""));
        otherProps.forEach((p) => {
          const currComm = state.communities.find((c) => c.id === p.communityId);
          editLinkSelect.add(
            new Option(
              `${p.plot} · ${p.address} (${currComm ? currComm.name : "Sin comunidad"})`,
              p.id,
            ),
          );
        });
      }
    }
  });
}

const btnEditConfirmLink = document.querySelector("#btn-community-edit-confirm-link");
if (btnEditConfirmLink) {
  btnEditConfirmLink.addEventListener("click", async () => {
    const propId = editLinkSelect?.value;
    if (!propId) {
      toast("Selecciona un inmueble para asociar.");
      return;
    }
    const prop = state.properties.find((p) => p.id === propId);
    const comm = state.communities.find((c) => c.id === editingCommunityId);
    if (prop && comm) {
      try {
        await api.updateProperty(prop.id, {
          ...prop,
          communityId: comm.id,
          communityName: comm.name,
        });
      } catch (error) {
        toast(error.message);
        return;
      }
      await refreshState();
      renderCommunityEditorProperties(comm);
      toast(`Inmueble ${prop.plot} asociado con éxito a ${comm.name}.`);
    }
  });
}

const btnEditCancelLink = document.querySelector("#btn-community-edit-cancel-link");
if (btnEditCancelLink) {
  btnEditCancelLink.addEventListener("click", () => {
    if (editLinkPanel) editLinkPanel.hidden = true;
  });
}

// --- Tab Documentación de la comunidad ---
// Verificación de contacto de la comunidad (mismo diálogo compartido que inquilinos)
const communityContactVerify = {
  phone: { value: "", verified: false },
  email: { value: "", verified: false },
};

function communitySetVerifyStatus(kind, estado, msg) {
  const span = document.querySelector(
    kind === "phone" ? "#community-phone-verify-status" : "#community-email-verify-status",
  );
  if (!span) return;
  span.textContent = msg || "Pendiente de verificación";
  span.dataset.estado = estado;
  span.style.color = estado === "verified" ? "#15803d" : estado === "error" ? "#b91c1c" : "";
}

const verificadorCommunity = crearVerificadorContacto({
  alEstado: (kind, estado, msg) => communitySetVerifyStatus(kind, estado, msg),
  alVerificado: (kind) => {
    communityContactVerify[kind].verified = true;
    communitySetVerifyStatus(
      kind,
      "verified",
      kind === "phone" ? "✓ Teléfono verificado por SMS" : "✓ Correo electrónico verificado",
    );
  },
});

document
  .querySelector("#community-btn-verify-phone")
  ?.addEventListener("click", () =>
    verificadorCommunity.abrir("phone", () => communityForm.elements.phone.value),
  );
document
  .querySelector("#community-btn-verify-email")
  ?.addEventListener("click", () =>
    verificadorCommunity.abrir("email", () => communityForm.elements.email.value),
  );
communityForm.elements.phone?.addEventListener("input", (e) => {
  communityContactVerify.phone.verified = false;
  verificadorCommunity.cambiarValor("phone", e.target.value);
});
communityForm.elements.email?.addEventListener("input", (e) => {
  communityContactVerify.email.verified = false;
  verificadorCommunity.cambiarValor("email", e.target.value);
});

const communityDocumentList = document.querySelector("#community-document-list");
const communityStatutesList = document.querySelector("#community-statutes-list");
const communityDetailDocumentsList = document.querySelector("#community-detail-documents");
const communityDetailStatutesList = document.querySelector("#community-detail-statutes");

function communityFolders(community, category) {
  return (community?.documentFolders || []).filter(
    (folder) => (folder.category || "document") === category,
  );
}

function communityLibraryData(category = "document") {
  const community = state.communities.find((item) => item.id === editingCommunityId);
  return category === "statutes"
    ? { documents: community?.statutes || [], folders: communityFolders(community, "statutes") }
    : {
        documents: community?.documents || [],
        folders: communityFolders(community, "document"),
      };
}

async function refreshCommunityLibraries() {
  await refreshState();
  communityDocumentsLibrary?.refresh();
  communityStatutesLibrary?.refresh();
  communityDetailDocumentsLibrary?.refresh();
  communityDetailStatutesLibrary?.refresh();
}

const communityDocumentsLibrary = communityDocumentList
  ? createDocumentLibrary({
      container: communityDocumentList,
      entityType: "community",
      category: "document",
      getEntityId: () => editingCommunityId,
      getData: () => communityLibraryData("document"),
      settings: () => state.settings,
      countEl: "#community-doc-count",
      canWrite: () =>
        !communityReadonly &&
        !!editingCommunityId &&
        hasPermission("community:manage", editingCommunityId) &&
        hasPermission("document:upload", editingCommunityId),
      canDelete: () =>
        !communityReadonly &&
        !!editingCommunityId &&
        hasPermission("document:delete", editingCommunityId),
      onChange: refreshCommunityLibraries,
      emptyText: "Subí actas, contratos, certificados u otros archivos y organizalos en carpetas.",
    })
  : null;

const communityStatutesLibrary = communityStatutesList
  ? createDocumentLibrary({
      container: communityStatutesList,
      entityType: "community",
      category: "statutes",
      getEntityId: () => editingCommunityId,
      getData: () => communityLibraryData("statutes"),
      settings: () => state.settings,
      countEl: "#community-statutes-count",
      canWrite: () =>
        !communityReadonly &&
        !!editingCommunityId &&
        hasPermission("community:manage", editingCommunityId) &&
        hasPermission("document:upload", editingCommunityId),
      canDelete: () =>
        !communityReadonly &&
        !!editingCommunityId &&
        hasPermission("document:delete", editingCommunityId),
      onChange: refreshCommunityLibraries,
      emptyText:
        "Carga los estatutos de la comunidad en PDF, imagen o Word para que todos los vecinos puedan consultarlos.",
    })
  : null;

const communityDetailDocumentsLibrary = communityDetailDocumentsList
  ? createDocumentLibrary({
      container: communityDetailDocumentsList,
      entityType: "community",
      category: "document",
      getEntityId: () => state.ui.viewingCommunityId,
      getData: () => {
        const community = state.communities.find((item) => item.id === state.ui.viewingCommunityId);
        return {
          documents: community?.documents || [],
          folders: communityFolders(community, "document"),
        };
      },
      settings: () => state.settings,
      countEl: "#community-detail-doc-count",
      canWrite: () => false,
      emptyText: "No hay documentos cargados para esta comunidad.",
    })
  : null;

const communityDetailStatutesLibrary = communityDetailStatutesList
  ? createDocumentLibrary({
      container: communityDetailStatutesList,
      entityType: "community",
      category: "statutes",
      getEntityId: () => state.ui.viewingCommunityId,
      getData: () => {
        const community = state.communities.find((item) => item.id === state.ui.viewingCommunityId);
        return {
          documents: community?.statutes || [],
          folders: communityFolders(community, "statutes"),
        };
      },
      settings: () => state.settings,
      countEl: "#community-detail-statutes-count",
      canWrite: () => false,
      emptyText: "Esta comunidad todavía no publicó sus estatutos.",
    })
  : null;

function syncCommunityLibraries() {
  communityDocumentsLibrary?.setEntity(editingCommunityId);
  communityStatutesLibrary?.setEntity(editingCommunityId);
}

export function closeCommunityEditor() {
  communityDialog.close();
  editingCommunityId = null;
  state.ui.communityEditorPropertyContext = null;
}

export function openCommunityDetail(id, defaultTab = "general") {
  if (!requirePermission("community:read", id)) return;
  const c = state.communities.find((item) => item.id === id);
  if (!c) return;
  state.ui.viewingCommunityId = id;
  switchCommunityDetailTab(defaultTab);

  const communityPropertyIds = new Set(
    state.properties
      .filter((property) => property.communityId === c.id)
      .map((property) => property.id),
  );
  const linkedOwners = state.owners.filter(
    (owner) =>
      owner.communityId === c.id ||
      owner.communityName === c.name ||
      ownerProperties(owner).some((property) => communityPropertyIds.has(property.id)),
  );
  const isOwner = state.activeRole === "owner";

  const detailLogoItem = document.querySelector("#detail-item-logo");
  const detailLogo = document.querySelector("#detail-logo");
  if (detailLogoItem && detailLogo) {
    if (c.logoDataUrl) {
      detailLogo.src = c.logoDataUrl;
      detailLogoItem.hidden = false;
    } else {
      detailLogo.removeAttribute("src");
      detailLogoItem.hidden = true;
    }
  }
  document.querySelector("#detail-name").textContent = c.name || "—";
  document.querySelector("#detail-nif").textContent = c.nif || "—";
  document.querySelector("#detail-phone").textContent = c.phone || "—";
  document.querySelector("#detail-otherPhone").textContent = c.otherPhone || "—";
  document.querySelector("#detail-address").textContent = c.address || "—";
  document.querySelector("#detail-city").textContent = c.city || "—";
  document.querySelector("#detail-province").textContent = c.province || "—";
  document.querySelector("#detail-postalCode").textContent = c.postalCode || "—";
  document.querySelector("#detail-email").textContent = c.email || "—";
  document.querySelector("#detail-notes").innerHTML = c.notes
    ? richTextHtml(c.notes)
    : "Sin observaciones registradas.";
  detailOwnersCount.textContent = `${linkedOwners.length} ${linkedOwners.length === 1 ? "propietario" : "propietarios"}`;

  const census = coefficientCensus(
    state.properties.filter((property) => property.communityId === c.id),
  );
  const censusBadge = document.querySelector("#detail-coefficient-census");
  if (censusBadge) {
    const association = c.legalConfig?.regimen === "asociacion";
    censusBadge.className = `status-badge ${
      census.complete ? "doc-approved" : association ? "doc-none" : "doc-incomplete"
    }`;
    censusBadge.textContent = coefficientCensusText(census, { association });
    censusBadge.title = coefficientCensusDetail(census);
  }

  // Nuevos campos de comunidad (Requisito 1)
  const detailIban = document.querySelector("#detail-iban");
  if (detailIban) detailIban.textContent = c.iban || "—";
  const detailPresident = document.querySelector("#detail-president");
  if (detailPresident) detailPresident.textContent = c.president || "—";
  const detailAdministrator = document.querySelector("#detail-administrator");
  if (detailAdministrator) detailAdministrator.textContent = c.administrator || "—";
  const detailConstYear = document.querySelector("#detail-constitutionYear");
  if (detailConstYear) detailConstYear.textContent = c.constitutionYear || "—";
  const currency = (c.currency || "EUR").toUpperCase();
  const detailCurrency = document.querySelector("#detail-currency");
  if (detailCurrency) detailCurrency.textContent = currency;
  const currencyNote = document.querySelector("#detail-currency-note");
  if (currencyNote) {
    currencyNote.hidden = currency === "EUR";
    currencyNote.textContent =
      currency === "EUR"
        ? ""
        : "Las cuotas se gestionan solo en EUR. Con esta moneda, no se pueden configurar ni emitir recibos.";
  }
  const detailReserve = document.querySelector("#detail-reserveFund");
  if (detailReserve)
    detailReserve.textContent = c.reserveFund
      ? formatCommunityAmount(c.reserveFund, currency)
      : "—";

  // Inmuebles vinculados a la comunidad (1-n) (Requisito 5)
  renderCommunityPropertiesSection(c);
  communityDetailDocumentsLibrary?.refresh();
  communityDetailStatutesLibrary?.refresh();

  // Ocultar datos de contacto y botón de edición en modo propietario
  if (detailItemPhone) detailItemPhone.style.display = isOwner ? "none" : "";
  if (detailItemOtherPhone) detailItemOtherPhone.style.display = isOwner ? "none" : "";
  if (detailItemEmail) detailItemEmail.style.display = isOwner ? "none" : "";
  if (detailEditBtn) detailEditBtn.hidden = true;

  communityDetailDialog.showModal();
  mountFeeShortcut(document.querySelector("#community-detail-fees"), "community", id);
}

/** Tabs de la ficha de lectura de comunidad (misma estructura que la edición). */
function switchCommunityDetailTab(tab) {
  document.querySelectorAll("#detail-dialog [data-cd-tab]").forEach((btn) => {
    const active = btn.dataset.cdTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("#detail-dialog [data-cd-pane]").forEach((pane) => {
    pane.hidden = pane.dataset.cdPane !== tab;
  });
}

// Tabs de la ficha de comunidad (solo lectura)
document.querySelectorAll("#detail-dialog [data-cd-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchCommunityDetailTab(btn.dataset.cdTab));
});

export function renderCommunityPropertiesSection(c) {
  const commProps = state.properties.filter((p) => p.communityId === c.id);
  const propCountEl = document.querySelector("#community-detail-prop-count");
  if (propCountEl) propCountEl.textContent = commProps.length;

  const propListEl = document.querySelector("#community-properties-list");
  if (!propListEl) return;
  propListEl.replaceChildren();

  if (commProps.length === 0) {
    const emptyP = document.createElement("p");
    emptyP.className = "form-intro";
    emptyP.textContent =
      "Esta comunidad aún no tiene inmuebles asociados. Usa «Editar comunidad» para crearlos o asociarlos.";
    propListEl.append(emptyP);
    return;
  }

  commProps.forEach((prop) => {
    const card = document.createElement("div");
    card.className = "community-property-card";

    const info = document.createElement("div");
    info.className = "community-property-info";

    const title = document.createElement("span");
    title.className = "community-property-title";
    title.textContent = `${prop.plot || "Inmueble"} (${PROPERTY_TYPE_LABELS[prop.propertyType] || "Unidad"}) · ${prop.address || ""}`;

    const sub = document.createElement("span");
    sub.className = "community-property-sub";
    const propOwnerIds = propertyOwnerIds(prop);
    const propOwners = state.owners
      .filter((o) => propOwnerIds.includes(o.id))
      .map((o) => `${o.name} ${o.surname}`)
      .join(", ");
    sub.textContent = `Propietario(s): ${propOwners || "Sin propietario"} | Coef: ${prop.participationCoef || "—"}% | Cuota: ${prop.communityFee ? prop.communityFee + " €/mes" : "—"}`;
    info.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "community-property-actions";

    card.append(info);
    propListEl.append(card);
  });
}

export function closeCommunityDetail() {
  communityDetailDialog.close();
  state.ui.viewingCommunityId = null;
}

export function openCommunityDelete(id) {
  if (!requirePermission("community:delete")) return;
  const c = state.communities.find((item) => item.id === id);
  if (!c) return;
  deletingCommunityId = id;
  document.querySelector("#delete-message").textContent =
    `Vas a eliminar “${c.name}”. Esta acción no se puede deshacer.`;
  communityDeleteDialog.showModal();
}

export function validateCommunityFields() {
  const nifInput = communityForm.elements.nif;
  const phoneInput = communityForm.elements.phone;
  const otherPhoneInput = communityForm.elements.otherPhone;
  const emailInput = communityForm.elements.email;
  const postalCodeInput = communityForm.elements.postalCode;

  const nif = normalizeIdentityDocument(nifInput.value);
  const phone = phoneInput.value.trim();
  const otherPhone = otherPhoneInput.value.trim();
  const email = emailInput.value.trim();
  const postalCode = postalCodeInput.value.trim();

  nifInput.value = nif;
  phoneInput.value = phone;
  otherPhoneInput.value = otherPhone;
  emailInput.value = email;

  nifInput.setCustomValidity(
    isValidCommunityNif(nif)
      ? ""
      : "Indicá un identificador español válido (NIF/DNI, NIE o CIF con letra y dígito de control oficiales).",
  );
  phoneInput.setCustomValidity(
    /^\d{9}$/.test(phone) ? "" : "El teléfono principal debe contener 9 dígitos numéricos.",
  );
  otherPhoneInput.setCustomValidity(
    !otherPhone || /^\d{9}$/.test(otherPhone)
      ? ""
      : "El teléfono secundario debe contener 9 dígitos numéricos.",
  );
  emailInput.setCustomValidity(
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? "" : "Introduce una dirección de email válida.",
  );
  postalCodeInput.setCustomValidity(
    /^\d{5}$/.test(postalCode) && isValidPostalCode(postalCode)
      ? ""
      : "El código postal debe contener 5 dígitos y corresponder a un código postal de España.",
  );
  const year = communityForm.elements.constitutionYear;
  year.setCustomValidity(
    !year.value ||
      (/^\d{4}$/.test(year.value) &&
        Number(year.value) >= 1000 &&
        Number(year.value) <= new Date().getFullYear())
      ? ""
      : "Selecciona un año de constitución válido.",
  );
}

communityForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (communityReadonly) return;
  if (
    !requirePermission(
      editingCommunityId ? "community:edit" : "community:create",
      editingCommunityId || "",
    )
  ) {
    return;
  }
  const wasEditing = !!editingCommunityId;
  const savedId = await persistCommunityDraft();
  if (!savedId) return;
  limpiarGuardia(communityForm);
  closeCommunityEditor();
  toast(wasEditing ? "Comunidad actualizada." : "Comunidad creada.");
});

/**
 * Valida y persiste la comunidad del diálogo (creación o edición).
 * Devuelve el id si tuvo éxito; null si hubo errores de validación.
 */
async function persistCommunityDraft() {
  if (communityReadonly) return null;
  clearCommunityValidationMarks();
  validateCommunityFields();

  const citySelect = communityForm.elements.city;
  const provinceSelect = communityForm.elements.province;
  const selectedLocation = getLocationById(citySelect.value);

  const problems = [];
  const addProblem = (message, element) => problems.push({ message, element });
  const existingCommunity = state.communities.find(
    (community) => community.id === editingCommunityId,
  );
  const nextCurrency = communityForm.elements.currency.value.trim().toUpperCase() || "EUR";
  const currentCurrency = String(existingCommunity?.currency || "EUR")
    .trim()
    .toUpperCase();
  if (
    existingCommunity?.hasFinancialActivity &&
    nextCurrency !== "EUR" &&
    nextCurrency !== currentCurrency
  )
    addProblem(
      "Moneda: la comunidad tiene actividad financiera registrada y no admite cambiar a una moneda distinta de EUR.",
      communityForm.elements.currency,
    );
  [...communityForm.elements].forEach((element) => {
    if (element.willValidate && !element.checkValidity()) {
      const detalle = mensajeDeValidez(element);
      addProblem(
        `${fieldLabel(element)}: ${/[.!?]$/.test(detalle) ? detalle : `${detalle}.`}`,
        element,
      );
    }
  });
  if (!selectedLocation) {
    addProblem("Municipio: selecciona un municipio válido del listado.", citySelect);
  } else if (selectedLocation.province !== provinceSelect.value) {
    addProblem("Municipio: debe pertenecer a la provincia seleccionada.", citySelect);
  }
  if (
    state.communities.some(
      (c) =>
        normalizeIdentityDocument(c.nif) ===
          normalizeIdentityDocument(communityForm.elements.nif.value) &&
        c.id !== editingCommunityId,
    )
  ) {
    addProblem("NIF: ya existe una comunidad registrada con ese NIF.", communityForm.elements.nif);
  }

  if (problems.length > 0) {
    revealCommunityValidationProblems(problems);
    return null;
  }

  communityNotes?.sync();
  const data = Object.fromEntries(new FormData(communityForm));
  data.phoneVerified = communityContactVerify.phone.verified;
  data.emailVerified = communityContactVerify.email.verified;
  [
    "name",
    "nif",
    "address",
    "phone",
    "otherPhone",
    "postalCode",
    "email",
    "iban",
    "president",
    "administrator",
    "constitutionYear",
    "reserveFund",
    "currency",
    "adminUserId",
  ].forEach((key) => {
    data[key] = (data[key] || "").trim();
  });
  data.city = selectedLocation.name;
  data.province = provinceSelect.value;
  data.legalConfig = readLegalConfigForm();

  const isEditing = !!editingCommunityId;
  const communityId = editingCommunityId || crypto.randomUUID();
  try {
    if (isEditing) {
      const saved = await api.updateCommunity(communityId, {
        ...data,
        version: Number(communityForm.dataset.editVersion),
      });
      communityForm.dataset.editVersion = saved.version;
    } else {
      const saved = await api.createCommunity({ ...data, id: communityId });
      communityForm.dataset.editVersion = saved.version;
    }
  } catch (error) {
    communityError.textContent = error.message;
    return null;
  }

  await refreshState();
  editingCommunityId = communityId;
  syncCommunityLibraries();
  return communityId;
}

/**
 * Garantiza que la comunidad exista antes de asociar/crear inmuebles desde
 * el diálogo en modo "Nueva comunidad": la guarda automáticamente.
 */
async function ensureCommunitySavedForProperties() {
  if (editingCommunityId) return editingCommunityId;
  const id = await persistCommunityDraft();
  if (id) {
    const saved = state.communities.find((item) => item.id === id);
    renderCommunityEditorProperties(saved);
    syncCommunityLibraries();
    toast("Comunidad guardada. Ahora puedes asociar inmuebles.");
    switchCommunityEditorTab("properties");
  }
  return id;
}

// --- Comunidades ---
const comNifInput = communityForm.elements.nif;
const comPhoneInput = communityForm.elements.phone;
const comOtherPhoneInput = communityForm.elements.otherPhone;

comNifInput.addEventListener("input", () => {
  // Normalizar mientras se escribe evita que el navegador bloquee el envío por
  // el pattern nativo cuando el NIF viene con espacios, guiones o en minúsculas.
  comNifInput.value = normalizeIdentityDocument(comNifInput.value);
  comNifInput.setCustomValidity("");
});
comNifInput.addEventListener("blur", () => {
  comNifInput.value = normalizeIdentityDocument(comNifInput.value);
});

[comPhoneInput, comOtherPhoneInput].forEach((inp) => {
  inp.addEventListener("input", () => {
    inp.value = inp.value.replace(/\D/g, "");
    inp.setCustomValidity("");
  });
});

communityForm.elements.email.addEventListener("input", () => {
  communityForm.elements.email.setCustomValidity("");
});

// La sincronización municipio/provincia/código postal la gestiona
// territory.js (setupTerritory): búsqueda, autocompletado y validación.

communityForm.elements.iban.addEventListener("input", () => {
  maskIbanField(communityForm.elements.iban);
});
const reserveFundInput = communityForm.elements.reserveFund;
reserveFundInput.addEventListener("keydown", (event) => {
  if (["e", "E", "+", "-"].includes(event.key)) event.preventDefault();
});
reserveFundInput.addEventListener("beforeinput", (event) => {
  if (event.data && /[^\d.,]/.test(event.data)) event.preventDefault();
});
reserveFundInput.addEventListener("paste", (event) => {
  event.preventDefault();
  if (communityReadonly) return;
  const value = event.clipboardData.getData("text").trim();
  if (!/^\d{1,12}([.,]\d{1,2})?$/.test(value)) {
    toast("El fondo de reserva solo admite números y hasta dos decimales.");
    return;
  }
  reserveFundInput.value = value.replace(",", ".");
  reserveFundInput.dispatchEvent(new Event("input", { bubbles: true }));
});

document.querySelector("#new-community").addEventListener("click", () => openCommunityEditor());
document
  .querySelector("#close-dialog")
  .addEventListener("click", () =>
    communityReadonly ? closeCommunityEditor() : intentarCerrar(communityForm, communityDialog),
  );
document
  .querySelector("#cancel-dialog")
  .addEventListener("click", () => intentarCerrar(communityForm, communityDialog));

closeDetailDialog.addEventListener("click", closeCommunityDetail);
closeDetailBtn.addEventListener("click", closeCommunityDetail);
detailEditBtn.addEventListener("click", () => {
  const targetId = state.ui.viewingCommunityId;
  closeCommunityDetail();
  if (targetId) openCommunityEditor(targetId);
});

document.querySelector("#confirm-delete").addEventListener("click", async () => {
  if (!requirePermission("community:delete")) {
    communityDeleteDialog.close();
    deletingCommunityId = null;
    return;
  }
  if (state.properties.some((property) => property.communityId === deletingCommunityId)) {
    toast("No se puede eliminar esta comunidad mientras tenga inmuebles asociados.");
    deletingCommunityId = null;
    communityDeleteDialog.close();
    return;
  }
  try {
    await api.deleteCommunity(deletingCommunityId);
  } catch (error) {
    toast(error.message);
    communityDeleteDialog.close();
    deletingCommunityId = null;
    return;
  }
  await refreshState();
  toast("Comunidad eliminada.");
  deletingCommunityId = null;
  communityDeleteDialog.close();
});

// --- Asociación de inmuebles a la comunidad (tab de edición) ---
// (los botones del diálogo de consulta se eliminaron: la vista es solo lectura)
