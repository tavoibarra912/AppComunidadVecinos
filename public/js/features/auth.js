import { api } from "../api.js";
// ==========================================
// SESIÓN: acceso por usuario y contraseña
// ==========================================
import { refreshState, clearSession } from "../state.js";
import { toast, limpiarGuardia } from "../utils.js";
import { setupTerritory, getLocationById } from "../territory.js";
import { applyRoleUI, handleRouting, renderUserSelector } from "./navigation.js";

const loginScreen = document.querySelector("#login-screen");
const activationForm = document.querySelector("#login-activar-form");
// Mismo control territorial que el resto de formularios: provincia, municipio y
// código postal se completan entre sí. Se instala al abrir una invitación para
// no construir el catálogo completo durante un login normal.
let activationTerritory = null;
const sessionChannel =
  typeof window.BroadcastChannel === "function" ? new BroadcastChannel("vecinos-sesion") : null;
const notifySessionChange = () => sessionChannel?.postMessage("session-changed");
let recoveryToken = "";
export function showRecoveryFromLink() {
  if (!window.location.hash.startsWith("#reset-password=")) return false;
  const match = /^#reset-password=([a-f0-9]{64})$/.exec(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  showLoginView("forgot");
  recoveryToken = match?.[1] || "";
  document.querySelector("#login-forgot-form").hidden = true;
  document.querySelector("#login-reset-block").hidden = false;
  document.querySelector("#login-reset-error").textContent = recoveryToken
    ? ""
    : "El enlace no es válido. Solicita uno nuevo.";
  return true;
}
window.addEventListener("hashchange", showRecoveryFromLink);
try {
  const notice = sessionStorage.getItem("authNotice");
  if (notice) {
    const element = document.querySelector("#login-signin-notice");
    element.textContent = notice;
    element.hidden = false;
    sessionStorage.removeItem("authNotice");
  }
} catch {}

// ---------- Activación de una invitación ----------
let activationToken = "";
let activationInfo = null;
const activationContacts = { email: false, phone: false };

function activationError(message) {
  const element = document.querySelector("#login-activar-error");
  if (element) element.textContent = message || "";
}

function resetActivationView() {
  activationContacts.email = false;
  activationContacts.phone = false;
  activationError("");
  document.querySelector("#login-activar-info").hidden = true;
  document.querySelector("#login-activar-contacts-panel").hidden = false;
  document.querySelector("#login-activar-form").hidden = true;
  document.querySelector("#login-activar-verified").hidden = true;
  document.querySelector("#login-activar-email-code").value = "";
  document.querySelector("#login-activar-phone-code").value = "";
  document.querySelector("#login-activar-email-code").disabled = false;
  document.querySelector("#login-activar-phone-code").disabled = false;
  activationForm.reset();
  activationTerritory?.reset();
}

function setActivationFieldRequired(name, required) {
  const field = activationForm?.elements?.[name];
  if (!field) return;
  field.required = required;
  // Los selects territoriales quedan ocultos dentro del combo con buscador:
  // la obligatoriedad visible recae sobre el campo de búsqueda.
  const comboInput = field.closest(".combo-box")?.querySelector(".combo-box-input");
  if (comboInput) comboInput.required = required;
}

function fillActivationIdentity() {
  if (!activationInfo) return;
  if (!activationForm.elements.nombre.value)
    activationForm.elements.nombre.value = activationInfo.nombrePila || activationInfo.nombre || "";
  if (!activationForm.elements.apellido.value)
    activationForm.elements.apellido.value = activationInfo.apellido || "";
}

function fillActivationAddress() {
  if (!activationInfo) return;
  if (!activationForm.elements.direccion.value)
    activationForm.elements.direccion.value = activationInfo.direccion || "";
  if (!activationForm.elements.localidad.value)
    activationTerritory?.set(
      activationInfo.localidad || "",
      activationInfo.provincia || "",
      activationInfo.codigoPostal || "",
    );
}

function activationContactsReady() {
  return (
    activationContacts.email &&
    (!activationInfo?.requiereVerificacionTelefono || activationContacts.phone)
  );
}

function updateActivationProgress() {
  const ready = activationContactsReady();
  document.querySelector("#login-activar-contacts-panel").hidden = ready;
  document.querySelector("#login-activar-form").hidden = !ready;
  document.querySelector("#login-activar-verified").hidden = !ready;
  if (ready) {
    fillActivationIdentity();
    const firstField = activationForm.elements.documento?.required
      ? activationForm.elements.documento
      : activationForm.elements.direccion;
    firstField?.focus();
  }
}

function applyActivationIdentity(info) {
  if (!info) return;
  activationInfo = { ...(activationInfo || {}), ...info };
  const details = document.querySelector("#login-activar-datos");
  if (details)
    details.textContent = activationInfo.usuario ? `Usuario: ${activationInfo.usuario}.` : "";
  fillActivationIdentity();
  fillActivationAddress();
}

