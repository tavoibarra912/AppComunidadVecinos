import { db } from "./db.js";
import { detail, pollRule, votingCensus } from "./communication-store.js";
import { meetingAttendanceTransferred, readMeetingAttendance } from "./meeting-attendance.js";
import { meetingNoticeSnapshot } from "./meeting-notice.js";
import { meetingProxyHistory, meetingVoteSummary } from "./meeting-votes.js";
import { electionResultsForMinutes } from "./meeting-elections.js";
import { NOTICE_TYPES } from "../public/js/features/meeting-notice-rules.js";

const date = new Intl.DateTimeFormat("es-ES", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Madrid",
});
const when = (value) => (Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "");
const number = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 6 });
const display = (value) => number.format(value);
const percent = (value) => (value == null ? "no disponible" : `${display(value)} %`);
const bullets = (lines) => lines.map((line) => `- ${line}`).join("\n");
const modalities = {
  in_person: "presencial",
  remote: "telemática",
  represented: "representada",
  unspecified: "modalidad no registrada",
};
const majorities = {
  simple: "Simple",
  absoluta: "Absoluta",
  tres_quintos: "Tres quintos",
  unanimidad: "Unanimidad",
};

function readLegacyAttendance(details) {
  const attendees = (details.recipients || []).filter((row) => row.attended);
  return {
    attendees: attendees.length
      ? [
          "Asistencia registrada (registro histórico sin modalidad):",
          ...attendees.map((r) => r.name),
        ]
      : ["No consta asistencia registrada. Las confirmaciones de invitación no son asistencia."],
    quorum: ["No consta un cómputo de quórum."],
  };
}

function quorumTotals(totals) {
  if (!totals) return ["No consta un censo congelado para este cómputo."];
  const { people, coefficients } = totals;
  return [
    `Personas del censo: ${people.present} presentes y ${people.represented} representadas, de ${people.total} (${percent(people.percent)}); ${people.pending} sin registrar.`,
    ...(coefficients
      ? [
          `Cuotas: ${percent(coefficients.present)} presentes y ${percent(coefficients.represented)} representadas; ${percent(coefficients.percent)} sobre las cuotas del censo.`,
          ...(coefficients.missing
            ? [`Inmuebles con cuota no disponible: ${coefficients.missing}.`]
            : []),
          ...(coefficients.unassigned
            ? [`Inmuebles con titulares sin identificar: ${coefficients.unassigned}.`]
            : []),
        ]
      : []),
  ];
}

function attendanceLines(post, actor, details) {
  if (meetingAttendanceTransferred(post.id)) {
    return {
      attendees: ["No consta asistencia disponible en el ámbito de esta reunión."],
      quorum: ["No consta un cómputo de quórum disponible en este ámbito."],
    };
  }
  const data = readMeetingAttendance(post, actor);
  if (!data) return readLegacyAttendance(details);
  const names = new Map(data.participants.map((p) => [p.id, p.name]));
  const attendees = data.participants
    .filter((p) => p.attended)
    .map((p) => {
      const representative = names.get(p.representation?.representativeId);
      return `${p.name} (${modalities[p.mode] || "modalidad no registrada"}${representative ? ` por ${representative}` : ""})`;
    });
  const record = data.recordedQuorum;
  const quorum = record
    ? [
        `Convocatoria de constitución registrada: ${record.call === "first" ? "primera" : "segunda"}; asunto: ${record.matter}.`,
        `Fecha del registro: ${when(record.recordedAt)}.`,
        ...quorumTotals(record.totals),
      ]
    : ["No consta la convocatoria de constitución.", ...quorumTotals(data.totals)];
  if (record) {
    const thresholds = record.thresholds[record.call];
    if (thresholds.peoplePercent != null)
      quorum.push(`Umbral registrado para personas: ${percent(thresholds.peoplePercent)}.`);
    if (thresholds.coefficientPercent != null)
      quorum.push(`Umbral registrado para cuotas: ${percent(thresholds.coefficientPercent)}.`);
    if (thresholds.peoplePercent == null && thresholds.coefficientPercent == null)
      quorum.push("No constan umbrales registrados para esta convocatoria.");
  }
  return {
    attendees: attendees.length
      ? attendees
      : ["No consta asistencia registrada. Las confirmaciones de invitación no son asistencia."],
    quorum,
  };
}

