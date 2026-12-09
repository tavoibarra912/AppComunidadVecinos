import { api } from "../api.js";
import { state, ROLE_LABELS, hasPermission, getCurrentUser } from "../state.js";
import { toast } from "../utils.js";
import { accountView } from "../account-view.js";
import { navigateToSection } from "./navigation.js";
import { openOwnerDetail } from "./propietarios.js";
import { openTenantDetail } from "./inquilinos.js";

const container = document.querySelector("#user-account-badge");
const toggle = document.querySelector("#user-menu-toggle");
const menu = document.querySelector("#user-menu");
const profileDialog = document.querySelector("#account-profile-dialog");
const passwordDialog = document.querySelector("#account-password-dialog");
const passwordForm = document.querySelector("#account-password-form");
const passwordError = document.querySelector("#account-password-error");
const passwordSubmit = document.querySelector("#account-password-submit");
const deletionDialog = document.querySelector("#account-deletion-dialog");
const deletionForm = document.querySelector("#account-deletion-form");
const deletionError = document.querySelector("#account-deletion-error");
const deletionSubmit = document.querySelector("#account-deletion-submit");

function items() {
  return [...menu.querySelectorAll('[role="menuitem"]')].filter(
    (item) => !item.hidden && !item.disabled,
  );
}
function closeMenu(restoreFocus = false) {
  menu.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
  if (restoreFocus) toggle.focus();
}
function openMenu(last = false) {
  if (!state.currentUserId) return;
  renderAccountMenu();
  menu.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  const choices = items();
  choices[last ? choices.length - 1 : 0]?.focus();
}
toggle.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu(true)));
toggle.addEventListener("keydown", (event) => {
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  openMenu(event.key === "ArrowUp");
});
menu.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const choices = items();
  let index = choices.indexOf(document.activeElement);
  if (event.key === "Home") index = 0;
  else if (event.key === "End") index = choices.length - 1;
  else index = (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
  choices[index]?.focus();
});
document.addEventListener("pointerdown", (event) => {
  if (!container.contains(event.target)) closeMenu();
});
container.addEventListener("focusout", (event) => {
  if (!container.contains(event.relatedTarget)) closeMenu();
});
window.addEventListener("hashchange", () => closeMenu());
window.addEventListener("auth:expired", () => closeMenu());

export function renderAccountMenu() {
  const view = accountView(state, ROLE_LABELS);
  document.querySelector("#user-menu-name").textContent = view.displayName;
  document.querySelector("#user-menu-email").textContent = view.user?.email || view.roleLabel;
  document.querySelector("#account-menu-community").textContent =
    state.activeRole === "owner" ? "Mi comunidad" : "Comunidades";
  if (!view.user) closeMenu();
}

