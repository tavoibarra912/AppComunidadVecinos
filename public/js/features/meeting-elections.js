import { api } from "../api.js";
import { escapeHtml as h } from "../html.js";

const request = api.communication;
const weight = (value) =>
  new Intl.NumberFormat("es-ES", { maximumFractionDigits: 7 }).format(value);
const labels = {
  nominations: "Candidaturas abiertas",
  voting: "Votación abierta",
  runoff_pending: "Segunda vuelta pendiente",
  closed: "Cerrada",
};
const submit = (label) => `<button type="submit" class="secondary-button">${label}</button>`;

function roleForm(role) {
  return `<form class="comm-form-grid" data-op="role" data-role-id="${h(role?.id || "")}">
    <label>Nombre del cargo<input name="name" value="${h(role?.name || "")}" maxlength="100" required></label>
    <label>Número de puestos<input name="seats" type="number" min="1" max="20" value="${h(role?.seats || 1)}" required></label>
    <label class="comm-check"><input name="active" type="checkbox" ${role?.active === false ? "" : "checked"}>Disponible para nuevas elecciones</label>
    <div>${submit(role ? "Guardar cargo" : "Añadir cargo")}</div>
  </form>`;
}

function createForm(roles, elections, units) {
  const pending = roles.filter(
    (role) => role.active && !elections.some((e) => e.roleId === role.id),
  );
  if (!pending.length) return '<p class="comm-muted">No hay cargos disponibles para convocar.</p>';
  return `<form class="comm-form-grid" data-op="create">
    <label>Cargo<select name="roleId">${pending.map((role) => `<option value="${h(role.id)}">${h(role.name)} · ${role.seats} puesto(s)</option>`).join("")}</select></label>
    <label>Método<select name="method"><option value="plurality">Más votados</option><option value="absolute">Mayoría absoluta y segunda vuelta (1 puesto)</option></select></label>
    <label>Empate en el último puesto (método «Más votados»)<select name="tieRule"><option value="pending">Dejar el puesto pendiente</option><option value="runoff">Segunda vuelta si el empate es en la primera</option></select></label>
    <label>Peso<select name="weightUnit"><option value="account">Un punto por cuenta</option>${units.includes("coefficient") ? '<option value="coefficient">Cuota individual de copropiedad</option>' : ""}</select></label>
    <label>Inicio del mandato<input type="date" name="termStart" required></label>
    <label>Fin del mandato<input type="date" name="termEnd" required></label>
    <label class="comm-check"><input type="checkbox" name="manualClose">Mantener la votación abierta después de la reunión (cierre manual)</label>
    <div>${submit("Abrir candidaturas")}</div>
  </form>`;
}

function roundResult(round) {
  return `<section><h5>Vuelta ${round.round}: ${round.criterion === "absolute" ? "mayoría absoluta" : "mayor peso"}</h5>
    <p>${round.ballots} voto(s) · Peso emitido: ${weight(round.weight)} · En blanco: ${round.blankVotes} voto(s), peso ${weight(round.blankWeight)}.</p>
    ${round.majorityOver === null ? "" : `<p>Se exige superar ${weight(round.majorityOver)} (la mitad del peso emitido, incluido el voto en blanco).</p>`}
    <ul>${round.candidates.map((c) => `<li>${h(c.name)} · ${c.votes} voto(s), peso ${weight(c.weight)}</li>`).join("")}</ul>
  </section>`;
}

function electionResult(election) {
  const { result } = election;
  if (!result) return "";
  const people = (ids) =>
    ids
      .map((id) => h(election.candidates.find((candidate) => candidate.id === id)?.name || ""))
      .join(", ");
  return `${result.rounds.map(roundResult).join("")}
    ${result.elected.length ? `<p><strong>${election.status === "closed" ? "Puestos asignados por el cómputo" : "Puestos en cabeza, pendientes de cierre"}:</strong> ${people(result.elected)}.</p>` : ""}
    ${result.runoff.length ? `<p><strong>Finalistas de la segunda vuelta:</strong> ${people(result.runoff)}.</p>` : ""}
    ${result.tied.length && !result.runoff.length ? `<p><strong>Empate sin resolver:</strong> ${people(result.tied)}.</p>` : ""}
    ${election.status === "closed" && result.vacantSeats ? `<p>Puestos sin asignar: ${result.vacantSeats}.</p>` : ""}`;
}

