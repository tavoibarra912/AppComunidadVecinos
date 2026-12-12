import { escapeHtml as h } from "../html.js";

const types = {
  general: "General",
  finances: "Económico",
  maintenance: "Mantenimiento y obras",
  rules: "Normas y convivencia",
  other: "Otro",
};
const statuses = {
  pending: "Pendiente",
  in_progress: "En curso",
  completed: "Cumplido",
  archived: "Archivado",
};
const positions = { for: "A favor", against: "En contra", abstained: "Abstención", other: "Otra" };
const units = {
  cuenta: "cuentas",
  propietario: "personas",
  inmueble: "inmuebles",
  coeficiente: "coeficientes",
};
const archiveOptions = {
  "": "Todos salvo archivados",
  ...statuses,
  all: "Todos, incluidos archivados",
};
const fmt = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 6 });
const id = encodeURIComponent;
const displayDay = (value) => (value ? value.split("-").reverse().join("/") : "Sin fecha objetivo");
const options = (values, selected) =>
  Object.entries(values)
    .map(
      ([key, label]) =>
        `<option value="${h(key)}"${key === selected ? " selected" : ""}>${h(label)}</option>`,
    )
    .join("");
const minuteOptions = (files) =>
  files
    .map(
      (file) =>
        `<option value="${h(file.id)}">${h(file.name)} — ${h(new Date(file.createdAt).toLocaleString("es-ES"))}</option>`,
    )
    .join("");
const minuteLink = (postId, minuteId, name) =>
  `<a href="/api/communications/posts/${id(postId)}/files/${id(minuteId)}" download>${h(name)}</a>`;
const errorMessage = (target, error) => {
  target.textContent = error.message || "No se pudo completar la operación.";
};
const value = (form, name) => form.elements.namedItem(name).value;

function trackingFields(agreement = {}) {
  return `<div class="comm-form-grid">
    <label>Responsable <input name="responsible" maxlength="180" value="${h(agreement.responsible || "")}"></label>
    <label>Fecha objetivo <input type="date" name="targetDate" value="${h(agreement.targetDate || "")}"></label>
  </div>`;
}

function resultView(result) {
  if (!result) return "";
  const tally = ({ votes, weight }) => `${fmt.format(votes)} · peso ${fmt.format(weight)}`;
  return `<details><summary>Resultado de la votación</summary>
    <p><strong>Mayoría exigida:</strong> ${h(result.majorityLabel || "No indicada")}.</p>
    <p>${fmt.format(result.ballots)} respuestas · peso total ${fmt.format(result.totalWeight)} (${h(units[result.unit] || result.unit)}).</p>
    <ul>${Object.entries(result.totals)
      .filter(([position, count]) => position !== "other" || count.votes)
      .map(([position, count]) => `<li>${h(positions[position])}: ${tally(count)}</li>`)
      .join("")}</ul>
    <ul>${result.options.map((option) => `<li>${h(option.label)}: ${tally(option)}</li>`).join("")}</ul>
    ${result.multiple ? '<p class="comm-muted">Selección múltiple: una respuesta puede contar en más de un grupo.</p>' : ""}
    <p class="comm-muted">Se conserva el cómputo registrado al dar de alta el acuerdo. La aplicación no certifica su validez.</p>
  </details>`;
}

function recordView(
  agreement,
  { communityName = "", publishedMinutes = [], inMeeting = false } = {},
) {
  const { meeting, minute, corrections = [], canManage } = agreement;
  const correctionFiles =
    meeting && minute
      ? publishedMinutes.filter(
          (file) =>
            file.id !== minute.id &&
            !corrections.some((correction) => correction.minuteId === file.id),
        )
      : [];
  return `<article class="comm-card">
    <div class="comm-card-meta"><span>${h(types[agreement.type])}</span><span class="comm-tag">${h(statuses[agreement.status])}</span></div>
    <p class="comm-muted">${communityName ? `${h(communityName)} · ` : ""}${h(displayDay(agreement.date))}</p>
    <p class="comm-body-text">${h(agreement.text)}</p>
    <p><strong>Responsable:</strong> ${h(agreement.responsible || "Sin asignar")} · <strong>Fecha objetivo:</strong> ${h(displayDay(agreement.targetDate))}</p>
    ${meeting && !inMeeting ? `<p><button type="button" class="comm-title-button" data-agreement-post="${h(meeting.id)}">Reunión: ${h(meeting.title)}</button></p>` : ""}
    ${minute ? `<p><strong>Acta de origen:</strong> ${minuteLink(meeting.id, minute.id, minute.name)}</p>` : ""}
    ${
      corrections.length
        ? `<h4>Correcciones de acta</h4><ul>${corrections
            .map(
              (c) =>
                `<li>${c.minuteId ? `${minuteLink(meeting.id, c.minuteId, c.minuteName)} — ` : ""}${h(c.note)}</li>`,
            )
            .join("")}</ul>`
        : ""
    }
    ${resultView(agreement.result)}
    ${
      canManage
        ? `<details><summary>Editar seguimiento</summary>
      <form class="comm-form" data-agreement-edit="${h(agreement.id)}" data-version="${agreement.version}">
        <label>Estado <select name="status">${options(statuses, agreement.status)}</select></label>
        ${trackingFields(agreement)}
        <div><button class="secondary-button" type="submit">Guardar seguimiento</button></div>
        <p class="comm-error" role="alert"></p>
      </form>
    </details>`
        : ""
    }
    ${
      canManage && correctionFiles.length
        ? `<details><summary>Anotar corrección del acta</summary>
      <form class="comm-form" data-agreement-correction="${h(agreement.id)}">
        <label>Versión publicada <select name="minuteId" required><option value="">Elige una versión</option>${minuteOptions(correctionFiles)}</select></label>
        <label>Motivo <textarea name="note" maxlength="2000" rows="2" required></textarea></label>
        <div><button class="secondary-button" type="submit">Anotar corrección</button></div>
        <p class="comm-error" role="alert"></p>
      </form>
    </details>`
        : ""
    }
  </article>`;
}