function openProfile() {
  const view = accountView(state, ROLE_LABELS);
  if (!view.user) return;
  for (const [id, value] of [
    ["account-profile-name", view.displayName],
    ["account-profile-username", view.user.usuario],
    ["account-profile-email", view.user.email],
    ["account-profile-role", view.roleLabel],
  ]) {
    document.getElementById(id).textContent = value || "No indicado";
  }
  const links = document.querySelector("#account-profile-links");
  links.replaceChildren();
  for (const owner of view.owners) {
    if (!hasPermission("owner:read", owner.id)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button";
    button.textContent = `Ver ficha de propietario: ${owner.name} ${owner.surname}`;
    button.addEventListener("click", () => {
      profileDialog.close();
      navigateToSection("#propietarios");
      openOwnerDetail(owner.id);
    });
    links.append(button);
  }
  for (const tenant of view.tenants) {
    if (!hasPermission("tenant:read", tenant.id)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button";
    button.textContent = `Ver contrato: ${tenant.name} ${tenant.surname}`;
    button.addEventListener("click", () => {
      profileDialog.close();
      navigateToSection("#inquilinos");
      openTenantDetail(tenant.ownerId, tenant.id);
    });
    links.append(button);
  }
  const hint = document.querySelector("#account-profile-hint");
  hint.textContent = view.hasProfile
    ? view.communities.length
      ? `Comunidades vinculadas: ${view.communities.map((item) => item.name).join(", ")}.`
      : view.communityMessage
    : state.activeRole === "owner"
      ? view.communityMessage
      : "Tu acceso a la aplicación depende de los permisos de tu rol. No necesitas un perfil de propietario o inquilino para administrar.";
  closeMenu();
  profileDialog.showModal();
  void renderPrivacy();
}

// ---------- Baja de cuenta (RGPD) ----------
const accountDate = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "fecha desconocida"
    : date.toLocaleDateString("es-ES", { day: "2-digit", month: "long", year: "numeric" });
};

function privacyButton(label, onClick, variant = "secondary-button") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = variant;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function openDeletionDialog() {
  deletionForm.reset();
  deletionError.textContent = "";
  deletionDialog.showModal();
  deletionForm.elements.password.focus();
}

// ---------- Aviso de privacidad versionado ----------
const privacyNoticeDialog = document.querySelector("#privacy-notice-dialog");
const privacyNoticeButton = document.querySelector("#account-privacy-notice-btn");
const loginPrivacyNoticeButton = document.querySelector("#login-privacy-notice-btn");
const privacyNoticeMeta = document.querySelector("#privacy-notice-meta");
const privacyNoticeText = document.querySelector("#privacy-notice-text");
const privacyVersionSelect = document.querySelector("#privacy-notice-version");
const privacyAcceptStatus = document.querySelector("#privacy-notice-accept-status");
const privacyAcceptButton = document.querySelector("#privacy-notice-accept-btn");
let privacyCurrentVersion = null;
let privacyNoticeStatus = null;
// La aceptación pertenece a una cuenta concreta: si se cambia de sesión hay
// que descartarla en vez de mostrar la de la cuenta anterior.
let privacyStatusUserId = null;
// Última versión por la que ya se avisó en esta sesión: el sondeo no vuelve a
// abrir el diálogo que la persona acaba de cerrar.
let privacyNotifiedVersion = null;

// El texto puede venir del responsable: se pinta con textContent, nunca como HTML.
function renderNoticeSections(sections) {
  const fragment = document.createDocumentFragment();
  for (const section of sections || []) {
    const block = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = section.title;
    block.append(heading);
    for (const paragraph of section.paragraphs || []) {
      const element = document.createElement("p");
      element.textContent = paragraph;
      block.append(element);
    }
    if (section.items?.length) {
      const list = document.createElement("ul");
      for (const item of section.items) {
        const element = document.createElement("li");
        element.textContent = item;
        list.append(element);
      }
      block.append(list);
    }
    fragment.append(block);
  }
  privacyNoticeText.replaceChildren(fragment);
}

async function refreshPrivacyStatus() {
  const userId = state.currentUserId;
  if (!userId) {
    privacyNoticeStatus = null;
    privacyStatusUserId = null;
    return null;
  }
  try {
    const status = await api.privacyStatus();
    // Otra sesión pudo cambiar mientras se resolvía la petición: no se guarda
    // una aceptación ajena en la caché del panel.
    if (state.currentUserId !== userId) return null;
    privacyNoticeStatus = status;
  } catch {
    if (state.currentUserId !== userId) return null;
    privacyNoticeStatus = null;
  }
  privacyStatusUserId = userId;
  return privacyNoticeStatus;
}

async function loadPrivacyNotice(version = null) {
  if (!version) {
    const data = await api.privacyNotices();
    privacyCurrentVersion = data.current;
    privacyVersionSelect.replaceChildren(
      ...(data.notices || []).map(
        (notice) =>
          new Option(
            `Versión ${notice.version} · ${accountDate(notice.publishedAt)}`,
            String(notice.version),
          ),
      ),
    );
    privacyVersionSelect.value = String(data.current);
    version = data.current;
  }
  const { notice } = await api.privacyNoticeVersion(version);
  privacyNoticeMeta.textContent = `Versión ${notice.version}, publicada el ${accountDate(notice.publishedAt)}. ${notice.summary}`;
  renderNoticeSections(notice.sections);
  const isCurrent = notice.version === privacyCurrentVersion;
  const pending = isCurrent && !!privacyNoticeStatus?.pending;
  privacyAcceptButton.hidden = !pending;
  if (!isCurrent) {
    privacyAcceptStatus.textContent = `Estás consultando una versión anterior. La vigente es la ${privacyCurrentVersion}.`;
  } else if (privacyNoticeStatus?.accepted) {
    privacyAcceptStatus.textContent = `Aceptaste esta versión el ${accountDate(privacyNoticeStatus.accepted.acceptedAt)}.`;
  } else if (pending) {
    privacyAcceptStatus.textContent =
      "Aún no has aceptado esta versión. Puedes seguir usando la aplicación: la aceptación no condiciona el acceso a las funciones que se apoyan en obligaciones legales o en la relación con la comunidad.";
  } else {
    privacyAcceptStatus.textContent = "";
  }
  privacyAcceptStatus.hidden = !privacyAcceptStatus.textContent;
}

async function openPrivacyNotice() {
  if (!privacyNoticeDialog) return;
  try {
    await refreshPrivacyStatus();
    if (privacyNoticeStatus?.pending && privacyNoticeStatus.current?.version)
      privacyNotifiedVersion = privacyNoticeStatus.current.version;
    await loadPrivacyNotice();
    if (!privacyNoticeDialog.open) privacyNoticeDialog.showModal();
  } catch (error) {
    toast(error.message, "warning");
  }
}

async function renderPrivacyNoticeStatus() {
  const box = document.querySelector("#account-privacy-notice-status");
  if (!box) return;
  box.replaceChildren();
  if (!state.currentUserId) return;
  const status =
    privacyNoticeStatus && privacyStatusUserId === state.currentUserId
      ? privacyNoticeStatus
      : await refreshPrivacyStatus();
  if (!status?.current) return;
  if (status.accepted) {
    box.textContent = `Aviso de privacidad: aceptaste la versión ${status.accepted.version} el ${accountDate(status.accepted.acceptedAt)}.`;
    return;
  }
  box.textContent = `Aviso de privacidad: aún no has aceptado la versión vigente (${status.current.version}). `;
  box.append(privacyButton("Leer y aceptar", () => openPrivacyNotice()));
}

privacyNoticeButton?.addEventListener("click", () => openPrivacyNotice());
loginPrivacyNoticeButton?.addEventListener("click", () => openPrivacyNotice());
document
  .querySelector("#login-activar-privacy")
  ?.addEventListener("click", () => openPrivacyNotice());
privacyVersionSelect?.addEventListener("change", () => {
  void loadPrivacyNotice(privacyVersionSelect.value).catch((error) =>
    toast(error.message, "warning"),
  );
});
privacyAcceptButton?.addEventListener("click", async () => {
  if (privacyAcceptButton.disabled) return;
  privacyAcceptButton.disabled = true;
  try {
    await api.acceptPrivacy(privacyCurrentVersion);
    await refreshPrivacyStatus();
    await loadPrivacyNotice(privacyVersionSelect.value);
    await renderPrivacyNoticeStatus();
    toast("Aviso de privacidad aceptado.");
  } catch (error) {
    toast(error.message, "warning");
  } finally {
    privacyAcceptButton.disabled = false;
  }
});
privacyNoticeDialog?.addEventListener("close", () => {
  (state.currentUserId ? privacyNoticeButton : loginPrivacyNoticeButton)?.focus();
});
// Aviso interno al entrar con una cuenta que no aceptó la versión vigente.
window.addEventListener("privacy:pending", () => {
  if (!state.currentUserId) return;
  // Si el diálogo ya estaba abierto con una versión anterior, se recarga en el
  // sitio para que la aceptación no se envíe contra una versión caducada.
  void openPrivacyNotice();
});
// El aviso también se refresca en sesiones ya abiertas: una versión nueva
// publicada desde otra cuenta aparece al volver a la pestaña y cada minuto.
async function pollPrivacyPending() {
  if (!state.currentUserId || document.hidden) return;
  const status = await refreshPrivacyStatus();
  if (!status?.pending) return;
  const version = status.current?.version;
  if (!version || version === privacyNotifiedVersion) return;
  privacyNotifiedVersion = version;
  window.dispatchEvent(new Event("privacy:pending"));
}
setInterval(() => void pollPrivacyPending(), 60000);
window.addEventListener("focus", () => void pollPrivacyPending());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void pollPrivacyPending();
});
// Al cerrar sesión se descarta la situación de la cuenta que se va.
window.addEventListener("auth:expired", () => {
  privacyNoticeStatus = null;
  privacyStatusUserId = null;
  privacyCurrentVersion = null;
  privacyNotifiedVersion = null;
});