function votingLines(post, details, readVoting) {
  if (post.poll?.type !== "vote") return ["No consta ninguna votación de acuerdos."];
  if (meetingAttendanceTransferred(post.id))
    return ["No constan resultados disponibles en este ámbito."];
  const { question, options } = post.poll;
  const ballots = db
    .prepare(
      "SELECT userId,choices,weight,weightFrozen FROM communication_ballots WHERE postId=? ORDER BY rowid",
    )
    .all(post.id);
  const responses = options.map(() => 0);
  for (const ballot of ballots)
    for (const choice of JSON.parse(ballot.choices)) responses[choice]++;
  const stats = readVoting(post);
  const weightCanBeRead =
    !!stats ||
    post.poll.electorate !== "owners" ||
    !!votingCensus(post) ||
    ballots.every((ballot) => ballot.weightFrozen);
  const weighted = weightCanBeRead && details.pollResults?.weighted;
  const counts = stats?.counts ?? (weighted ? details.pollResults.counts : null);
  const unit = stats ? pollRule(post).unidad : null;
  const lines = [
    `Votación: ${question}`,
    `Votos registrados: ${ballots.length}.`,
    ...options.map(
      (option, i) =>
        `${option}: ${responses[i]} selección(es)${counts ? `; peso contabilizado: ${display(counts[i])}` : ""}.`,
    ),
    ...(post.poll.votingRule?.mayoriaOrdinaria && details.pollMajority
      ? [`Mayoría configurada: ${details.pollMajority}.`]
      : []),
  ];
  if (stats) {
    lines.push(
      `Cómputo: ${unit}; peso del censo congelado: ${display(stats.censusTotal)}.`,
      `Vías registradas: en línea ${stats.byChannel.online}, en sala ${stats.byChannel.room}, por delegación ${stats.byChannel.proxy}.`,
    );
    if (stats.majority) {
      const m = stats.majority;
      lines.push(
        `Mayoría exigida: ${majorities[m.type] || m.type}. Denominador: ${display(m.denominator)} (${m.basis}).`,
        `Peso a favor: ${display(m.yes)}; en contra: ${display(m.no)}; abstención: ${display(m.abstention)}.`,
        `Umbral: ${m.strict ? "más de " : "al menos "}${display(m.threshold)}. ${
          m.denominator > 0
            ? m.meetsThreshold
              ? "El recuento alcanza el umbral numérico."
              : "El recuento no alcanza el umbral numérico."
            : "No se puede comparar con un denominador de cero."
        }`,
      );
    } else {
      lines.push("No consta una comparación numérica de mayoría para estas opciones.");
    }
  } else {
    if (!weightCanBeRead)
      lines.push("No consta suficiente evidencia congelada para reproducir los pesos históricos.");
    lines.push("No consta un desglose consolidado por vía ni una comparación numérica de mayoría.");
  }
  return lines;
}

function electionsLines(post) {
  const elections = electionResultsForMinutes(post.id);
  if (!elections.length) return ["No constan elecciones cerradas en esta reunión."];
  return elections.flatMap((election) => [
    `${election.roleName}: ${election.seats} puesto(s); ${election.rounds.length} vuelta(s); ${election.vacantSeats} vacante(s).`,
    ...election.rounds.flatMap((round) => [
      `Vuelta ${round.round}: ${display(round.weight)} de peso registrado; ${display(round.blankWeight)} en blanco.`,
      ...round.candidates.map((candidate) => `${candidate.name}: ${display(candidate.weight)} de peso.`),
    ]),
    ...election.mandates.map((mandate) =>
      `Mandato de ${mandate.name}: del ${mandate.startsOn} al ${mandate.endsOn}.`,
    ),
  ]);
}

// Adaptador de lectura: los módulos de convocatoria, quórum y votaciones son
// dueños de sus cálculos. Las variantes históricas dejan constancia de los huecos.
export function draftMinutesText(
  post,
  actor,
  {
    readNotice = meetingNoticeSnapshot,
    readAttendance = attendanceLines,
    readVoting = meetingVoteSummary,
  } = {},
) {
  const details = detail(post, actor);
  const notice = readNotice(post);
  const record = notice || { ...post, ...post.meeting };
  const publishedAt =
    notice?.publishedAt ||
    db
      .prepare(
        "SELECT createdAt FROM communication_audit WHERE postId=? AND action='published' ORDER BY createdAt LIMIT 1",
      )
      .get(post.id)?.createdAt;
  const attendance = readAttendance(post, actor, details) || readLegacyAttendance(details);
  const pending = (post.meeting?.tasks || []).filter((task) => !task.done);
  const proxies = meetingProxyHistory(post);
  return [
    "DATOS DE LA CONVOCATORIA",
    [
      `Comunidad: ${notice?.communityName || details.communityName}`,
      `Reunión: ${record.title}`,
      ...(when(publishedAt) ? [`Distribución registrada: ${when(publishedAt)}`] : []),
      ...(notice?.notice?.type
        ? [`Tipo: ${NOTICE_TYPES[notice.notice.type] || notice.notice.type}`]
        : []),
      `Inicio convocado: ${when(record.startsAt) || "No consta"}`,
      `Fin previsto: ${when(record.endsAt) || "No consta"}`,
      ...(when(notice?.secondCallAt)
        ? [`Segunda convocatoria prevista: ${when(notice.secondCallAt)}`]
        : []),
      ...(record.location ? [`Lugar: ${record.location}`] : []),
      ...(record.url ? ["La convocatoria incluía una opción de videollamada."] : []),
      ...(record.body ? [`Contenido: ${record.body}`] : []),
    ].join("\n"),
    "ORDEN DEL DÍA",
    record.agenda || "No consta.",
    "ASISTENTES",
    bullets(attendance.attendees),
    "QUÓRUM",
    bullets(attendance.quorum),
    "VOTACIONES Y RESULTADOS REGISTRADOS",
    bullets(votingLines(post, details, readVoting)),
    "DELEGACIONES DE VOTO",
    proxies.length
      ? bullets(proxies.map((proxy) =>
          `${proxy.principal} → ${proxy.proxy}; registrada el ${when(proxy.grantedAt)}${proxy.revokedAt ? `; revocada el ${when(proxy.revokedAt)}` : ""}.`,
        ))
      : "No constan delegaciones en la app.",
    "ELECCIONES Y MANDATOS",
    bullets(electionsLines(post)),
    "TAREAS PENDIENTES",
    pending.length
      ? bullets(
          pending.map(
            (t) =>
              `${t.title} · ${t.responsible || "Sin responsable"}${when(t.dueAt) ? ` · ${when(t.dueAt)}` : ""}`,
          ),
        )
      : "No constan tareas pendientes.",
  ].join("\n\n");
}
