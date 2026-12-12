import { api } from "../api.js";
import { sanitizeHtml } from "../html.js";
import { state, hasPermission } from "../state.js";
import {
  detectDocumentType,
  isValidIdentityDocument,
  normalizeIdentityDocument,
  toast,
  showValidationErrors,
} from "../utils.js";

const PROFILE_LABELS = {
  propietario: "Propietario",
  inquilino: "Inquilino",
  ambos: "Propietario e inquilino",
};
const DOCUMENT_PLACEHOLDERS = {
  DNI: "12345678Z",
  NIE: "X0000000T",
  CIF: "B12345674",
};
const STATE_LABELS = {
  pending: "Pendiente",
  sending: "Enviando",
  sent: "Enviada",
  used: "Usada",
  expired: "Caducada",
  revoked: "Revocada",
  failed: "Fallida",
};
const STATE_BADGES = {
  pending: "pending",
  sending: "pending",
  sent: "doc-approved",
  used: "member",
  expired: "doc-rejected",
  revoked: "doc-rejected",
  failed: "doc-rejected",
};
const ACTION_LABELS = {
  crear: "Crear",
  vincular: "Vincular",
  omitir: "Omitir",
  error: "Error",
};

// Iconos de las acciones de fila, iguales a los del resto de tablas.
const ICON_EDIT = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg>`;
const ICON_RESEND = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path></svg>`;
const ICON_REVOKE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="m5.6 5.6 12.8 12.8"></path></svg>`;
const ICON_DELETE = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>`;

function iconBtn(className, title, ariaLabel, svg) {
  const btn = element("button", {
    type: "button",
    className: `icon-action-btn ${className}`,
    title,
    "aria-label": ariaLabel,
  });
  btn.innerHTML = sanitizeHtml(svg);
  return btn;
}

const pane = document.querySelector('#administracion [data-users-pane="invitaciones"]');
const tableMount = document.querySelector("#invitations-table");
const errorBox = document.querySelector("#invitations-error");
const searchInput = document.querySelector("#search-invitations");
const stateFilter = document.querySelector("#invitation-state-filter");
const hint = document.querySelector("#invitations-hint");
const propertySearch = document.querySelector("#invitation-property-search");
const invitationDialog = document.querySelector("#invitation-dialog");
const invitationForm = document.querySelector("#invitation-form");
const invitationError = document.querySelector("#invitation-form-error");
const invitationResult = document.querySelector("#invitation-result");
const invitationResultText = document.querySelector("#invitation-result-text");
const importDialog = document.querySelector("#invitation-import-dialog");
const importForm = document.querySelector("#invitation-import-form");
const importError = document.querySelector("#invitation-import-error");
const importSummary = document.querySelector("#invitation-import-summary");
const importSummaryText = document.querySelector("#invitation-import-summary-text");
const importPreview = document.querySelector("#invitation-import-preview");
const importResult = document.querySelector("#invitation-import-result");
const importResultText = document.querySelector("#invitation-import-result-text");
const importReportLink = document.querySelector("#invitation-import-report");
const importConfirm = document.querySelector("#confirm-invitation-import");
const importFile = document.querySelector("#invitation-import-file");
const channelsDialog = document.querySelector("#invitation-channels-dialog");
const channelsForm = document.querySelector("#invitation-channels-form");
const channelsError = document.querySelector("#invitation-channels-error");
const channelsPerson = document.querySelector("#invitation-channels-person");
const channelsHint = document.querySelector("#invitation-channels-edit-hint");

let invitations = [];
let availableChannels = { email: false, sms: false, whatsapp: false };
let previewBatch = null;
let editingInvitation = null;
let bound = false;
let loaded = false;
let usernameSuggestedFor = "";

const text = (value) => String(value ?? "");
const canInviteUi = () => hasPermission("user:invite") || hasPermission("admin:users");

function element(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "className") node.className = value;
    else if (key === "textContent") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of Array.isArray(children) ? children : [children])
    if (child !== undefined && child !== null)
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("es-ES");
}

function badge(stateName) {
  return element("span", {
    className: `status-badge ${STATE_BADGES[stateName] || "pending"}`,
    textContent: STATE_LABELS[stateName] || stateName,
  });
}

function visibleInvitations() {
  const term = searchInput.value.trim().toLowerCase();
  const status = stateFilter.value;
  return invitations.filter((item) => {
    if (status && item.state !== status) return false;
    if (!term) return true;
    return [item.nombre, item.usuario, item.email, item.comunidad, item.inmueble].some((value) =>
      text(value).toLowerCase().includes(term),
    );
  });
}

