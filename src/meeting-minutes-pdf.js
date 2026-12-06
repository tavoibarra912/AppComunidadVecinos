import { decodeHTML } from "entities";
import PDFDocument from "pdfkit";

// Helvetica (fuente estándar del proyecto) es WinAnsi. Conserva los signos
// españoles y muestra explícitamente los caracteres que no puede representar.
function pdfText(text) {
  return text
    .replace(/\t/g, "    ")
    .replace(
      /[^\n\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu,
      (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase()}}`,
    );
}

const emphasis = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  u: "underline",
  s: "strike",
};
const blockTags = new Set(["p", "div", "h3", "h4", "blockquote", "ul", "ol", "li"]);

// Este lector solo recibe el HTML canónico del saneador del servidor. Nunca
// pasa etiquetas, atributos ni enlaces activos a PDFKit.
function richText(doc, body) {
  const marks = { bold: 0, italic: 0, underline: 0, strike: 0 };
  const lists = [];
  let heading = "";
  let quotes = 0;
  let runs = [];

  function finishLine() {
    if (!runs.some((run) => /\S/u.test(run.text))) {
      runs = [];
      return false;
    }
    const list = lists.at(-1);
    if (list?.marker) {
      runs.unshift({ text: `${list.marker} `, bold: true });
      list.marker = "";
    }
    const size = heading === "h3" ? 15 : heading === "h4" ? 13 : 11;
    const indent = Math.min(7, lists.length + quotes) * 16;
    doc.x = doc.page.margins.left + indent;
    for (const [index, run] of runs.entries()) {
      const bold = heading || run.bold;
      const style = bold ? (run.italic ? "-BoldOblique" : "-Bold") : run.italic ? "-Oblique" : "";
      doc
        .font(`Helvetica${style}`)
        .fontSize(size)
        .text(pdfText(run.text), {
          continued: index < runs.length - 1,
          lineGap: 2,
          underline: run.underline,
          strike: run.strike,
        });
    }
    runs = [];
    return true;
  }

  for (const [, closing, tag, text] of body.matchAll(
    /<(\/?)([a-z][a-z0-9]*)(?: [^>]*)?>|([^<]+)/g,
  )) {
    if (!tag) {
      runs.push({ text: decodeHTML(text).replace(/[\t\r\n\f]+/g, " "), ...marks });
    } else if (tag === "br") {
      if (!finishLine()) doc.moveDown();
    } else if (Object.hasOwn(emphasis, tag)) {
      marks[emphasis[tag]] += closing ? -1 : 1;
    } else if (blockTags.has(tag)) {
      if (finishLine()) doc.moveDown(lists.length ? 0.2 : 0.4);
      if (tag === "h3" || tag === "h4") heading = closing ? "" : tag;
      if (tag === "blockquote") quotes += closing ? -1 : 1;
      if (tag === "ul" || tag === "ol") {
        if (closing) lists.pop();
        else lists.push({ ordered: tag === "ol", number: 0, marker: "" });
      }
      if (tag === "li" && lists.length) {
        const list = lists.at(-1);
        list.marker = closing ? "" : list.ordered ? `${++list.number}.` : "•";
      }
    }
  }
  finishLine();
}

export function renderMinutesPdf(version, disclaimer) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 48,
      info: { Title: `Acta de reunión - versión ${version.version}` },
    });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(chunks)));
    doc.font("Helvetica-Bold").fontSize(18).text(`Acta de reunión - versión ${version.version}`);
    doc.moveDown(0.75).font("Helvetica-Bold").fontSize(10).text(disclaimer);
    doc.moveDown().font("Helvetica").fontSize(11);
    if (version.format === "html") richText(doc, version.body);
    else doc.text(pdfText(version.body), { lineGap: 2 });
    doc.end();
  });
}
