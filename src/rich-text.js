import { decodeHTML, decodeHTMLAttribute } from "entities";

// Saneamiento de texto enriquecido para el servidor. No depende del DOM:
// reconstruye el HTML desde cero y solo conserva una lista cerrada de etiquetas
// y el atributo href de los enlaces (validado por esquema).
const ALLOWED_TAGS = new Set([
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "p",
  "br",
  "ul",
  "ol",
  "li",
  "a",
  "h3",
  "h4",
  "blockquote",
]);
const VOID_TAGS = new Set(["br"]);
const NON_CONTENT_TAGS = new Set(["script", "style", "template", "iframe", "object", "noscript"]);

function escapeText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute(value) {
  return escapeText(value).replace(/"/g, "&quot;");
}

function safeHref(value) {
  const href = decodeHTMLAttribute(String(value || "")).trim();
  if (/^(https?:\/\/|mailto:)/i.test(href)) return href;
  if (/^\/(?![/\\])/.test(href)) return href;
  return "";
}

/**
 * Convierte texto plano o HTML en HTML seguro.
 * El texto plano se escapa; del HTML se descartan etiquetas y atributos no
 * permitidos. Así se evita cualquier inyección aunque el cliente sea malicioso.
 */
export function sanitizeRichText(value, { maxLength = 20000, document = false } = {}) {
  const source = String(value ?? "").slice(0, maxLength);
  const tagPattern =
    /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])((?:"[^"<]*"|'[^'<]*'|[^'"<>])*)>/gi;
  let output = "";
  let cursor = 0;
  let skipUntil = "";
  const openTags = [];
  const openCounts = Object.create(null);
  const push = (name) => {
    openTags.push(name);
    openCounts[name] = (openCounts[name] || 0) + 1;
  };
  const close = () => {
    const name = openTags.pop();
    openCounts[name]--;
    output += `</${name}>`;
  };

  for (const match of source.matchAll(tagPattern)) {
    if (!skipUntil) output += escapeText(decodeHTML(source.slice(cursor, match.index)));
    cursor = match.index + match[0].length;

    const closing = Boolean(match[1]);
    const name = match[2]?.toLowerCase();
    if (skipUntil) {
      if (closing && name === skipUntil) skipUntil = "";
      continue;
    }
    if (!name) {
      if (!document) output += escapeText(decodeHTML(match[0]));
      continue;
    }
    if (document && NON_CONTENT_TAGS.has(name)) {
      if (!closing) skipUntil = name;
      continue;
    }
    const attributes = match[3] || "";
    // Los saltos generados por contenteditable en Chromium también son bloques.
    if (!ALLOWED_TAGS.has(name) && !(document && name === "div")) continue;

    if (closing) {
      if (!openCounts[name]) continue;
      // Solo se cierra una etiqueta que esté realmente abierta. Si hay
      // etiquetas anidadas pendientes, se cierran en orden para mantener
      // un HTML bien formado (y descartar cierres huérfanos).
      const index = openTags.lastIndexOf(name);
      while (openTags.length > index) close();
      continue;
    }
    if (VOID_TAGS.has(name)) {
      output += `<${name}>`;
      continue;
    }
    if (name === "a") {
      const hrefMatch = attributes.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
      const href = safeHref(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3]);
      if (!href) continue;
      output += `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer">`;
      push(name);
      continue;
    }
    output += `<${name}>`;
    push(name);
  }

  if (!skipUntil) output += escapeText(decodeHTML(source.slice(cursor)));
  while (openTags.length) close();
  return output.trim();
}

/**
 * Texto visible de un valor enriquecido, para validaciones de longitud y
 * resúmenes. Mantiene los saltos de párrafo y lista como saltos de línea.
 */
export function richTextToPlainText(value, options) {
  const text = sanitizeRichText(value, options)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|p|li|h[3-4]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHTML(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