function renderTable() {
  if (!tableMount) return;
  const rows = visibleInvitations();
  tableMount.replaceChildren();
  if (!rows.length) {
    tableMount.append(
      element("div", { className: "empty-state" }, [
        element("h2", { textContent: "No hay invitaciones" }),
        element("p", {
          textContent: loaded
            ? "Crea una invitación individual o importa un archivo CSV/XLSX."
            : "Cargando invitaciones…",
        }),
      ]),
    );
    return;
  }
  const table = element("table", { className: "data-table" });
  const head = element("thead");
  head.append(
    element("tr", {}, [
      element("th", { textContent: "Persona" }),
      element("th", { textContent: "Perfil" }),
      element("th", { textContent: "Comunidad / inmueble" }),
      element("th", { textContent: "Estado" }),
      element("th", { textContent: "Caduca" }),
      element("th", { textContent: "Acciones" }),
    ]),
  );
  const body = element("tbody");
  for (const item of rows) {
    const person = element("td", {}, [
      element("span", { className: "community-name", textContent: item.nombre || "—" }),
      element("span", {
        className: "community-notes",
        textContent: [item.usuario, item.email].filter(Boolean).join(" · "),
      }),
    ]);
    const place = element("td", {}, [
      element("span", { textContent: item.comunidad || "—" }),
      element("span", { className: "community-notes", textContent: item.inmueble || "" }),
    ]);
    const actions = element("div", { className: "row-actions" });
    const personLabel = item.nombre || item.email || item.usuario || "";
    if (["pending", "sending", "sent", "expired", "failed"].includes(item.state)) {
      const edit = iconBtn(
        "btn-edit",
        "Editar envío",
        `Editar el envío de ${personLabel}`,
        ICON_EDIT,
      );
      edit.addEventListener("click", () => openChannelsDialog(item));
      const resend = iconBtn(
        "btn-info",
        "Reenviar",
        `Reenviar la invitación a ${personLabel}`,
        ICON_RESEND,
      );
      resend.addEventListener("click", () => resendInvitation(item));
      actions.append(edit, resend);
    }
    if (["pending", "sending", "sent", "failed"].includes(item.state)) {
      const revoke = iconBtn(
        "btn-delete",
        "Revocar",
        `Revocar la invitación de ${personLabel}`,
        ICON_REVOKE,
      );
      revoke.addEventListener("click", () => revokeInvitation(item));
      actions.append(revoke);
    }
    const remove = iconBtn(
      "btn-delete",
      "Eliminar invitación",
      `Eliminar la invitación de ${personLabel}`,
      ICON_DELETE,
    );
    remove.addEventListener("click", () => deleteInvitation(item));
    actions.append(remove);
    if (item.error)
      actions.append(
        element("span", {
          className: "community-notes",
          textContent: item.error,
          title: item.error,
        }),
      );
    body.append(
      element("tr", {}, [
        person,
        element("td", { textContent: PROFILE_LABELS[item.perfil] || item.perfil || "—" }),
        place,
        element("td", {}, [badge(item.state)]),
        element("td", { textContent: formatDate(item.expiresAt) }),
        element("td", {}, [actions]),
      ]),
    );
  }
  table.append(head, body);
  tableMount.append(table);
}

async function refreshInvitations({ silent = false } = {}) {
  if (!canInviteUi()) return;
  try {
    const result = await api.invitations();
    invitations = Array.isArray(result.invitations) ? result.invitations : [];
    availableChannels = result.canales || availableChannels;
    loaded = true;
    errorBox.textContent = "";
    renderTable();
    renderChannelsHint();
    syncChannelCheckboxes();
  } catch (error) {
    loaded = true;
    errorBox.textContent = error.message;
    if (!silent) showValidationErrors([error.message], "No se pudieron cargar las invitaciones");
  }
}

function renderExpiryHint() {
  const target = document.querySelector("#invitation-expiry-hint");
  if (!target) return;
  const hours = Number(state.settings?.invitacionExpiraHoras) || 72;
  const support = [state.settings?.emailContacto, state.settings?.telefonoContacto]
    .filter(Boolean)
    .join(" · ");
  target.textContent = `La activación siempre exige verificar el email. El enlace no se muestra: se envía por los canales elegidos. La invitación caduca en ${hours} horas desde su creación.${
    support ? ` Soporte: ${support}.` : ""
  }`;
}

function renderChannelsHint() {
  if (!hint) return;
  const disabled = [
    availableChannels.sms ? "" : "SMS",
    availableChannels.whatsapp ? "" : "WhatsApp",
  ].filter(Boolean);
  hint.textContent = availableChannels.email
    ? `Canales habilitados: email${availableChannels.sms ? ", SMS" : ""}${
        availableChannels.whatsapp ? ", WhatsApp" : ""
      }.${disabled.length ? ` ${disabled.join(" y ")} no está${disabled.length > 1 ? "n" : ""} configurado${disabled.length > 1 ? "s" : ""} en Proveedores de comunicación.` : ""} La activación siempre exige verificar el email.`
    : "El envío de email no está habilitado en Proveedores de comunicación: no se pueden crear invitaciones porque la activación exige verificar el email.";
}

