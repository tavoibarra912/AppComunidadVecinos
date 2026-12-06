import {
  DEFAULT_SECOND_CALL_MINUTES,
  MAX_NOTICE_DAYS,
  NOTICE_TEMPLATES,
  NOTICE_TIME_ZONE,
  NOTICE_TYPES,
  noticeDate,
  noticeDefaultDays,
  noticeMinimumDays,
  noticeMinimumSecondCall,
  noticeSecondCallTimingError,
  noticeTiming,
  noticeTimingWarning,
} from "./meeting-notice-rules.js";

export function meetingNoticeEditorFields({ notice, community, issued }) {
  const type = notice?.type || "ordinary";
  const regime = community?.regimen;
  const minimum = noticeMinimumDays(type, regime);
  const defaultDays = noticeDefaultDays(type, regime, community?.convocatorias);
  return `<label class="comm-check"><input name="formalNotice" type="checkbox" ${notice ? "checked" : ""} ${issued ? "disabled" : ""}>Emitir convocatoria formal</label>
    <fieldset id="comm-meeting-notice-fields" ${issued && notice ? "disabled" : ""} ${notice ? "" : "hidden"}>
      <legend>Convocatoria formal</legend>
      <div class="comm-form-grid">
        <label>Tipo de junta<select name="noticeType">${Object.entries(NOTICE_TYPES)
          .map(
            ([id, label]) =>
              `<option value="${id}" ${id === type ? "selected" : ""}>${label}</option>`,
          )
          .join("")}</select></label>
        <label>Plazo de referencia (días naturales)<input name="noticeMinimumDays" type="number" min="${minimum}" max="${MAX_NOTICE_DAYS}" value="${notice?.minimumDays ?? defaultDays}" required></label>
        <label>Segunda convocatoria (minutos después de la primera)<input name="noticeSecondCallMinutes" type="number" min="${noticeMinimumSecondCall(regime)}" max="14400" value="${notice?.secondCallMinutes ?? DEFAULT_SECOND_CALL_MINUTES}" aria-describedby="comm-notice-second-call-error" required></label>
      </div>
      <p class="comm-warning" id="comm-notice-second-call-error" aria-live="polite" hidden></p>
      ${issued ? "<p>La convocatoria ya está distribuida. Para rectificarla, cancélala y crea otra; se conservará el histórico.</p>" : '<button type="button" class="secondary-button" data-apply-notice-template>Usar plantilla del tipo de junta</button><p class="comm-muted">El orden del día de la plantilla se puede editar. Para referenciar adjuntos en el PDF, guarda primero un borrador, sube los documentos y luego publica.</p>'}
      <p class="comm-warning" data-notice-timing-warning aria-live="polite"></p>
    </fieldset>`;
}

export function bindMeetingNoticeEditor(form, getCommunity, { notice, issued } = {}) {
  const f = form.elements;
  const fields = form.querySelector("#comm-meeting-notice-fields");
  const secondCallWarning = fields.querySelector("#comm-notice-second-call-error");
  const lockedNotice = issued ? notice : null;
  const defaultDays = () => {
    const community = getCommunity();
    return noticeDefaultDays(f.noticeType.value, community?.regimen, community?.convocatorias);
  };
  let lastDefault = defaultDays();
  function updateTiming() {
    const active = f.type.value === "meeting" && f.formalNotice.checked;
    fields.hidden = !active;
    const secondCallError =
      active && !issued
        ? noticeSecondCallTimingError(
            f.startsAt.value,
            f.endsAt.value,
            f.noticeSecondCallMinutes.valueAsNumber,
          )
        : "";
    f.noticeSecondCallMinutes.setCustomValidity(secondCallError);
    if (secondCallWarning.textContent !== secondCallError)
      secondCallWarning.textContent = secondCallError;
    secondCallWarning.hidden = !secondCallError;
    const minimum = lockedNotice?.minimumDays ?? Number(f.noticeMinimumDays.value);
    const effectiveAt = Math.max(new Date(f.publishAt.value).getTime(), Date.now());
    const timing =
      lockedNotice?.timing ||
      (Number.isFinite(effectiveAt) &&
        noticeTiming(
          new Date(f.startsAt.value).toJSON(),
          new Date(effectiveAt).toISOString(),
          minimum,
        ));
    const warning = active ? noticeTimingWarning(timing, minimum) : "";
    form.querySelectorAll("[data-notice-timing-warning]").forEach((el) => {
      if (el.textContent !== warning) el.textContent = warning;
      el.hidden = !warning;
    });
  }
  function updateDefaults(typeChanged = false) {
    if (!issued) {
      const regime = getCommunity()?.regimen;
      const type = f.noticeType.value;
      const nextDefault = defaultDays();
      if (typeChanged || (!notice && f.noticeMinimumDays.value === String(lastDefault)))
        f.noticeMinimumDays.value =
          (notice?.type === type ? notice.minimumDays : undefined) ?? nextDefault;
      lastDefault = nextDefault;
      f.noticeMinimumDays.min = noticeMinimumDays(type, regime);
      f.noticeSecondCallMinutes.min = noticeMinimumSecondCall(regime);
    }
    updateTiming();
  }
  form.addEventListener("input", updateTiming);
  f.communityId.addEventListener("change", () => updateDefaults());
  f.noticeType.addEventListener("change", () => updateDefaults(true));
  for (const field of [f.formalNotice, f.type]) field.addEventListener("change", updateTiming);
  form.querySelector("[data-apply-notice-template]")?.addEventListener("click", () => {
    const agenda = f.meetingAgenda;
    if (agenda.value.trim() && !window.confirm("¿Reemplazar el orden del día por la plantilla?"))
      return;
    agenda.value = NOTICE_TEMPLATES[f.noticeType.value];
    agenda.dispatchEvent(new agenda.ownerDocument.defaultView.Event("input", { bubbles: true }));
    agenda.focus();
  });
  updateTiming();
}