function electionView(election, model) {
  const {
    id,
    roleName,
    seats,
    method,
    tieRule,
    termStart,
    termEnd,
    weightUnit,
    self,
    status,
    round,
  } = election;
  const form = (op, contents, label, activeRound = "") =>
    `<form data-op="${op}" data-election-id="${h(id)}" data-round="${activeRound}">${contents}${submit(label)}</form>`;
  const manage = model.available && model.started && model.canManage;
  const candidateControls =
    !model.available || !self || status !== "nominations"
      ? ""
      : self.nominated
        ? form("withdraw", "", "Retirar mi candidatura")
        : form(
            "nominate",
            `<label>Ficha del censo<select name="ownerId">${self.profiles.map((profile) => `<option value="${h(profile.ownerId)}">${h(profile.name)}</option>`).join("")}</select></label>
        <label class="comm-check"><input type="checkbox" name="accepted" required>Acepto presentar mi candidatura y que mi nombre figure en la elección</label>`,
            "Presentar mi candidatura",
          );
  const ballot =
    model.available && model.started && self && status === "voting"
      ? self.voted
        ? "<p>Ya has votado en esta vuelta.</p>"
        : form(
            "ballot",
            `<label>Candidatura<select name="candidateId" required><option value="">Selecciona una opción</option>${election.choices.map((choice) => `<option value="${h(choice.id)}">${h(choice.name)}</option>`).join("")}<option value="blank">Voto en blanco</option></select></label>
          <p>Tu voto tiene un peso de ${weight(self.weight)} y no se puede cambiar.</p>`,
            "Emitir voto",
            round,
          )
      : "";
  const action =
    manage && status === "voting"
      ? form("close", "", `Cerrar vuelta ${round} y calcular`, round)
      : manage && status === "runoff_pending"
        ? form("open", "", "Abrir segunda vuelta", 2)
        : manage && status === "nominations" && election.candidates.length
          ? form("open", "", "Cerrar candidaturas y abrir primera vuelta", 1)
          : "";
  return `<section class="comm-callout">
    <h4>${h(roleName)} · ${seats} puesto(s)</h4>
    <p>${labels[status]}${status === "voting" ? ` · Vuelta ${round}` : ""} · Mandato: ${h(termStart)} a ${h(termEnd)}.</p>
    <p>${method === "absolute" ? "Primera vuelta: más de la mitad del peso emitido (incluidos votos en blanco). Si no se alcanza, pasan los dos primeros y todos los empatados en el corte, si hay votos a candidatos. Segunda vuelta: mayor peso." : "Se ordenan los candidatos con votos por peso y se asignan los puestos disponibles."} ${tieRule === "runoff" && method === "plurality" ? "El empate en el corte de la primera vuelta pasa a una segunda vuelta." : "El empate en el corte que no tenga segunda vuelta deja puestos sin asignar."} ${weightUnit === "coefficient" ? "Peso: cuota individual del censo; los porcentajes no indicados se reparten por igual sobre la parte restante. No se transfieren cuotas." : "Peso: un punto por cuenta."}</p>
    <p><strong>Candidaturas aceptadas:</strong> ${election.candidates.map((c) => h(c.name)).join(", ") || "Ninguna."}</p>
    ${candidateControls}${ballot}${action}${electionResult(election)}
  </section>`;
}

function render(model) {
  const settings = !model.canManage
    ? ""
    : `<details>
    <summary>Configurar catálogo de cargos</summary>
    ${model.roles.map(roleForm).join("")}${roleForm()}
  </details>`;
  const convene = model.canManage
    ? !model.available
      ? '<p class="comm-muted">La reunión no admite operaciones electorales en su fase actual.</p>'
      : !model.censusAvailable
        ? '<p class="comm-muted">No hay censo congelado. Convoca una nueva reunión para celebrar elecciones.</p>'
        : `<details><summary>Convocar elección por cargo</summary>${createForm(model.roles, model.elections, model.weightUnits)}</details>`
    : "";
  const history = model.mandates.length
    ? `<details><summary>${model.canManage ? "Histórico de mandatos de la comunidad" : "Mis mandatos"}</summary>
      <ul>${model.mandates.map((item) => `<li><strong>${h(item.roleName)}</strong> · ${h(item.name)} · ${h(item.startsOn)} a ${h(item.endsOn)}</li>`).join("")}</ul>
      </details>`
    : "";
  return `<p class="comm-muted">${h(model.notice)}</p>${settings}${convene}${history}
    ${model.elections.map((election) => electionView(election, model)).join("") || '<p class="comm-muted">Todavía no hay elecciones convocadas.</p>'}`;
}