function filterPropertyOptions() {
  const select = invitationForm?.elements.propertyIds;
  if (!select || !propertySearch) return;
  const term = propertySearch.value.trim().toLocaleLowerCase("es");
  for (const option of select.options)
    option.hidden =
      Boolean(term) &&
      !option.selected &&
      !option.textContent.toLocaleLowerCase("es").includes(term);
}

function propertyOptions() {
  const select = invitationForm?.elements.propertyIds;
  if (!select) return;
  const selected = new Set([...select.selectedOptions].map((option) => option.value));
  select.replaceChildren();
  const communities = new Map(state.communities.map((community) => [community.id, community.name]));
  const properties = state.properties
    .filter((property) => hasPermission("property:read", property.id))
    .sort((a, b) => {
      const communityA = text(communities.get(a.communityId) || a.communityName);
      const communityB = text(communities.get(b.communityId) || b.communityName);
      return (
        communityA.localeCompare(communityB, "es") ||
        text(a.plot || a.address).localeCompare(text(b.plot || b.address), "es")
      );
    });
  for (const property of properties) {
    const community =
      communities.get(property.communityId) || property.communityName || "Sin comunidad";
    const label = `${community} · ${property.plot || property.address || property.id}`;
    const option = new Option(label, property.id);
    option.selected = selected.has(property.id);
    select.add(option);
  }
  select.size = Math.min(8, Math.max(3, properties.length || 3));
  filterPropertyOptions();
}

function syncContractFields() {
  if (!invitationForm) return;
  const existing = invitationForm.elements.modo?.value === "existente";
  document.querySelector("#invitation-contract-fields").hidden =
    existing || invitationForm.elements.perfil.value === "propietario";
}

function fillFichaOptions() {
  if (!invitationForm) return;
  const fill = (select, rows, emptyLabel) => {
    if (!select) return;
    const current = select.value;
    select.replaceChildren(new Option(emptyLabel, ""));
    for (const row of rows) {
      const name = `${row.name || ""} ${row.surname || ""}`.trim();
      const document = row.dni || row.documentId || "";
      select.add(new Option([name, document].filter(Boolean).join(" · ") || row.id, row.id));
    }
    if ([...select.options].some((option) => option.value === current)) select.value = current;
  };
  fill(
    invitationForm.elements.ownerId,
    state.owners.filter((owner) => !owner.userId && hasPermission("owner:read", owner.id)),
    "Sin ficha de propietario",
  );
  fill(
    invitationForm.elements.tenantId,
    state.tenants.filter((tenant) => !tenant.userId && hasPermission("tenant:read", tenant.id)),
    "Sin ficha de inquilino",
  );
}

function applyFichaSelection() {
  if (!invitationForm || invitationForm.elements.modo.value !== "existente") return;
  const owner = state.owners.find((item) => item.id === invitationForm.elements.ownerId.value);
  const tenant = state.tenants.find((item) => item.id === invitationForm.elements.tenantId.value);
  if (!owner && !tenant) return;
  const source = owner || tenant;
  const other = owner && tenant ? tenant : null;
  const pick = (key) => source[key] || other?.[key] || "";
  invitationForm.elements.perfil.value =
    owner && tenant ? "ambos" : owner ? "propietario" : "inquilino";
  fillPersonFields({
    persona: {
      nombre: pick("name"),
      apellido: pick("surname"),
      documentType: pick("documentType"),
      documento: pick("dni") || pick("documentId"),
      email: pick("email"),
      telefono: pick("phone"),
      direccion: pick("address"),
      localidad: pick("city"),
      provincia: pick("province"),
      codigoPostal: pick("postalCode"),
    },
  });
  syncContractFields();
}

function syncInvitationMode() {
  if (!invitationForm) return;
  const existing = invitationForm.elements.modo.value === "existente";
  document.querySelector("#invitation-existing-fields").hidden = !existing;
  document.querySelector("#invitation-property-field").hidden = existing;
  syncContractFields();
  if (existing) applyFichaSelection();
}

function syncChannelCheckboxes() {
  if (!invitationForm) return;
  const labels = { email: "Email", sms: "SMS", whatsapp: "WhatsApp" };
  for (const [name, channel] of [
    ["canalEmail", "email"],
    ["canalSms", "sms"],
    ["canalWhatsapp", "whatsapp"],
  ]) {
    const input = invitationForm.elements[name];
    input.disabled = !availableChannels[channel];
    if (input.disabled) input.checked = false;
    if (input.disabled)
      input.title = `${labels[channel]} no está habilitado en Proveedores de comunicación.`;
    else input.removeAttribute("title");
  }
  if (availableChannels.email) invitationForm.elements.canalEmail.checked = true;
  const status = document.querySelector("#invitation-channels-status");
  if (status) {
    status.hidden = availableChannels.email;
    status.textContent = availableChannels.email
      ? ""
      : "El envío de email no está habilitado en Proveedores de comunicación. Habilitalo para crear invitaciones: la activación siempre exige verificar el email.";
  }
  syncPhoneRequirement();
  const submit = document.querySelector("#invitation-submit");
  if (submit && !invitationResult.hidden) return;
  if (submit) submit.disabled = !availableChannels.email;
}