async function loadActivation() {
  const subtitle = document.querySelector("#login-activar-sub");
  const infoBox = document.querySelector("#login-activar-info");
  subtitle.textContent = "Comprobando la invitación…";
  activationError("");
  infoBox.hidden = true;
  try {
    activationInfo = await api.invitationInfo(activationToken);
    const quien = activationInfo.perfil || "una persona de la comunidad";
    subtitle.textContent = `Invitación de alta como ${quien}${
      activationInfo.comunidad ? ` · ${activationInfo.comunidad}` : ""
    }.`;
    document.querySelector("#login-activar-datos").textContent = "";
    document.querySelector("#login-activar-email-mask").textContent =
      activationInfo.email || "Email de la invitación";
    document.querySelector("#login-activar-phone-mask").textContent =
      activationInfo.telefono || "Teléfono de la invitación";
    document.querySelector("#login-activar-phone-block").hidden =
      !activationInfo.requiereVerificacionTelefono;
    const phoneInputRequired =
      activationInfo.requiereTelefono === true && !activationInfo.requiereVerificacionTelefono;
    const phoneInputBlock = document.querySelector("#login-activar-phone-input-block");
    const phoneInput = document.querySelector('#login-activar-form input[name="telefono"]');
    if (phoneInputBlock) phoneInputBlock.hidden = !phoneInputRequired;
    if (phoneInput) phoneInput.required = phoneInputRequired;
    const privacyBlock = document.querySelector("#login-activar-privacy-block");
    if (privacyBlock) privacyBlock.hidden = activationInfo.requierePrivacidad === false;
    const privacyInput = document.querySelector(
      '#login-activar-form input[name="aceptaPrivacidad"]',
    );
    if (privacyInput) privacyInput.required = activationInfo.requierePrivacidad !== false;
    const documentRequired = activationInfo.requiereDocumento !== false;
    const documentBlock = document.querySelector("#login-activar-document-block");
    const documentInput = document.querySelector('#login-activar-form input[name="documento"]');
    if (documentBlock) documentBlock.hidden = !documentRequired;
    if (documentInput) documentInput.required = documentRequired;
    const addressRequired = activationInfo.requiereDireccion !== false;
    const localityRequired = activationInfo.requiereLocalidad !== false;
    setActivationFieldRequired("direccion", addressRequired);
    for (const field of ["localidad", "provincia", "codigoPostal"])
      setActivationFieldRequired(field, localityRequired);
    for (const [field, required] of [
      ["direccion", addressRequired],
      ["localidad", localityRequired],
    ]) {
      const mark = document.querySelector(`[data-activation-required="${field}"]`);
      if (mark) mark.hidden = !required;
    }
    fillActivationIdentity();
    fillActivationAddress();
    infoBox.hidden = false;
  } catch (error) {
    subtitle.textContent = "No se puede activar esta invitación.";
    activationError(error.message);
  }
}

export function showActivationFromLink() {
  if (!window.location.hash.startsWith("#activar=")) return false;
  const match = /^#activar=([a-f0-9]{64})$/.exec(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  showLoginView("activar");
  activationToken = match?.[1] || "";
  activationInfo = null;
  activationTerritory = setupTerritory(activationForm);
  resetActivationView();
  if (!activationToken) {
    document.querySelector("#login-activar-sub").textContent =
      "El enlace de activación no es válido. Pide una invitación nueva.";
    return true;
  }
  void loadActivation();
  return true;
}
window.addEventListener("hashchange", showActivationFromLink);

/**
 * Enlace del correo de registro: `#verificar=<64 hex>`. No inicia sesión; la
 * cuenta queda activa y la persona entra con su usuario y contraseña.
 */
export function showVerificationFromLink() {
  if (!window.location.hash.startsWith("#verificar=")) return false;
  const match = /^#verificar=([a-f0-9]{64})$/.exec(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  showLoginView("signin");
  const notice = document.querySelector("#login-signin-notice");
  const errorEl = document.querySelector("#login-signin-error");
  notice.hidden = true;
  notice.textContent = "";
  errorEl.textContent = "";
  if (!match) {
    errorEl.textContent =
      "El enlace de verificación no es válido o ha caducado. Solicita uno nuevo.";
    return true;
  }
  api
    .auth("signup/verify", { token: match[1] })
    .then(() => {
      notice.textContent =
        "Cuenta verificada. Ya puedes iniciar sesión con tu usuario y contraseña.";
      notice.hidden = false;
    })
    .catch((error) => {
      errorEl.textContent = error.message;
    });
  return true;
}
window.addEventListener("hashchange", showVerificationFromLink);

