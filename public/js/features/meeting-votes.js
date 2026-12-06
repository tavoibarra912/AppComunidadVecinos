const channels = { online: "En línea", room: "En sala", proxy: "Por delegación" };
const fmt = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 6 });

function options(post, h) {
  return post.poll.options
    .map(
      (label, index) =>
        `<label class="comm-check"><input type="${post.poll.multiple ? "checkbox" : "radio"}" name="choice" value="${index}" ${post.poll.multiple ? "" : "required"}>${h(label)}</label>`,
    )
    .join("");
}

export function meetingVoteView(post, { h, date }) {
  const vote = post.meetingVote;
  if (!vote || !post.poll) return "";
  const m = vote.stats?.majority;
  return `<section class="comm-poll"><h3>Votos en sala y delegaciones</h3>
    <p class="comm-muted">El primer voto de cada persona cuenta. Registrar o revocar una delegación no cambia un voto ya emitido.</p>
    ${
      vote.canRecordRoom && vote.roomVoters.length
        ? `<form data-meeting-room-vote>
      <label>Persona del censo<select name="voter" required><option value="">Selecciona una persona</option>${vote.roomVoters
        .map(
          (v) =>
            `<option value="${h(v.id)}">${h(v.name)}${v.withoutAccount ? " (sin cuenta)" : ""}</option>`,
        )
        .join("")}</select></label>
      <fieldset><legend>Voto emitido en sala</legend>${options(post, h)}</fieldset>
      <button type="submit" class="secondary-button">Registrar voto en sala</button>
    </form>`
        : ""
    }
    ${
      vote.canConfigureProxy
        ? `<form data-meeting-proxy-policy>
      <label>Avisar a partir de este máximo de representaciones <input name="warningLimit" type="number" min="1" max="10000" value="${h(String(vote.policy.warningLimit ?? ""))}" placeholder="Sin límite de aviso"></label>
      <label class="comm-check"><input type="checkbox" name="allowOtherInvitees" ${vote.policy.allowOtherInvitees ? "checked" : ""}>Permitir como representantes a otros invitados con cuenta</label>
      <button type="submit" class="secondary-button">Guardar reglas de delegación</button>
    </form>`
        : ""
    }
    ${
      vote.possibleProxies.length
        ? `<form data-meeting-proxy-grant>
      <label>Persona que te representará<select name="proxy" required><option value="">Selecciona una persona</option>${vote.possibleProxies
        .map((v) => `<option value="${h(v.id)}">${h(v.name)}</option>`)
        .join("")}</select></label>
      <label>Referencia del documento (opcional)<input name="reference" maxlength="500"></label>
      <button type="submit" class="secondary-button">Delegar mi voto</button>
    </form>`
        : ""
    }
    ${
      vote.proxies.length
        ? `<ul class="comm-participants">${vote.proxies
            .map(
              (v) =>
                `<li><div><strong>${h(v.principal)} → ${h(v.proxy)}</strong><p>${v.revokedAt ? `Revocada el ${h(date(v.revokedAt))}` : `Activa desde ${h(date(v.grantedAt))}`}${v.reference ? ` · ${h(v.reference)}` : ""}</p>
      ${v.canRevoke ? `<button type="button" class="secondary-button" data-meeting-proxy-revoke="${h(v.id)}">Revocar delegación</button>` : ""}
      ${v.canVote ? `<form data-meeting-proxy-ballot="${h(v.principalId)}"><fieldset><legend>Voto en representación de ${h(v.principal)}</legend>${options(post, h)}</fieldset><button type="submit" class="secondary-button">Emitir voto delegado</button></form>` : ""}</div></li>`,
            )
            .join("")}</ul>`
        : ""
    }
    ${
      vote.stats
        ? `<h4>Desglose consolidado</h4>
      <ul>${post.poll.options.map((label, i) => `<li>${h(label)}: ${fmt.format(vote.stats.counts[i])}</li>`).join("")}</ul>
      <p class="comm-muted">${Object.entries(vote.stats.byChannel)
        .map(([key, n]) => `${channels[key]}: ${fmt.format(n)}`)
        .join(" · ")}. Total del censo: ${fmt.format(vote.stats.censusTotal)}.</p>
      ${m ? `<p>${h(post.pollMajority)}: ${fmt.format(m.yes)} a favor, ${fmt.format(m.no)} en contra, ${fmt.format(m.abstention)} en abstención. Base de cálculo: ${fmt.format(m.denominator)} (${h(m.basis)}); se exige ${m.strict ? "más de " : "al menos "}${fmt.format(m.threshold)}. ${m.meetsThreshold ? "Alcanza" : "No alcanza"} el umbral numérico.</p>` : '<p class="comm-muted">No se calcula un umbral binario para estas opciones. Para calcularlo, usa «A favor», «En contra» y, si corresponde, «Abstención».</p>'}
      <p class="comm-muted">Este cálculo no declara adoptado ni válido un acuerdo.</p>`
        : ""
    }
    ${
      vote.channels?.length
        ? `<details><summary>Vía de registro de cada voto</summary><ul>${vote.channels
            .map(
              (v) =>
                `<li>${h(v.voter)} · ${h(channels[v.channel])} · ${fmt.format(v.weight)} de peso · ${h(date(v.at))}</li>`,
            )
            .join("")}</ul></details>`
        : ""
    }
  </section>`;
}

export function bindMeetingVotes(dialog, post, { action, request, refresh, toast }) {
  if (!post.meetingVote) return;
  const base = `/posts/${encodeURIComponent(post.id)}`;
  const formAction = (selector, handler) =>
    dialog.querySelectorAll(selector).forEach((form) =>
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const data = new FormData(form);
        action(() => handler(form, data), event.submitter);
      }),
    );
  const cast = async (path, voterId, data) => {
    const choices = data.getAll("choice").map(Number);
    if (!choices.length) throw new Error("Selecciona al menos una opción.");
    if (!window.confirm("¿Registrar este voto? Después no se puede cambiar.")) return;
    await request(`${base}/${path}`, "POST", { voterId, choices });
    await refresh();
    toast("Voto registrado.");
  };
  formAction("[data-meeting-room-vote]", (_form, data) =>
    cast("room-ballot", data.get("voter"), data),
  );
  formAction("[data-meeting-proxy-ballot]", (form, data) =>
    cast("proxy-ballot", form.dataset.meetingProxyBallot, data),
  );
  formAction("[data-meeting-proxy-policy]", async (_form, data) => {
    await request(`${base}/proxy-policy`, "PUT", {
      warningLimit: data.get("warningLimit") ? Number(data.get("warningLimit")) : null,
      allowOtherInvitees: data.has("allowOtherInvitees"),
    });
    await refresh();
    toast("Reglas de delegación guardadas.");
  });
  formAction("[data-meeting-proxy-grant]", async (_form, data) => {
    const result = await request(`${base}/proxies`, "POST", {
      proxyId: data.get("proxy"),
      reference: data.get("reference"),
    });
    await refresh();
    toast(result.warning || "Delegación registrada.");
  });
  dialog.querySelectorAll("[data-meeting-proxy-revoke]").forEach((button) =>
    button.addEventListener("click", () =>
      action(async () => {
        await request(
          `${base}/proxies/${encodeURIComponent(button.dataset.meetingProxyRevoke)}`,
          "DELETE",
        );
        await refresh();
        toast("Delegación revocada.");
      }, button),
    ),
  );
}