// "Solicitar teléfono" pide el móvil al activar. La verificación por SMS es un
// requisito aparte y solo se ofrece si el envío de SMS está habilitado.
function syncPhoneRequirement() {
  if (!invitationForm) return;
  const request = invitationForm.elements.requiereTelefono;
  const verify = invitationForm.elements.requiereVerificacionTelefono;
  if (!request || !verify) return;
  verify.disabled = !availableChannels.sms;
  if (verify.disabled) verify.checked = false;
  if (verify.checked) request.checked = true;
  const hint = document.querySelector("#invitation-phone-requirement-hint");
  if (hint)
    hint.textContent = request.checked
      ? "La persona debe completar su teléfono móvil al activar la cuenta."
      : "Opcional: el teléfono no se exige al activar la cuenta.";
  const verifyHint = document.querySelector("#invitation-phone-verify-hint");
  if (verifyHint)
    verifyHint.textContent = !availableChannels.sms
      ? "No disponible: el envío de SMS no está habilitado."
      : verify.checked
        ? "Obligatorio: la persona verifica el teléfono con un código por SMS."
        : "La persona confirma ese teléfono con un código por SMS al activar.";
  syncRequiredFields();
}

// Los requisitos de activación también deciden qué datos son obligatorios en la ficha.
function syncRequiredFields() {
  if (!invitationForm) return;
  // Un requisito marcado lo completa la persona al activar: no se exige acá.
  // Si está desmarcado, nadie más lo completa y sí se exige en el formulario.
  const requirePhoneForUser = Boolean(invitationForm.elements.requiereTelefono?.checked);
  const required = {
    telefono: Boolean(
      !requirePhoneForUser &&
      (invitationForm.elements.canalSms?.checked || invitationForm.elements.canalWhatsapp?.checked),
    ),
    documento: Boolean(
      invitationForm.elements.requiereDocumento &&
      !invitationForm.elements.requiereDocumento.checked,
    ),
    direccion: Boolean(
      invitationForm.elements.requiereDireccion &&
      !invitationForm.elements.requiereDireccion.checked,
    ),
    localidad: Boolean(
      invitationForm.elements.requiereLocalidad &&
      !invitationForm.elements.requiereLocalidad.checked,
    ),
  };
  for (const [field, isRequired] of Object.entries(required)) {
    const input = invitationForm.elements[field];
    if (input) input.required = isRequired;
    const mark = invitationForm.querySelector(`[data-invitation-required="${field}"]`);
    if (mark) mark.hidden = !isRequired;
  }
  const addressHint = document.querySelector("#invitation-address-requirement-hint");
  if (addressHint)
    addressHint.textContent = required.direccion
      ? "Obligatoria para vos: no se pide al activar la cuenta."
      : "La persona la completa al activar su cuenta. Podés dejarla vacía.";
  const localityHint = document.querySelector("#invitation-locality-requirement-hint");
  if (localityHint)
    localityHint.textContent = required.localidad
      ? "Obligatoria para vos: no se pide al activar la cuenta."
      : "La persona la completa al activar su cuenta. Podés dejarla vacía.";
  const phoneHint = document.querySelector("#invitation-phone-requirement-hint");
  if (phoneHint) {
    const requirePhoneForUser = Boolean(invitationForm.elements.requiereTelefono?.checked);
    const phoneRequiredForAdmin = Boolean(
      !requirePhoneForUser &&
      (invitationForm.elements.canalSms?.checked || invitationForm.elements.canalWhatsapp?.checked),
    );
    phoneHint.textContent = requirePhoneForUser
      ? "La persona debe completar su teléfono móvil al activar la cuenta."
      : phoneRequiredForAdmin
        ? "Obligatorio para vos: se necesita para enviar SMS/WhatsApp."
        : "Opcional: el teléfono no se exige al activar la cuenta.";
  }
}

function syncDocumentType() {
  if (!invitationForm) return;
  const type = invitationForm.elements.documentType?.value || "DNI";
  const input = invitationForm.elements.documento;
  if (!input) return;
  input.placeholder = DOCUMENT_PLACEHOLDERS[type] || "DNI, NIE o CIF";
  input.title = `${type} español.`;
}