export function mountMeetingElections(panel, post, isCurrent) {
  if (!panel || panel.querySelector("[data-meeting-elections]")) return;
  const meeting = `/posts/${encodeURIComponent(post.id)}/elections`;
  const roles = `/communities/${encodeURIComponent(post.communityId)}/election-roles`;
  const section = panel.ownerDocument.createElement("section");
  section.dataset.meetingElections = "";
  section.setAttribute("aria-label", "Elecciones de cargos");
  section.innerHTML = `<h3>Elecciones de cargos</h3>
    <button type="button" class="secondary-button" data-election-refresh>Actualizar elecciones</button>
    <div data-election-content></div>
    <p data-election-message class="comm-error" role="status">Cargando elecciones…</p>`;
  panel.append(section);
  const content = section.querySelector("[data-election-content]");
  const message = section.querySelector("[data-election-message]");
  const current = () => section.isConnected && isCurrent();
  const refresh = async () => {
    const model = await request(meeting);
    if (current()) {
      content.innerHTML = render(model);
      message.textContent = "";
    }
  };
  const showError = (error) => {
    if (current()) message.textContent = error.message || "No se pudo completar la operación.";
  };
  let busy = false;
  const refreshButton = section.querySelector("[data-election-refresh]");
  const reload = async () => {
    if (busy || !current()) return;
    busy = true;
    refreshButton.disabled = true;
    message.textContent = "Cargando elecciones…";
    try {
      await refresh();
    } catch (error) {
      showError(error);
    } finally {
      refreshButton.disabled = false;
      busy = false;
    }
  };
  void reload();
  refreshButton.addEventListener("click", reload);
  section.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!form.dataset.op) return;
    event.preventDefault();
    if (busy || !current()) return;
    const field = (name) => form.elements.namedItem(name);
    const value = (name) => field(name).value;
    const op = form.dataset.op;
    const path = `${meeting}/${encodeURIComponent(form.dataset.electionId || "")}`;
    const round = Number(form.dataset.round);
    if (
      ["ballot", "open", "close"].includes(op) &&
      !window.confirm(
        {
          ballot: "¿Confirmas tu voto? Una vez emitido no se puede cambiar.",
          open:
            round === 1
              ? "¿Cerrar las candidaturas y abrir la votación?"
              : "¿Abrir la segunda vuelta?",
          close: "¿Cerrar esta vuelta? Ya no se admitirán votos en ella.",
        }[op],
      )
    )
      return;
    busy = true;
    const button = event.submitter;
    if (button) button.disabled = true;
    message.textContent = "";
    try {
      if (op === "role") {
        const id = form.dataset.roleId;
        await request(id ? `${roles}/${encodeURIComponent(id)}` : roles, id ? "PUT" : "POST", {
          name: value("name"),
          seats: Number(value("seats")),
          active: field("active").checked,
        });
      } else if (op === "create") {
        await request(meeting, "POST", {
          ...Object.fromEntries(new FormData(form)),
          manualClose: field("manualClose").checked,
        });
      } else if (op === "nominate") {
        await request(`${path}/candidacy`, "POST", {
          ownerId: value("ownerId"),
          accepted: field("accepted").checked,
        });
      } else if (op === "withdraw") {
        await request(`${path}/candidacy`, "DELETE");
      } else if (op === "ballot") {
        await request(`${path}/ballot`, "POST", {
          round,
          candidateId: value("candidateId") === "blank" ? null : value("candidateId"),
        });
      } else if (op === "open" || op === "close") {
        await request(`${path}/${op}`, "POST", { round });
      }
      await refresh();
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  });
}
