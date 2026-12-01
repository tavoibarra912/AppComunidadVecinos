import { api } from "../api.js";

// La ficha de una persona muestra el consentimiento de su cuenta, pero solo
// como lectura: quien lo concede o lo retira es el titular en «Mis canales».
const CHANNEL_LABELS = Object.freeze({
  email: "Correo electrónico",
  sms: "SMS",
  whatsapp: "WhatsApp",
});

function text(className, value) {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = value;
  return element;
}

export async function renderConsentSummary(container, { ownerId = "", tenantId = "" } = {}) {
  if (!container) return;
  const key = ownerId || tenantId;
  container.dataset.consentKey = key;
  container.hidden = false;
  container.replaceChildren();

  const heading = document.createElement("h4");
  heading.textContent = "Consentimiento de comunicaciones de la cuenta";
  container.append(
    heading,
    text(
      "consent-summary-hint",
      "Solo lectura: los canales y la oposición «no contactar» los gestiona la propia cuenta en «Mis canales».",
    ),
  );

  let data;
  try {
    data = await api.personConsent(ownerId ? { ownerId } : { tenantId });
  } catch (error) {
    if (container.dataset.consentKey !== key) return;
    container.append(text("consent-summary-error", `No se pudo consultar: ${error.message}`));
    return;
  }
  // Si la ficha cambió mientras llegaba la respuesta, no se pinta la anterior.
  if (container.dataset.consentKey !== key) return;

  if (!data.linked) {
    container.append(
      text(
        "consent-summary-empty",
        "Sin cuenta de usuario vinculada: no hay consentimiento por canal registrado.",
      ),
    );
    return;
  }

  const list = document.createElement("ul");
  list.className = "consent-summary-list";
  for (const [channel, label] of Object.entries(CHANNEL_LABELS)) {
    const item = document.createElement("li");
    const enabled = data.consents?.[channel] === true;
    item.textContent = `${label}: ${enabled ? "Sí" : "No"}`;
    if (!enabled) item.className = "is-off";
    list.append(item);
  }

  const noContact = data.consents?.noContact === true;
  container.append(
    list,
    text(
      noContact ? "consent-summary-warning" : "consent-summary-ok",
      noContact
        ? "No contactar: sí. Se opone a la comunicación externa; solo recibe los avisos dentro de la aplicación."
        : "No contactar: no.",
    ),
  );
}

export function resetConsentSummary(container) {
  if (!container) return;
  delete container.dataset.consentKey;
  container.hidden = true;
  container.replaceChildren();
}