function fillPersonFields(prefill = {}) {
  if (!invitationForm) return;
  const persona = prefill.persona || prefill;
  for (const [field, value] of Object.entries({
    nombre: persona.nombre,
    apellido: persona.apellido,
    documentType: persona.documentType,
    documento: persona.documento,
    email: persona.email,
    telefono: persona.telefono,
    direccion: persona.direccion,
    localidad: persona.localidad,
    provincia: persona.provincia,
    codigoPostal: persona.codigoPostal,
    usuario: persona.usuario,
  }))
    if (value !== undefined && invitationForm.elements[field])
      invitationForm.elements[field].value = value;
  if (!persona.documentType && persona.documento)
    invitationForm.elements.documentType.value = detectDocumentType(persona.documento);
  syncDocumentType();
  if (prefill.perfil) invitationForm.elements.perfil.value = prefill.perfil;
  if (Array.isArray(prefill.propertyIds) && prefill.propertyIds.length) {
    const select = invitationForm.elements.propertyIds;
    for (const option of select.options)
      option.selected = prefill.propertyIds.includes(option.value);
  }
}

async function openInvitationDialog(prefill = {}) {
  if (!canInviteUi()) {
    toast("No tienes permiso para invitar propietarios o inquilinos.", "warning");
    return;
  }
  if (invitationDialog?.open) return;
  // Los canales disponibles dependen de Proveedores de comunicación: se
  // consultan al abrir para no ofrecer un canal recién deshabilitado.
  await refreshInvitations({ silent: true });
  invitationForm.reset();
  invitationError.textContent = "";
  invitationResult.hidden = true;
  usernameSuggestedFor = "";
  const submit = document.querySelector("#invitation-submit");
  submit.disabled = false;
  submit.textContent = "Crear y enviar invitación";
  if (propertySearch) propertySearch.value = "";
  propertyOptions();
  fillFichaOptions();
  fillPersonFields(prefill);
  syncContractFields();
  syncInvitationMode();
  syncChannelCheckboxes();
  renderChannelsHint();
  renderExpiryHint();
  invitationDialog.showModal();
  invitationForm.querySelector(".invitation-form-grid").scrollTop = 0;
}

function closeInvitationDialog() {
  invitationDialog.close();
}

function currentChannels() {
  return [...invitationForm.querySelectorAll('input[name^="canal"]:checked')].map(
    (input) => input.value,
  );
}

function payloadFromForm() {
  const form = invitationForm;
  const modo = form.elements.modo.value;
  return {
    modo,
    ...(modo === "existente"
      ? {
          ownerId: form.elements.ownerId.value,
          tenantId: form.elements.tenantId.value,
        }
      : {}),
    perfil: form.elements.perfil.value,
    propertyIds: [...form.elements.propertyIds.selectedOptions].map((option) => option.value),
    persona: {
      nombre: form.elements.nombre.value,
      apellido: form.elements.apellido.value,
      documentType: form.elements.documentType.value,
      documento: normalizeIdentityDocument(form.elements.documento.value),
      email: form.elements.email.value,
      telefono: form.elements.telefono.value,
      direccion: form.elements.direccion.value,
      localidad: form.elements.localidad.value,
      provincia: form.elements.provincia.value,
      codigoPostal: form.elements.codigoPostal.value,
      usuario: form.elements.usuario.value.trim(),
    },
    canales: currentChannels(),
    requisitos: {
      documento: form.elements.requiereDocumento.checked,
      telefono: form.elements.requiereTelefono.checked,
      verificacionTelefono: form.elements.requiereVerificacionTelefono.checked,
      direccion: form.elements.requiereDireccion.checked,
      localidad: form.elements.requiereLocalidad.checked,
      privacidad: form.elements.requierePrivacidad.checked,
    },
    contrato: {
      contractStart: form.elements.contratoInicio?.value || "",
      contractEnd: form.elements.contratoFin?.value || "",
    },
  };
}

async function suggestUsernameForEmail() {
  const form = invitationForm;
  const email = form.elements.email.value.trim();
  const username = form.elements.usuario;
  if (!email || username.value.trim() || usernameSuggestedFor === email) return;
  try {
    const result = await api.invitations(
      `/username?email=${encodeURIComponent(email)}&nombre=${encodeURIComponent(
        form.elements.nombre.value,
      )}&apellido=${encodeURIComponent(form.elements.apellido.value)}`,
    );
    if (!username.value.trim()) {
      username.value = result.usuario;
      usernameSuggestedFor = email;
    }
  } catch {
    // El backend vuelve a generarlo al crear: no bloquea el alta.
  }
}

