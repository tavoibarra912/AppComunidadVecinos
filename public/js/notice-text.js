/**
 * Formato de texto del aviso de privacidad: `## Título` abre una sección,
 * `- texto` añade una viñeta y el resto de líneas forma párrafos separados por
 * líneas en blanco.
 *
 * Lo comparten el servidor (que rechaza el texto con un error) y el editor del
 * aviso (que lo previsualiza mientras se escribe): así no pueden interpretarlo
 * de forma distinta.
 */
export const NOTICE_TEXT_LIMIT = 20000;
export const NOTICE_SECTION_LIMIT = 12;
export const NOTICE_TITLE_LIMIT = 120;
export const NOTICE_ITEM_LIMIT = 600;

/**
 * Devuelve `{ sections, error }`: las secciones que se han podido leer y el
 * primer problema de formato, si lo hay. Quien llama decide si ese problema es
 * fatal (servidor) o se ignora para seguir previsualizando (editor).
 */
export function parseNoticeSections(text) {
  const raw = typeof text === "string" ? text : "";
  if (!raw.trim()) return { sections: [], error: "El texto del aviso no puede estar vacío." };
  let error = "";
  const noteError = (message) => {
    if (!error) error = message;
  };
  if (raw.length > NOTICE_TEXT_LIMIT)
    noteError(`El texto del aviso no puede superar los ${NOTICE_TEXT_LIMIT} caracteres.`);

  const sections = [];
  let section = null;
  let paragraph = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const value = paragraph.join(" ").trim();
    paragraph = [];
    if (value && section) section.paragraphs.push(value);
  };

  for (const rawLine of raw.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("## ")) {
      flushParagraph();
      const title = line.slice(3).trim();
      if (!title) {
        noteError("Cada sección necesita un título.");
        section = null;
        continue;
      }
      if (title.length > NOTICE_TITLE_LIMIT)
        noteError("El título de una sección no puede superar 120 caracteres.");
      if (sections.length >= NOTICE_SECTION_LIMIT) {
        noteError("El aviso no puede tener más de 12 secciones.");
        section = null;
        continue;
      }
      section = { title, paragraphs: [], items: [] };
      sections.push(section);
      continue;
    }
    if (!line) {
      flushParagraph();
      continue;
    }
    if (!section) {
      noteError("El texto debe empezar por un título de sección (## Título).");
      continue;
    }
    if (line.startsWith("- ")) {
      flushParagraph();
      const item = line.slice(2).trim();
      if (!item) {
        noteError("Una viñeta del aviso está vacía.");
        continue;
      }
      if (item.length > NOTICE_ITEM_LIMIT) noteError("Una viñeta no puede superar 600 caracteres.");
      section.items.push(item);
      continue;
    }
    if (line.startsWith("#")) {
      noteError("Los títulos de sección se escriben con dos almohadillas (##).");
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();

  if (!sections.length) noteError("El texto debe incluir al menos una sección.");
  for (const entry of sections)
    if (
      entry.title.length + entry.paragraphs.join("").length + entry.items.join("").length >
      NOTICE_TEXT_LIMIT
    )
      noteError("El aviso es demasiado largo.");
  return { sections, error };
}