function runForm(form, fn, active) {
  const submit = form.querySelector('button[type="submit"]');
  const message = form.querySelector('[role="alert"]');
  submit.disabled = true;
  message.textContent = "";
  return Promise.resolve()
    .then(() => active() && form.isConnected && fn())
    .catch((error) => {
      if (active() && form.isConnected) errorMessage(message, error);
    })
    .finally(() => {
      submit.disabled = false;
    });
}

function bindRecords(host, { request, openMeeting, refresh, active }) {
  host.querySelectorAll("[data-agreement-post]").forEach((button) =>
    button.addEventListener("click", async () => {
      try {
        await openMeeting(button.dataset.agreementPost);
      } catch (error) {
        if (active()) errorMessage(host.querySelector("[data-agreement-message]"), error);
      }
    }),
  );
  host.querySelectorAll("[data-agreement-edit]").forEach((form) =>
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      runForm(
        form,
        async () => {
          await request(`/agreements/${id(form.dataset.agreementEdit)}`, "PATCH", {
            version: Number(form.dataset.version),
            status: value(form, "status"),
            responsible: value(form, "responsible"),
            targetDate: value(form, "targetDate"),
          });
          if (active()) await refresh("Seguimiento guardado.");
        },
        active,
      );
    }),
  );
  host.querySelectorAll("[data-agreement-correction]").forEach((form) =>
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      runForm(
        form,
        async () => {
          await request(
            `/agreements/${id(form.dataset.agreementCorrection)}/minute-corrections`,
            "POST",
            {
              minuteId: value(form, "minuteId"),
              note: value(form, "note"),
            },
          );
          if (active()) await refresh("Corrección anotada.");
        },
        active,
      );
    }),
  );
}

export async function mountAgreementCatalogue(host, { request, openMeeting, isCurrent }) {
  const active = () => host.isConnected && isCurrent();
  if (!active()) return;
  host.innerHTML = `<h2>Histórico de acuerdos</h2><p class="comm-muted">Consulta el seguimiento por comunidad. La reunión y el acta solo se muestran si tienes acceso a la convocatoria.</p>
    <form class="comm-form">
      <div class="comm-filters">
        <label>Comunidad <select name="communityId"><option value="">Todas mis comunidades</option></select></label>
        <label>Tipo <select name="type">${options({ "": "Todos", ...types })}</select></label>
        <label>Estado <select name="status">${options(archiveOptions)}</select></label>
        <label>Desde <input type="date" name="from"></label>
        <label>Hasta <input type="date" name="to"></label>
        <label>Buscar <input name="q" type="search" maxlength="200" placeholder="Acuerdo o responsable"></label>
      </div>
    </form>
    <p class="comm-muted" role="status" data-agreement-message></p><div data-agreement-rows></div>`;
  const form = host.querySelector("form");
  const community = form.elements.namedItem("communityId");
  const message = host.querySelector("[data-agreement-message]");
  const rows = host.querySelector("[data-agreement-rows]");
  let generation = 0;
  async function refresh(success = "") {
    if (!active()) return;
    const current = ++generation;
    const query = new URLSearchParams(new form.ownerDocument.defaultView.FormData(form));
    rows.replaceChildren();
    message.textContent = success || "Cargando acuerdos…";
    try {
      const { communities, agreements } = await request(`/agreements?${query}`);
      if (!active() || current !== generation) return;
      const names = Object.fromEntries(communities.map((c) => [c.id, c.name]));
      community.innerHTML = options(
        { "": "Todas mis comunidades", ...names },
        query.get("communityId"),
      );
      rows.innerHTML = agreements.length
        ? `<div class="comm-board">${agreements.map((a) => recordView(a, { communityName: names[a.communityId] })).join("")}</div>`
        : '<p class="comm-muted">No hay acuerdos con estos filtros.</p>';
      message.textContent = `${success ? `${success} ` : ""}${agreements.length} ${agreements.length === 1 ? "acuerdo" : "acuerdos"}.`;
      bindRecords(host, { request, openMeeting, refresh, active });
    } catch (error) {
      if (active() && current === generation) errorMessage(message, error);
    }
  }
  function autoRefresh() {
    clearTimeout(autoRefresh.timer);
    autoRefresh.timer = setTimeout(() => void refresh(), 300);
  }
  form.addEventListener("input", autoRefresh);
  form.addEventListener("change", autoRefresh);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    clearTimeout(autoRefresh.timer);
    void refresh();
  });
  await refresh();
}

