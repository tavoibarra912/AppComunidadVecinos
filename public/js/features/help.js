import { api } from "../api.js";
import { getCurrentUser, state } from "../state.js";

const HELP_PATH = "/ayuda";
const TYPE_LABELS = new Map([
  ["faq", "Pregunta frecuente"],
  ["guia", "Guía"],
  ["tutorial", "Tutorial"],
  ["documentacion", "Documentación"],
]);

const section = document.querySelector("#ayuda");
const loginScreen = document.querySelector("#login-screen");
const title = section?.querySelector("#help-title");
const heading = section?.querySelector("#help-view-title");
const form = section?.querySelector("#help-filters");
const queryInput = section?.querySelector("#help-query");
const categoryInput = section?.querySelector("#help-category");
const back = section?.querySelector("#help-back");
const status = section?.querySelector("#help-status");
const errorMessage = section?.querySelector("#help-error");
const retry = section?.querySelector("#help-retry");
const content = section?.querySelector("#help-content");
let view = null;

function hasHelpSession() {
  return Boolean(loginScreen?.hidden && getCurrentUser());
}

function helpUrl({ q, category, article }) {
  const params = new URLSearchParams();
  if (article) params.set("articulo", article);
  if (q) params.set("q", q);
  if (category) params.set("category", category);
  const query = params.toString();
  return query ? `${HELP_PATH}?${query}` : HELP_PATH;
}

export function initHelp(navigate, isPlainLinkClick) {
  const submitFilters = () =>
    navigate(helpUrl({ q: queryInput.value.trim(), category: categoryInput.value }));
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitFilters();
  });
  categoryInput?.addEventListener("change", submitFilters);
  section?.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[data-help-link], #help-back");
    if (!link || !isPlainLinkClick(event)) return;
    event.preventDefault();
    navigate(link.getAttribute("href"), { focus: true });
  });
  retry?.addEventListener("click", () => {
    heading.focus();
    renderHelp({ force: true });
  });
}