export function meetingNoticeCallout(post, canSeeDistribution, h) {
  const notice = post.meeting?.notice;
  if (!notice) return "";
  const id = encodeURIComponent(post.id);
  const second = new Date(Date.parse(post.startsAt) + notice.secondCallMinutes * 60000);
  const warning = noticeTimingWarning(notice.timing, notice.minimumDays);
  const distribution =
    post.distributed && canSeeDistribution
      ? `<details data-meeting-notice-distribution="${id}"><summary>Constancia de distribución</summary><div data-notice-distribution-content aria-live="polite"></div></details>`
      : "";
  return `<section class="comm-callout"><h3>Convocatoria formal · ${h(NOTICE_TYPES[notice.type])}</h3>
    <p>Primera convocatoria: ${h(noticeDate(post.startsAt))} (${NOTICE_TIME_ZONE}).<br>Segunda convocatoria: ${h(noticeDate(second))}, si no se reúne el quórum exigible en la primera.</p>
    ${warning ? `<p class="comm-warning">${h(warning)}</p>` : ""}
    ${post.status === "cancelled" ? '<p class="comm-warning">Convocatoria cancelada.</p>' : ""}
    ${post.distributed ? `<p><a href="/api/communications/posts/${id}/meeting-notice.pdf" download>Descargar PDF de la convocatoria emitida</a></p>` : "<p>El PDF y la constancia estarán disponibles después de distribuir la convocatoria.</p>"}
    ${distribution}</section>`;
}

const channelNames = { email: "Correo", sms: "SMS", whatsapp: "WhatsApp" };
const deliveryStates = {
  pending: "Pendiente",
  sending: "Procesando",
  accepted: "Aceptado por el proveedor",
  skipped: "Omitido",
  failed: "Fallido",
  uncertain: "Respuesta incierta",
  cancelled: "Cancelado",
  not_queued: "No encolado",
};
function distributionView(data, h) {
  const read = data.accounts.filter((account) => account.readAt).length;
  const rows = data.accounts
    .map(
      (account) => `<tr><td>${h(account.name)}</td>
    <td>${account.readAt ? h(noticeDate(account.readAt)) : "Pendiente de lectura"}</td>
    <td>${account.receiptAt ? h(noticeDate(account.receiptAt)) : data.receiptRequired ? "Pendiente" : "No solicitada"}</td>
    <td>${account.channels.map((d) => `${h(channelNames[d.channel] || d.channel)}: ${h(deliveryStates[d.state] || d.state)}${d.updatedAt ? ` (${h(noticeDate(d.updatedAt))})` : ""}`).join("<br>") || "No solicitados"}</td></tr>`,
    )
    .join("");
  return `<p>Publicada en la app: ${h(noticeDate(data.publishedAt))} (${NOTICE_TIME_ZONE}). ${data.accounts.length} cuentas destinatarias · ${read} con lectura registrada · ${data.accounts.length - read} pendientes de lectura.</p>
    <p class="comm-muted">El aviso en la app, la lectura y la confirmación son registros distintos. La aceptación de un proveedor no acredita entrega ni notificación fehaciente.</p>
    ${rows ? `<div class="comm-table-wrap"><table><thead><tr><th>Cuenta</th><th>Primera lectura</th><th>Confirmación</th><th>Canales externos</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
    <h4>Perfiles sin cuenta activa al publicar (${data.withoutAccount.length})</h4>
    ${data.withoutAccount.length ? `<p>Pendientes de notificación fuera de la app. La administración debe gestionar ese aviso por otra vía.</p><ul>${data.withoutAccount.map((profile) => `<li>${h(profile.name)} · ${profile.profileType === "owner" ? "Titular del censo" : "Inquilino"}</li>`).join("")}</ul>` : "<p>No se registraron perfiles sin cuenta activa para esta convocatoria.</p>"}`;
}

export function bindMeetingNoticeCallout(dialog, request, h) {
  const details = dialog.querySelector("[data-meeting-notice-distribution]");
  details?.addEventListener("toggle", async () => {
    if (!details.open) return;
    const target = details.querySelector("[data-notice-distribution-content]");
    target.textContent = "Cargando constancia…";
    try {
      const result = await request(
        `/posts/${details.dataset.meetingNoticeDistribution}/meeting-notice/distribution`,
      );
      target.innerHTML = distributionView(result, h);
    } catch (error) {
      target.textContent = error.message || "No se pudo consultar la constancia.";
    }
  });
}