export async function mountMeetingAgreements(host, { request, postId, isCurrent }) {
  const active = () => host.isConnected && isCurrent();
  if (!active()) return;
  const path = `/posts/${id(postId)}/agreements`;
  host.innerHTML = `<h3>Acuerdos de la reunión</h3>
    <label><input type="checkbox" data-show-agreement-archive> Incluir archivados</label>
    <button class="secondary-button" type="button" data-refresh-agreements>Actualizar acuerdos</button>
    <p class="comm-muted" role="status" data-agreement-message></p>
    <div data-agreement-rows></div>`;
  const archive = host.querySelector("[data-show-agreement-archive]");
  const message = host.querySelector("[data-agreement-message]");
  const rows = host.querySelector("[data-agreement-rows]");
  let generation = 0;
  async function refresh(success = "") {
    if (!active()) return;
    const current = ++generation;
    rows.replaceChildren();
    message.textContent = success || "Cargando acuerdos…";
    try {
      const { agreements, canManage, blocked, registration, publishedMinutes } = await request(
        `${path}${archive.checked ? "?status=all" : ""}`,
      );
      if (!active() || current !== generation) return;
      rows.innerHTML = `${
        agreements.length
          ? agreements.map((a) => recordView(a, { publishedMinutes, inMeeting: true })).join("")
          : '<p class="comm-muted">No hay acuerdos registrados con este filtro.</p>'
      }
        ${canManage && blocked ? `<p class="comm-muted">${h(blocked)}</p>` : ""}
        ${
          registration
            ? `<details class="comm-callout"><summary>Registrar acuerdo adoptado</summary>
          <form class="comm-form" data-agreement-create>
            <p class="comm-muted">El texto del acuerdo y su seguimiento serán visibles para la comunidad. La app conserva el acta y el cómputo registrados; no certifica la validez del acuerdo.</p>
            <label>Texto del acuerdo <textarea name="text" maxlength="10000" rows="3" required></textarea></label>
            <div class="comm-form-grid">
              <label>Tipo <select name="type">${options(types)}</select></label>
              <label>Fecha del acuerdo <input type="date" name="date" value="${h(registration.date)}" required></label>
            </div>
            <label>Acta de origen <select name="minuteId" required><option value="">Elige una versión con el recuento actual</option>${minuteOptions(publishedMinutes.filter((file) => registration.minuteIds.includes(file.id)))}</select></label>
            <fieldset><legend>Cómo se cuenta cada opción</legend>
              ${registration.options
                .map(
                  (label, index) =>
                    `<label>${h(label)} <select name="position${index}" required>${options({ "": "Elige un grupo", ...positions }, registration.positions[index])}</select></label>`,
                )
                .join("")}
            </fieldset>
            ${trackingFields()}
            <div><button type="submit" class="primary-button">Registrar acuerdo</button></div>
            <p class="comm-error" role="alert"></p>
          </form>
        </details>`
            : ""
        }`;
      message.textContent = success;
      bindRecords(host, { request, refresh, active });
      const form = rows.querySelector("[data-agreement-create]");
      form?.addEventListener("submit", (event) => {
        event.preventDefault();
        runForm(
          form,
          async () => {
            await request(path, "POST", {
              text: value(form, "text"),
              type: value(form, "type"),
              date: value(form, "date"),
              minuteId: value(form, "minuteId"),
              responsible: value(form, "responsible"),
              targetDate: value(form, "targetDate"),
              positions: registration.options.map((_, index) => value(form, `position${index}`)),
            });
            if (active()) await refresh("Acuerdo registrado.");
          },
          active,
        );
      });
    } catch (error) {
      if (active() && current === generation) errorMessage(message, error);
    }
  }
  archive.addEventListener("change", () => void refresh());
  host.querySelector("[data-refresh-agreements]").addEventListener("click", () => void refresh());
  await refresh();
}