async function sendActivationCode(tipo) {
  activationError("");
  const button =
    tipo === "email"
      ? document.querySelector("#login-activar-email-send")
      : document.querySelector("#login-activar-phone-send");
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Enviando…";
  try {
    const result = await api.invitationOtp(activationToken, { tipo });
    toast(`Código enviado a ${result.maskedDestination}.`);
    document
      .querySelector(tipo === "email" ? "#login-activar-email-code" : "#login-activar-phone-code")
      .focus();
  } catch (error) {
    activationError(error.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function confirmActivationCode(tipo) {
  activationError("");
  const code = document
    .querySelector(tipo === "email" ? "#login-activar-email-code" : "#login-activar-phone-code")
    .value.trim();
  try {
    const result = await api.invitationConfirm(activationToken, { tipo, code });
    activationContacts[tipo] = true;
    if (tipo === "email" && result.info) {
      applyActivationIdentity(result.info);
      const subtitle = document.querySelector("#login-activar-sub");
      subtitle.textContent = `Invitación para ${result.info.nombre || "una persona de la comunidad"}${
        result.info.comunidad ? ` · ${result.info.comunidad}` : ""
      }.`;
    }
    document.querySelector(
      tipo === "email" ? "#login-activar-email-code" : "#login-activar-phone-code",
    ).disabled = true;
    toast(tipo === "email" ? "Email verificado." : "Teléfono verificado.");
    updateActivationProgress();
  } catch (error) {
    activationError(error.message);
  }
}

document
  .querySelector("#login-activar-email-send")
  ?.addEventListener("click", () => sendActivationCode("email"));
document
  .querySelector("#login-activar-phone-send")
  ?.addEventListener("click", () => sendActivationCode("phone"));
document
  .querySelector("#login-activar-email-confirm")
  ?.addEventListener("click", () => confirmActivationCode("email"));
document
  .querySelector("#login-activar-phone-confirm")
  ?.addEventListener("click", () => confirmActivationCode("phone"));

document.querySelector("#login-activar-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  activationError("");
  const form = event.target;
  if (!activationContactsReady()) {
    activationError("Verifica tus contactos antes de activar la cuenta.");
    return;
  }
  const password = form.elements.password.value;
  if (password !== form.elements.password2.value) {
    activationError("Las contraseñas no coinciden.");
    return;
  }
  if (activationInfo?.requierePrivacidad !== false && !form.elements.aceptaPrivacidad.checked) {
    activationError("Debes aceptar el aviso de privacidad para activar la cuenta.");
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = "Activando…";
  try {
    const user = await api.activateInvitation(activationToken, {
      nombre: form.elements.nombre.value,
      apellido: form.elements.apellido.value,
      documento: activationInfo?.requiereDocumento === false ? "" : form.elements.documento.value,
      telefono: form.elements.telefono?.value.trim() || "",
      direccion: form.elements.direccion.value,
      localidad:
        getLocationById(form.elements.localidad.value)?.name || form.elements.localidad.value,
      provincia: form.elements.provincia.value,
      codigoPostal: form.elements.codigoPostal.value,
      password,
      aceptaPrivacidad: form.elements.aceptaPrivacidad.checked,
    });
    await startSession(user);
    toast("Cuenta activada. ¡Bienvenido!");
  } catch (error) {
    activationError(error.message);
    button.disabled = false;
    button.textContent = "Activar mi cuenta";
  }
});

export function showLoginView(view) {
  if (view === "signup" && document.querySelector("#login-open-signup")?.hidden) view = "signin";
  loginScreen.dataset.view = view;
  if (view === "forgot" && document.querySelector("#login-open-forgot")?.hidden) view = "signin";
  document.querySelector("#login-forgot-form").hidden = false;
  document.querySelector("#login-reset-block").hidden = true;
  recoveryToken = "";
  loginScreen.hidden = false;
  document.querySelector(".topbar").style.display = "none";
  document.querySelector(".mobile-nav").style.display = "none";
  document.querySelector("main.layout").style.display = "none";
  document.querySelectorAll(".login-view").forEach((v) => {
    v.hidden = v.id !== `login-view-${view}`;
  });
}

export function hideLoginScreen() {
  loginScreen.hidden = true;
  document.querySelector(".topbar").style.display = "";
  document.querySelector(".mobile-nav").style.display = "";
  document.querySelector("main.layout").style.display = "";
}

const loginApi = (path, body) => api.auth(path, body);

async function startSession(user) {
  // La cookie ya cambió. Las demás pestañas no deben conservar información
  // de la cuenta anterior mientras la nueva sesión carga sus permisos.
  notifySessionChange();
  // El alta y el SSO pueden devolver un usuario que aún no está en el estado.
  await refreshState();

  renderUserSelector();
  limpiarGuardia(document.querySelector("#owner-form"));
  hideLoginScreen();
  applyRoleUI();
  // Tras autenticar, la URL debe corresponder a la pantalla de Inicio del
  // nuevo rol. No se conserva la ruta de la sesión anterior.
  window.history.replaceState({ route: "home" }, "", "/");
  await handleRouting();
  // Aviso interno: si la cuenta aún no aceptó la versión vigente del aviso de
  // privacidad, se le muestra al entrar. No bloquea el acceso.
  try {
    const privacy = await api.privacyStatus();
    if (privacy.pending) window.dispatchEvent(new Event("privacy:pending"));
  } catch {}
}

// Navegación entre vistas
document.querySelectorAll("[data-login-view]").forEach((btn) => {
  btn.addEventListener("click", () => showLoginView(btn.dataset.loginView));
});

// ---------- Sign In ----------
document.querySelector("#login-signin-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.querySelector("#login-signin-error");
  errorEl.textContent = "";
  try {
    const user = await loginApi("signin", {
      usuario: form.elements.usuario.value,
      password: form.elements.password.value,
    });
    await startSession(user);
    toast(`Bienvenido, ${user.nombre || user.usuario}.`);
  } catch (error) {
    errorEl.textContent = error.message;
  }
});

// ---------- Sign Up ----------
document.querySelector("#login-signup-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.querySelector("#login-signup-error");
  const okEl = document.querySelector("#login-signup-ok");
  errorEl.textContent = "";
  okEl.hidden = true;
  const password = form.elements.password.value;
  if (password !== form.elements.password2.value) {
    errorEl.textContent = "Las contraseñas no coinciden.";
    return;
  }
  try {
    if (!form.elements.aceptaPrivacidad.checked) {
      errorEl.textContent = "Debes aceptar el aviso de privacidad para crear la cuenta.";
      return;
    }
    const result = await loginApi("signup", {
      nombre: form.elements.nombre.value,
      apellido: form.elements.apellido.value,
      usuario: form.elements.usuario.value,
      email: form.elements.email.value,
      password,
      aceptaPrivacidad: true,
    });
    // La respuesta es deliberadamente genérica: no confirma si el usuario o el
    // email existían. La cuenta queda inactiva hasta verificar el correo.
    okEl.textContent =
      result?.mensaje ||
      "Si los datos son válidos, recibirás un correo para verificar tu cuenta. Revisa también la carpeta de correo no deseado.";
    okEl.hidden = false;
    form.elements.password.value = "";
    form.elements.password2.value = "";
  } catch (error) {
    errorEl.textContent = error.message;
  }
});

// Los proveedores externos quedan ocultos hasta disponer de OAuth real.
document.querySelectorAll(".sso-btn, .sso-row, .login-divider").forEach((el) => {
  el.hidden = true;
});

// ---------- Forgot Password ----------
document.querySelector("#login-forgot-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const errorEl = document.querySelector("#login-forgot-error");
  const okEl = document.querySelector("#login-forgot-ok");
  errorEl.textContent = "";
  okEl.hidden = true;
  try {
    const result = await loginApi("forgot-password", { email: form.elements.email.value });
    okEl.textContent = result.mensaje;
    okEl.hidden = false;
  } catch (error) {
    errorEl.textContent = error.message;
  }
});

