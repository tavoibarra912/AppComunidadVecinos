import PDFDocument from "pdfkit";
import {
  NOTICE_TIME_ZONE,
  NOTICE_TYPES,
  noticeDate,
  noticeTimingWarning,
} from "../public/js/features/meeting-notice-rules.js";

export function meetingNoticePdf(notice) {
  const issued = new Date(notice.publishedAt);
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    info: {
      Title: "Convocatoria de junta",
      CreationDate: issued,
      ModDate: issued,
    },
  });
  const buffer = new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const heading = (value) => doc.moveDown(0.7).font("Helvetica-Bold").fontSize(13).text(value);
  const text = (value) => doc.font("Helvetica").fontSize(11).text(value);

  doc.font("Helvetica-Bold").fontSize(20).text("Convocatoria de junta");
  heading(notice.title);
  text(`Comunidad: ${notice.communityName}`);
  text(`Tipo: ${NOTICE_TYPES[notice.notice.type]}`);
  text(`Publicación: ${noticeDate(notice.publishedAt)} (${NOTICE_TIME_ZONE})`);
  text(`Versión de publicación: ${notice.postVersion}`);

  heading("Fecha, hora y lugar");
  text(`Primera convocatoria: ${noticeDate(notice.startsAt)} (${NOTICE_TIME_ZONE})`);
  text(`Segunda convocatoria: ${noticeDate(notice.secondCallAt)} (${NOTICE_TIME_ZONE})`);
  text("La segunda convocatoria se aplicará si no se reúne el quórum exigible en la primera.");
  text(`Fin previsto: ${noticeDate(notice.endsAt)} (${NOTICE_TIME_ZONE})`);
  if (notice.location) text(`Lugar: ${notice.location}`);
  if (notice.url) text(`Videollamada: ${notice.url}`);
  const timingWarning = noticeTimingWarning(notice.notice.timing, notice.notice.minimumDays);
  if (timingWarning) text(timingWarning);

  heading("Orden del día");
  text(notice.agenda);
  heading("Contenido de la convocatoria");
  text(notice.body);
  if (notice.question) {
    heading("Pregunta de la consulta");
    text(notice.question);
  }
  heading("Documentos adjuntos referenciados al publicar");
  if (!notice.files.length) text("No se incluyeron adjuntos.");
  for (const [index, file] of notice.files.entries())
    text(`${index + 1}. ${file.name} (ref. ${file.id})`);
  doc.end();
  return buffer;
}