async function submitInvitation(event) {
  event.preventDefault();
  invitationError.textContent = "";
  const payload = payloadFromForm();
  if (payload.modo === "existente" && !payload.ownerId && !payload.tenantId) {
    invitationError.textContent = "Selecciona al menos una ficha existente.";
    return;
  }
  if (payload.modo === "crear" && !payload.propertyIds.length) {
    invitationError.textContent = "Selecciona al menos un inmueble.";
    return;
  }
  if (
    payload.modo === "crear" &&
    payload.perfil !== "propietario" &&
    payload.propertyIds.length > 1
  ) {
    invitationError.textContent = "Un inquilino vive en un solo inmueble. Selecciona uno solo.";
    return;
  }
  if (!payload.canales.length) {
    invitationError.textContent = "Selecciona al menos un canal de envío.";
    return;
  }
  // El documento solo es obligatorio acá si la persona no lo completa al activar.
  if (!payload.persona.documento && !invitationForm.elements.requiereDocumento?.checked) {
    invitationError.textContent = "El documento de identidad es obligatorio.";
    return;
  }
  if (
    payload.persona.documento &&
    !isValidIdentityDocument(payload.persona.documento, payload.persona.documentType)
  ) {
    invitationError.textContent = `El ${payload.persona.documentType} "${payload.persona.documento}" no es válido según el algoritmo oficial de España.`;
    return;
  }
  const submit = document.querySelector("#invitation-submit");
  submit.disabled = true;
  submit.textContent = "Creando…";
  try {
    const result = await api.invitations("", "POST", payload);
    if (result.actualizado) {
      toast("Datos actualizados en la cuenta existente.");
      invitationResult.hidden = false;
      invitationResultText.textContent = result.mensaje;
      await refreshInvitations({ silent: true });
      return;
    }
    toast("Invitación creada. El envío queda en cola.");
    invitationResult.hidden = false;
    invitationResultText.textContent = `Invitación para ${
      result.invitation.nombre || result.invitation.email
    } · ${STATE_LABELS[result.invitation.state] || result.invitation.state}. Caduca el ${formatDate(
      result.invitation.expiresAt,
    )}.`;
    await refreshInvitations({ silent: true });
  } catch (error) {
    invitationError.textContent = error.message;
    submit.disabled = false;
  } finally {
    submit.textContent = "Crear y enviar invitación";
  }
}

function openChannelsDialog(item) {
  if (!canInviteUi() || channelsDialog?.open) return;
  editingInvitation = item;
  channelsForm.reset();
  channelsError.textContent = "";
  channelsPerson.textContent = `Invitación para ${item.nombre || item.email}${
    item.usuario ? ` (${item.usuario})` : ""
  }.`;
  const selected = new Set(item.channels || []);
  for (const [name, channel] of [
    ["canalEmail", "email"],
    ["canalSms", "sms"],
    ["canalWhatsapp", "whatsapp"],
  ]) {
    const input = channelsForm.elements[name];
    input.disabled = channel === "email" || !availableChannels[channel];
    input.checked = channel === "email" ? true : selected.has(channel) && !input.disabled;
  }
  channelsHint.textContent = availableChannels.sms
    ? "SMS y WhatsApp se envían al teléfono de la invitación."
    : "SMS y WhatsApp no están habilitados en Proveedores de comunicación.";
  const submit = document.querySelector("#invitation-channels-submit");
  if (submit) {
    submit.disabled = false;
    submit.textContent = "Guardar y reenviar";
  }
  channelsDialog.showModal();
}

async function submitChannels(event) {
  event.preventDefault();
  if (!editingInvitation) return;
  channelsError.textContent = "";
  const canales = [...channelsForm.querySelectorAll('input[name^="canal"]:checked')].map(
    (input) => input.value,
  );
  if (!canales.length) {
    channelsError.textContent = "Seleccioná al menos un canal de envío.";
    return;
  }
  const submit = document.querySelector("#invitation-channels-submit");
  submit.disabled = true;
  submit.textContent = "Guardando…";
  try {
    await api.invitations(`/${encodeURIComponent(editingInvitation.id)}/resend`, "POST", {
      canales,
    });
    toast("Invitación actualizada. Se envió un enlace nuevo por los canales elegidos.");
    channelsDialog.close();
    editingInvitation = null;
    await refreshInvitations({ silent: true });
  } catch (error) {
    channelsError.textContent = error.message;
    submit.disabled = false;
  } finally {
    submit.textContent = "Guardar y reenviar";
  }
}

async function resendInvitation(item) {
  if (!window.confirm(`¿Reenviar la invitación a ${item.email || item.nombre}?`)) return;
  try {
    await api.invitations(`/${encodeURIComponent(item.id)}/resend`, "POST", {});
    toast("Invitación reenviada. El enlace anterior quedó revocado.");
    await refreshInvitations({ silent: true });
  } catch (error) {
    showValidationErrors([error.message], "No se pudo reenviar la invitación");
  }
}