function text(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function selectCategory(category) {
  if (category && !Array.from(categoryInput.options).some((option) => option.value === category)) {
    categoryInput.add(new Option("Categoría seleccionada", category));
  }
  categoryInput.value = category;
}

function setCategories(categories = [], category = "") {
  categoryInput.replaceChildren(new Option("Todas las categorías", ""));
  for (const { id, label } of categories) categoryInput.add(new Option(label, id));
  selectCategory(category);
}

function announce(message, visuallyHidden = false) {
  status.classList.toggle("sr-only", visuallyHidden);
  status.textContent = message;
}

function resetContent() {
  content.replaceChildren();
  content.removeAttribute("aria-busy");
  announce("");
  errorMessage.textContent = "";
  retry.hidden = true;
}

export function clearHelp() {
  if (!view) return;
  view.controller.abort();
  view = null;
  section.hidden = true;
  resetContent();
  setCategories();
  queryInput.value = "";
  back.href = HELP_PATH;
  heading.textContent = "Artículos de ayuda";
}

function validId(id) {
  return typeof id === "string" && Boolean(id.trim()) && id !== "." && id !== "..";
}

function validArticle(article) {
  return (
    validId(article?.id) &&
    typeof article.title === "string" &&
    typeof article.summary === "string" &&
    typeof article.category === "string" &&
    TYPE_LABELS.has(article.type)
  );
}

function renderList(data, filters) {
  if (
    !Array.isArray(data?.categories) ||
    !Array.isArray(data.articles) ||
    !data.categories.every(
      (item) => typeof item?.id === "string" && typeof item.label === "string",
    ) ||
    !data.articles.every(validArticle)
  ) {
    throw new Error("Respuesta de ayuda no válida.");
  }

  const { categories, articles } = data;
  const labels = new Map(categories.map(({ id, label }) => [id, label]));
  setCategories(categories, filters.category);
  if (articles.length === 0) {
    const filtered = filters.q || filters.category;
    announce(
      filtered
        ? "No se han encontrado artículos con estos filtros."
        : "No hay artículos de ayuda disponibles.",
    );
    if (filtered) {
      const clearLink = text("a", "Quitar los filtros", "help-back");
      clearLink.href = HELP_PATH;
      clearLink.dataset.helpLink = "";
      content.append(clearLink);
    }
    return;
  }

  const list = document.createElement("ul");
  list.className = "help-results";
  for (const article of articles) {
    const item = document.createElement("li");
    const articleTitle = document.createElement("h3");
    const link = text("a", article.title);
    link.href = helpUrl({ ...filters, article: article.id });
    link.dataset.helpLink = "";
    articleTitle.append(link);
    const meta = [TYPE_LABELS.get(article.type), labels.get(article.category)].filter(Boolean);
    item.append(
      articleTitle,
      text("p", meta.join(" · "), "help-meta"),
      text("p", article.summary, "help-summary"),
    );
    list.append(item);
  }
  content.append(list);
  announce(
    articles.length === 1 ? "1 artículo encontrado." : `${articles.length} artículos encontrados.`,
  );
}

function renderArticle(article, id) {
  if (
    !validArticle(article) ||
    article.id !== id ||
    !Array.isArray(article.body) ||
    !article.body.every(
      (part) =>
        typeof part?.heading === "string" &&
        Array.isArray(part.paragraphs) &&
        part.paragraphs.every((paragraph) => typeof paragraph === "string"),
    )
  ) {
    throw new Error("Respuesta de ayuda no válida.");
  }

  const detail = document.createElement("article");
  detail.className = "help-article";
  detail.setAttribute("aria-labelledby", heading.id);
  detail.append(text("p", TYPE_LABELS.get(article.type), "help-meta"));
  if (article.summary) detail.append(text("p", article.summary, "help-summary"));
  for (const { heading: partTitle, paragraphs } of article.body) {
    if (partTitle) detail.append(text("h3", partTitle));
    for (const paragraph of paragraphs) detail.append(text("p", paragraph));
  }
  heading.textContent = article.title;
  content.append(detail);
  announce(`Artículo cargado: ${article.title}.`, true);
}

function currentUrl() {
  return window.location.pathname + window.location.search + window.location.hash;
}

export async function renderHelp({ force = false, focus = false } = {}) {
  if (!section || section.hidden || !hasHelpSession()) return;

  const previous = view;
  const user = getCurrentUser();
  const { loadedAt } = state;
  const url = currentUrl();
  const sameSession = previous?.user === user && previous.loadedAt === loadedAt;
  // El enrutador también repinta al refrescar datos globales. Solo se conserva
  // el DOM de la vista actual; al navegar, reintentar o cambiar de sesión se consulta de nuevo.
  if (!force && sameSession && previous.url === url) return;
  previous?.controller.abort();
  const controller = new AbortController();
  const pending = { user, loadedAt, url, controller };
  view = pending;
  const isCurrent = () =>
    view === pending &&
    !controller.signal.aborted &&
    !section.hidden &&
    hasHelpSession() &&
    getCurrentUser() === user &&
    state.loadedAt === loadedAt &&
    currentUrl() === url;

  const params = new URLSearchParams(window.location.search);
  const filters = { q: params.get("q") || "", category: params.get("category") || "" };
  const article = params.get("articulo");
  const isDetail = article !== null;
  resetContent();
  form.hidden = isDetail;
  queryInput.value = filters.q;
  if (!sameSession || isDetail) setCategories([], filters.category);
  else selectCategory(filters.category);
  back.hidden = !isDetail;
  back.href = helpUrl(filters);
  heading.textContent = isDetail ? "Artículo de ayuda" : "Artículos de ayuda";
  if (focus) (previous ? heading : title).focus();

  content.setAttribute("aria-busy", "true");
  announce(isDetail ? "Cargando el artículo…" : "Cargando artículos…");
  try {
    if (isDetail && !validId(article)) {
      announce("Este artículo no está disponible.");
      return;
    }
    const options = { signal: controller.signal, isCurrent };
    const result = await (isDetail
      ? api.helpArticle(article, options)
      : api.helpArticles(filters, options));
    if (!isCurrent()) return;
    if (isDetail) renderArticle(result, article);
    else renderList(result, filters);
  } catch (error) {
    if (!isCurrent()) return;
    content.replaceChildren();
    announce("");
    if (isDetail && error.status === 404) {
      announce("Este artículo no está disponible.");
    } else {
      errorMessage.textContent = isDetail
        ? "No se ha podido cargar el artículo. Vuelve a intentarlo."
        : "No se han podido cargar los artículos. Vuelve a intentarlo.";
      retry.hidden = false;
    }
  } finally {
    if (isCurrent()) content.removeAttribute("aria-busy");
  }
}
