// Compartido por el editor y el servidor para contar días naturales igual,
// aunque el navegador o el servidor estén en otra zona horaria.
export const NOTICE_TIME_ZONE = "Europe/Madrid";
export const NOTICE_TYPES = Object.freeze({
  ordinary: "Ordinaria",
  extraordinary: "Extraordinaria",
  urgent: "Urgente",
});
export const NOTICE_TEMPLATES = Object.freeze({
  ordinary:
    "1. Constitución de la junta y comprobación de asistentes y representaciones.\n2. Lectura y aprobación, si procede, del acta anterior.\n3. Examen y aprobación de cuentas y presupuesto.\n4. Renovación de cargos, si procede.\n5. Ruegos y preguntas.",
  extraordinary:
    "1. Constitución de la junta y comprobación de asistentes y representaciones.\n2. Exposición del asunto que motiva la convocatoria.\n3. Deliberación y votación de las propuestas incluidas en el orden del día.",
  urgent:
    "1. Constitución de la junta y comprobación de asistentes y representaciones.\n2. Exposición del motivo de urgencia.\n3. Deliberación y votación de las medidas urgentes propuestas.",
});
export const noticeMinimumDays = (type, regime) =>
  type === "ordinary" && regime !== "asociacion" ? 6 : 0;
export const MAX_NOTICE_DAYS = 365;
export function noticeDefaultDays(type, regime, configuredDays) {
  const minimum = noticeMinimumDays(type, regime);
  const days = configuredDays?.[type];
  return Number.isInteger(days) && days >= minimum && days <= MAX_NOTICE_DAYS ? days : minimum;
}

export const noticeMinimumSecondCall = (regime) => (regime === "asociacion" ? 1 : 30);
export const DEFAULT_SECOND_CALL_MINUTES = 30;

export function noticeSecondCallTimingError(startsAt, endsAt, secondCallMinutes) {
  const starts = Date.parse(startsAt);
  const ends = Date.parse(endsAt);
  return Number.isFinite(starts) &&
    Number.isFinite(ends) &&
    Number.isInteger(secondCallMinutes) &&
    starts + secondCallMinutes * 60000 >= ends
    ? "La segunda convocatoria debe ser anterior a la hora de fin programada de la junta."
    : "";
}

const calendarDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: NOTICE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function localDay(instant) {
  const parts = Object.fromEntries(
    calendarDate.formatToParts(instant).map((p) => [p.type, p.value]),
  );
  return Date.parse(`${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T00:00:00Z`);
}
export function noticeTiming(startsAt, effectiveAt, minimumDays) {
  const first = Date.parse(startsAt),
    issued = Date.parse(effectiveAt);
  if (!Number.isFinite(first) || !Number.isFinite(issued)) return null;
  const days = (localDay(first) - localDay(issued)) / 86400000;
  const afterStart = first < issued;
  return {
    effectiveAt: new Date(issued).toISOString(),
    days,
    warning: days < minimumDays || afterStart,
    afterStart,
  };
}
export function noticeTimingWarning(timing, minimumDays) {
  if (!timing?.warning) return "";
  const lead = timing.afterStart
    ? "La convocatoria se publica después de la hora de inicio de la junta."
    : `Antelación: ${timing.days} ${timing.days === 1 ? "día natural" : "días naturales"}; plazo de referencia: ${minimumDays}.`;
  return `${lead} Revisa el plazo y la hora de publicación. Este aviso es informativo y no determina la validez de la convocatoria.`;
}

export function noticeDate(value) {
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: NOTICE_TIME_ZONE,
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date(value));
}