async function cancelRightsRequest(id, type) {
  if (!confirm(`¿Cancelar tu solicitud de ${type}?`)) return;
  try {
    await api.cancelRightsRequest(id);
  } catch (error) {
    toast(error.message, "warning");
    return;
  }
  toast("Solicitud cancelada.");
  await renderPrivacy();
}

// Acceso y portabilidad (RGPD, arts. 15 y 20): descarga de los datos propios.
async function downloadMyData() {
  try {
    const data = await api.getMyData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `mis-datos-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast("Descarga de tus datos generada.");
  } catch (error) {
    toast(error.message, "warning");
  }
}

async function rectifyOwnContact() {
  const user = getCurrentUser();
  const fields = [
    ["email", "Email", user?.email || ""],
    ["phone", "Teléfono", user?.phone || ""],
    ["otherPhone", "Teléfono alternativo", user?.otherPhone || ""],
    ["address", "Dirección", user?.address || ""],
    ["province", "Provincia", user?.province || ""],
    ["city", "Ciudad", user?.city || ""],
    ["postalCode", "Código postal", user?.postalCode || ""],
  ];
  const contact = {};
  for (const [key, label, value] of fields) {
    const updated = window.prompt(label, value);
    if (updated === null) return;
    contact[key] = updated.trim();
  }
  try {
    await api.updateAccountContact(contact);
    if (user) Object.assign(user, contact);
    toast("Datos de contacto rectificados y registrados.");
  } catch (error) {
    toast(error.message, "warning");
  }
}

async function requestPrivacyRight() {
  const type = window.prompt(
    "Derecho (access, portability, rectification, opposition, restriction)",
    "access",
  );
  if (type === null) return;
  const details = window.prompt("Motivo o detalles", "") || "";
  try {
    await api.createRightsRequest({ type: type.trim(), details });
    toast("Solicitud registrada. Tiene un plazo máximo de un mes.");
    await renderPrivacy();
  } catch (error) {
    toast(error.message, "warning");
  }
}

async function renderPrivacy() {
  const status = document.querySelector("#account-privacy-status");
  const actions = document.querySelector("#account-privacy-actions");
  if (!status || !actions) return;
  void renderPrivacyNoticeStatus();
  status.textContent = "Cargando tus solicitudes de derechos…";
  actions.replaceChildren(privacyButton("Descargar mis datos", downloadMyData));
  actions.append(
    privacyButton("Rectificar datos de contacto", rectifyOwnContact),
    privacyButton("Solicitar otro derecho RGPD", requestPrivacyRight),
  );
  try {
    const rights = (await api.getRightsRequests()).requests || [];
    const typeLabels = {
      access: "acceso",
      portability: "portabilidad",
      rectification: "rectificación",
      deletion: "supresión",
      opposition: "oposición",
      restriction: "limitación",
    };
    const stateLabels = {
      pending: "pendiente",
      processing: "en tramitación",
      resolved: "resuelta",
      rejected: "rechazada",
      cancelled: "cancelada",
    };
    if (rights.length) {
      status.textContent = rights
        .map((request) => {
          const result = request.resolutionNote ? ` Respuesta: ${request.resolutionNote}` : "";
          const extension = request.extensionMonths
            ? ` Prórroga de ${request.extensionMonths} mes(es) por ${
                request.extensionBasis === "complexity"
                  ? "complejidad"
                  : "número de solicitudes"
              }: ${request.extensionReason}.`
            : "";
          const resolved = request.resolvedAt
            ? ` Fecha de respuesta: ${accountDate(request.resolvedAt)}.`
            : "";
          const deadline = request.deadline
            ? ` Plazo: ${accountDate(request.deadline)}${request.overdue ? " (vencido)" : ""}.`
            : "";
          return `${typeLabels[request.type] || request.type}: ${stateLabels[request.state] || request.state}, solicitado el ${accountDate(request.requestedAt)}.${deadline}${extension}${resolved}${result}`;
        })
        .join(" ");
    }
    for (const request of rights.filter((item) => ["pending", "processing"].includes(item.state)))
      actions.append(
        privacyButton(`Cancelar solicitud de ${typeLabels[request.type] || request.type}`, () =>
          cancelRightsRequest(request.id, typeLabels[request.type] || request.type),
        ),
      );
    if (
      !rights.some(
        (item) =>
          item.type === "deletion" &&
          ["pending", "processing"].includes(item.state),
      )
    )
      actions.append(
        privacyButton("Solicitar baja de mi cuenta", openDeletionDialog, "danger-button"),
      );
    if (!rights.length)
      status.textContent =
        "Puedes ejercer tus derechos RGPD o pedir la eliminación de tu cuenta. Los recibos, cobros y registros contables se conservan mientras la ley lo exija.";
  } catch (error) {
    status.textContent = `No se pudieron consultar tus solicitudes: ${error.message}`;
    return;
  }
}

document.querySelector("#account-menu-profile").addEventListener("click", openProfile);
document.querySelector("#account-menu-community").addEventListener("click", () => {
  closeMenu();
  navigateToSection("#comunidades");
});
document.querySelector("#account-menu-password").addEventListener("click", () => {
  closeMenu();
  passwordForm.reset();
  passwordError.textContent = "";
  passwordDialog.showModal();
});
document.querySelector("#user-logout-btn").addEventListener("click", () => closeMenu());
for (const button of document.querySelectorAll("[data-close-account-dialog]")) {
  button.addEventListener("click", () =>
    document.getElementById(button.dataset.closeAccountDialog).close(),
  );
}
for (const dialog of [profileDialog, passwordDialog, deletionDialog])
  dialog.addEventListener("close", () => toggle.focus());
passwordDialog.addEventListener("close", () => {
  passwordForm.reset();
  passwordError.textContent = "";
});
deletionDialog.addEventListener("close", () => {
  deletionForm.reset();
  deletionError.textContent = "";
});
deletionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (deletionSubmit.disabled) return;
  deletionError.textContent = "";
  const { password, reason } = deletionForm.elements;
  if (!password.value) {
    deletionError.textContent = "Indica tu contraseña actual.";
    password.focus();
    return;
  }
  deletionSubmit.disabled = true;
  deletionForm.setAttribute("aria-busy", "true");
  try {
    await api.requestDeletion({ password: password.value, reason: reason.value.trim() });
    deletionDialog.close();
    toast("Solicitud de baja enviada. La administración la revisará.");
    await renderPrivacy();
  } catch (error) {
    deletionError.textContent = error.message;
    password.value = "";
    password.focus();
  } finally {
    deletionSubmit.disabled = false;
    deletionForm.removeAttribute("aria-busy");
  }
});
passwordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (passwordSubmit.disabled) return;
  passwordError.textContent = "";
  const { currentPassword, newPassword, confirmPassword } = passwordForm.elements;
  if (!currentPassword.value) {
    passwordError.textContent = "Indica tu contraseña actual.";
    currentPassword.focus();
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    passwordError.textContent = "Las contraseñas nuevas no coinciden.";
    confirmPassword.focus();
    return;
  }
  if (newPassword.value.length < 8 || newPassword.value.length > 128) {
    passwordError.textContent = "La contraseña debe tener entre 8 y 128 caracteres.";
    newPassword.focus();
    return;
  }
  passwordSubmit.disabled = true;
  passwordForm.setAttribute("aria-busy", "true");
  try {
    await api.auth("change-password", {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    try {
      sessionStorage.setItem(
        "authNotice",
        "Contraseña actualizada. Inicia sesión con tu nueva contraseña.",
      );
    } catch {}
    window.dispatchEvent(new Event("auth:expired"));
  } catch (error) {
    if (error.status === 401) {
      try {
        await api.getCurrentUser();
      } catch (sessionError) {
        if (sessionError.status === 401) window.dispatchEvent(new Event("auth:expired"));
        else passwordError.textContent = sessionError.message;
        return;
      }
    }
    passwordError.textContent = error.message;
    currentPassword.value = "";
    currentPassword.focus();
  } finally {
    passwordSubmit.disabled = false;
    passwordForm.removeAttribute("aria-busy");
  }
});