async function revokeInvitation(item) {
  if (!window.confirm(`¿Revocar la invitación de ${item.nombre || item.email}?`)) return;
  try {
    await api.invitations(`/${encodeURIComponent(item.id)}/revoke`, "POST", {});
    toast("Invitación revocada.");
    await refreshInvitations({ silent: true });
  } catch (error) {
    showValidationErrors([error.message], "No se pudo revocar la invitación");
  }
}

async function deleteInvitation(item) {
  if (
    !window.confirm(
      `¿Eliminar la invitación de ${item.nombre || item.email}? Esta acción no se puede deshacer.`,
    )
  )
    return;
  try {
    await api.invitations(`/${encodeURIComponent(item.id)}`, "DELETE");
    toast("Invitación eliminada.");
    await refreshInvitations({ silent: true });
  } catch (error) {
    showValidationErrors([error.message], "No se pudo eliminar la invitación");
  }
}

function resetImportPreview() {
  previewBatch = null;
  importConfirm.disabled = true;
  importSummary.hidden = true;
  importPreview.hidden = true;
  importPreview.replaceChildren();
  importResult.hidden = true;
  importResultText.textContent = "";
  importReportLink.hidden = true;
  importReportLink.removeAttribute("href");
  importError.textContent = "";
}

function openImportDialog() {
  if (!canInviteUi()) {
    toast("No tienes permiso para importar invitaciones.", "warning");
    return;
  }
  if (importDialog?.open) return;
  importForm.reset();
  resetImportPreview();
  importDialog.showModal();
}

function renderImportPreview(result) {
  previewBatch = result.batchId;
  importSummary.hidden = false;
  importSummaryText.textContent = `${result.summary.total} fichas: ${result.summary.aCrear} por crear, ${result.summary.aVincular} por vincular o actualizar, ${result.summary.omitidas} omitidas y ${result.summary.conErrores} con errores. Las filas con errores no se crearán.`;
  importPreview.hidden = false;
  importPreview.replaceChildren();
  const table = element("table", { className: "data-table" });
  const head = element("thead");
  head.append(
    element("tr", {}, [
      element("th", { textContent: "Fila" }),
      element("th", { textContent: "Persona" }),
      element("th", { textContent: "Email" }),
      element("th", { textContent: "Perfil" }),
      element("th", { textContent: "Inmueble" }),
      element("th", { textContent: "Acción" }),
    ]),
  );
  const body = element("tbody");
  for (const row of result.rows) {
    const detail = [...(row.errors || []), ...(row.warnings || [])].join(" · ");
    body.append(
      element("tr", {}, [
        element("td", { textContent: String(row.line) }),
        element("td", { textContent: `${row.nombre || ""} ${row.apellido || ""}`.trim() || "—" }),
        element("td", { textContent: row.email || "—" }),
        element("td", { textContent: PROFILE_LABELS[row.perfil] || row.perfil || "—" }),
        element("td", { textContent: row.inmueble || "—" }),
        element("td", {}, [
          element("span", {
            className: `status-badge ${
              row.accion === "error"
                ? "doc-rejected"
                : row.accion === "omitir"
                  ? "pending"
                  : row.accion === "vincular"
                    ? "member"
                    : "doc-approved"
            }`,
            textContent: ACTION_LABELS[row.accion] || row.accion,
          }),
          detail
            ? element("span", {
                className: "community-notes",
                textContent: detail,
                title: detail,
              })
            : row.detalle
              ? element("span", { className: "community-notes", textContent: row.detalle })
              : "",
        ]),
      ]),
    );
  }
  table.append(head, body);
  importPreview.append(table);
  importConfirm.disabled = result.summary.validas === 0;
}

async function previewImport() {
  importError.textContent = "";
  importResult.hidden = true;
  const file = importFile.files?.[0];
  if (!file) {
    importError.textContent = "Selecciona un archivo CSV o XLSX.";
    return;
  }
  const button = document.querySelector("#preview-invitation-import");
  button.disabled = true;
  button.textContent = "Analizando…";
  try {
    const formData = new FormData();
    formData.append("archivo", file);
    const result = await api.invitations("/bulk/preview", "POST", formData);
    renderImportPreview(result);
  } catch (error) {
    importError.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Analizar archivo";
  }
}

async function confirmImport() {
  if (!previewBatch) return;
  if (
    !window.confirm(
      "¿Crear las invitaciones de las filas válidas? Esta acción no se puede deshacer.",
    )
  )
    return;
  importError.textContent = "";
  const button = importConfirm;
  button.disabled = true;
  button.textContent = "Creando…";
  try {
    const result = await api.invitations("/bulk/commit", "POST", { batchId: previewBatch });
    importResult.hidden = false;
    importResultText.textContent = `${result.summary.creadas} invitaciones creadas, ${result.summary.actualizadas} cuentas actualizadas, ${result.summary.fallidas} con error y ${result.summary.omitidas} omitidas.`;
    const failed = result.results.filter((row) => row.estado === "error");
    if (failed.length) {
      importResultText.textContent += ` Revisa: ${failed
        .map((row) => `fila ${row.line}: ${row.mensaje}`)
        .join("; ")}`;
    }
    importReportLink.href = `/api/invitations/bulk/${encodeURIComponent(previewBatch)}/report`;
    importReportLink.hidden = false;
    previewBatch = null;
    importConfirm.disabled = true;
    await refreshInvitations({ silent: true });
  } catch (error) {
    importError.textContent = error.message;
    importConfirm.disabled = false;
  } finally {
    button.textContent = "Confirmar invitaciones";
  }
}