// ---------- Reset Password ----------
document.querySelector("#login-reset-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorEl = document.querySelector("#login-reset-error");
  errorEl.textContent = "";
  const token = recoveryToken;
  const password = event.target.elements.password.value;
  if (password !== event.target.elements.password2.value) {
    errorEl.textContent = "Las contraseñas no coinciden.";
    return;
  }
  try {
    await loginApi("reset-password", { token, password });
    notifySessionChange();
    clearSession();
    event.target.reset();
    showLoginView("signin");
    const notice = document.querySelector("#login-signin-notice");
    notice.textContent = "Contraseña actualizada. Inicia sesión con la nueva contraseña.";
    notice.hidden = false;
  } catch (error) {
    errorEl.textContent = error.message;
  }
});

function loggedOut() {
  clearSession();
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  document.querySelectorAll(".login-view form").forEach((form) => form.reset());
  showLoginView("signin");
}
window.addEventListener("auth:expired", loggedOut);
document.querySelector("#user-logout-btn")?.addEventListener("click", async () => {
  try {
    await api.auth("logout");
    notifySessionChange();
    loggedOut();
  } catch (error) {
    if (error.status === 401) loggedOut();
    else toast(error.message);
  }
});

sessionChannel?.addEventListener("message", ({ data }) => {
  // Un enlace de recuperación es independiente de la sesión de otras pestañas.
  if (data !== "session-changed" || recoveryToken) return;
  loggedOut();
  // Arranca con la cookie vigente y sin vistas, formularios ni peticiones en
  // memoria de la cuenta anterior. No vuelve a emitir el evento.
  window.location.reload();
});