function prefillFromForm(kind) {
  const form = document.querySelector(kind === "owner" ? "#owner-form" : "#tenant-form");
  if (!form) return {};
  const value = (name) => form.elements[name]?.value || "";
  return {
    perfil: kind === "owner" ? "propietario" : "inquilino",
    persona: {
      nombre: value("name"),
      apellido: value("surname"),
      documentType: value("documentType"),
      documento: value(kind === "owner" ? "dni" : "documentId"),
      email: value("email"),
      telefono: value("phone"),
      direccion: value("address"),
      localidad: value("city"),
      provincia: value("province"),
      codigoPostal: value("postalCode"),
    },
  };
}

export function refreshInvitationEntryPoints() {
  // Owner/tenant invite buttons removed per UI simplification
}

function bindOnce() {
  if (bound) return;
  bound = true;
  document
    .querySelector("#new-invitation")
    ?.addEventListener("click", () => openInvitationDialog());
  document.querySelector("#import-invitations")?.addEventListener("click", openImportDialog);
  document
    .querySelector("#reload-invitations")
    ?.addEventListener("click", () => refreshInvitations());
  searchInput?.addEventListener("input", renderTable);
  stateFilter?.addEventListener("change", renderTable);
  document
    .querySelector("#close-invitation-dialog")
    ?.addEventListener("click", closeInvitationDialog);
  document
    .querySelector("#cancel-invitation-dialog")
    ?.addEventListener("click", closeInvitationDialog);
  document
    .querySelector("#close-invitation-channels")
    ?.addEventListener("click", () => channelsDialog.close());
  document
    .querySelector("#cancel-invitation-channels")
    ?.addEventListener("click", () => channelsDialog.close());
  channelsForm?.addEventListener("submit", submitChannels);
  invitationForm?.addEventListener("submit", submitInvitation);
  invitationForm?.elements.modo?.addEventListener("change", syncInvitationMode);
  invitationForm?.elements.ownerId?.addEventListener("change", applyFichaSelection);
  invitationForm?.elements.tenantId?.addEventListener("change", applyFichaSelection);
  invitationForm?.elements.perfil?.addEventListener("change", syncContractFields);
  invitationForm?.elements.email?.addEventListener("blur", () => void suggestUsernameForEmail());
  invitationForm?.elements.documentType?.addEventListener("change", syncDocumentType);
  invitationForm?.elements.documento?.addEventListener("blur", (event) => {
    event.target.value = normalizeIdentityDocument(event.target.value);
  });
  invitationForm?.elements.canalSms?.addEventListener("change", syncPhoneRequirement);
  invitationForm?.elements.canalWhatsapp?.addEventListener("change", syncPhoneRequirement);
  invitationForm?.elements.requiereDocumento?.addEventListener("change", syncRequiredFields);
  invitationForm?.elements.requiereDireccion?.addEventListener("change", syncRequiredFields);
  invitationForm?.elements.requiereLocalidad?.addEventListener("change", syncRequiredFields);
  propertySearch?.addEventListener("input", filterPropertyOptions);
  invitationForm?.elements.requiereTelefono?.addEventListener("change", (event) => {
    if (!event.target.checked) invitationForm.elements.requiereVerificacionTelefono.checked = false;
    syncPhoneRequirement();
  });
  invitationForm?.elements.requiereVerificacionTelefono?.addEventListener("change", () => {
    syncPhoneRequirement();
  });
  document
    .querySelector("#close-invitation-import")
    ?.addEventListener("click", () => importDialog.close());
  document
    .querySelector("#cancel-invitation-import")
    ?.addEventListener("click", () => importDialog.close());
  document.querySelector("#preview-invitation-import")?.addEventListener("click", previewImport);
  importConfirm?.addEventListener("click", confirmImport);
  importFile?.addEventListener("change", resetImportPreview);
  importForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    void previewImport();
  });
}

export function renderInvitations() {
  if (!canInviteUi()) return;
  bindOnce();
  refreshInvitationEntryPoints();
  if (!pane) return;
  renderTable();
  // Cada apertura de la pestaña refresca la lista y los canales habilitados.
  void refreshInvitations({ silent: true });
}
