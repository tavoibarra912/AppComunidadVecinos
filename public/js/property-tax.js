import { api } from "./api.js";
import { toast, validateDocumentFiles } from "./utils.js";

const ICONS = {
  receipt:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 3 2 2 2-2 2 2 2-2 2 2 2-2 2 2 2-2v18l-2-2-2 2-2-2-2 2-2-2-2 2-2-2-2 2z"></path><path d="M8 9h8"></path><path d="M8 13h8"></path><path d="M8 17h4"></path></svg>',
  legal:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"></path><path d="M7 21h10"></path><path d="M4 7h16"></path><path d="M5 7l-3 7h6z"></path><path d="M19 7l-3 7h6z"></path></svg>',
  archive:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="5" x="2" y="3" rx="1"></rect><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"></path><path d="M10 12h4"></path></svg>',
  briefcase:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="14" rx="2"></rect><path d="M8 7V4h8v3"></path><path d="M3 12a20 20 0 0 0 18 0"></path><path d="M12 11v4"></path></svg>',
  file: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>',
  upload:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>',
  trash:
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>',
};

/**
 * Impuestos españoles habituales de un inmueble. Cada tarjeta archiva sus
 * recibos en una subcarpeta propia dentro de la carpeta del ejercicio.
 */
export const PROPERTY_TAX_TYPES = [
  {
    key: "ibi",
    folder: "IBI",
    title: "IBI",
    description:
      "Impuesto sobre Bienes Inmuebles: recibo del ejercicio y, si lo tenés, justificante de pago.",
    icon: "receipt",
  },
  {
    key: "plusvalia",
    folder: "Plusvalía",
    title: "Plusvalía municipal",
    description: "Liquidación de la plusvalía (IIVTNU) del inmueble cuando corresponda.",
    icon: "legal",
  },
  {
    key: "basura",
    folder: "Tasa de basura",
    title: "Tasa de basura",
    description: "Recibo de la tasa de residuos, basura o alcantarillado del inmueble.",
    icon: "archive",
  },
  {
    key: "otros",
    folder: "Otros impuestos",
    title: "Otros impuestos y tasas",
    description: "Otras tasas municipales, certificados o recibos que no encajen en las tarjetas anteriores.",
    icon: "briefcase",
  },
];

function element(tag, className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Crea la sección de impuestos de un inmueble. Se usa tanto en el editor como
 * en la ficha de solo lectura; la escritura se controla con canWrite/canDelete.
 */
export function createPropertyTaxSection(options = {}) {
  const container = options.container;
  const yearSelect = options.yearSelect;
  const countTarget =
    typeof options.countEl === "string"
      ? document.querySelector(options.countEl)
      : options.countEl;
  let entityId = "";
  let selectedYear = String(new Date().getFullYear());
  let uploading = false;

  if (!container) return { setEntity() {}, refresh() {} };

  const getProperty = () => options.getProperty?.() || null;
  const taxFolders = () =>
    (getProperty()?.documentFolders || []).filter(
      (folder) => (folder.category || "document") === "tax",
    );
  const taxDocuments = () => getProperty()?.taxDocuments || [];
  const canWrite = (type) => !!entityId && !!options.canWrite?.(type);
  const canDelete = (type) => !!entityId && !!options.canDelete?.(type);

  function findFolder(name, parentId = "") {
    const key = String(name).toLocaleLowerCase("es");
    return taxFolders().find(
      (folder) =>
        (folder.parentId || "") === parentId &&
        String(folder.name).toLocaleLowerCase("es") === key,
    );
  }

  function yearFolder(year = selectedYear) {
    return findFolder(year, "");
  }

  function typeFolder(type) {
    const yearRoot = yearFolder();
    return yearRoot ? findFolder(type.folder, yearRoot.id) : null;
  }

  function documentsFor(type) {
    const yearRoot = yearFolder();
    if (!yearRoot) return [];
    const folder = typeFolder(type);
    const ids = new Set(folder ? [folder.id] : []);
    // Los recibos subidos con la versión anterior quedaban en la raíz del año.
    if (type.key === "otros") ids.add(yearRoot.id);
    return taxDocuments().filter((doc) => ids.has(doc.folderId));
  }

  function availableYears() {
    const current = new Date().getFullYear();
    const years = new Set();
    for (let year = current; year >= 2000; year -= 1) years.add(String(year));
    taxFolders()
      .filter((folder) => !folder.parentId && /^\d{4}$/.test(folder.name))
      .forEach((folder) => years.add(folder.name));
    return [...years].sort((a, b) => b.localeCompare(a));
  }

  function renderYearSelect() {
    if (!yearSelect) return;
    const years = availableYears();
    if (!years.includes(selectedYear)) selectedYear = String(new Date().getFullYear());
    yearSelect.replaceChildren(
      ...years.map((year) => {
        const option = document.createElement("option");
        option.value = year;
        option.textContent = year;
        option.selected = year === selectedYear;
        return option;
      }),
    );
  }

  function note(text, className = "property-tax-empty") {
    const paragraph = element("p", className);
    paragraph.textContent = text;
    return paragraph;
  }

  function fileList(type) {
    const list = documentsFor(type);
    const items = element("ul", "property-tax-files");
    list.forEach((doc) => {
      const item = element("li", "property-tax-file");
      const icon = element("span", "property-tax-file-icon");
      icon.innerHTML = ICONS.file;
      const main = element("div", "property-tax-file-main");
      const link = element("a");
      link.href = doc.url || "#";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = doc.fileName;
      link.title = "Abrir o descargar el recibo";
      const meta = element("span", "property-tax-file-meta");
      meta.textContent = [formatSize(doc.fileSize), formatDate(doc.uploadedAt)]
        .filter(Boolean)
        .join(" · ");
      main.append(link, meta);
      item.append(icon, main);
      if (canDelete(type)) {
        const remove = element("button", "property-tax-file-delete");
        remove.type = "button";
        remove.dataset.taxDelete = doc.id;
        remove.title = `Eliminar ${doc.fileName}`;
        remove.setAttribute("aria-label", `Eliminar ${doc.fileName}`);
        remove.innerHTML = ICONS.trash;
        item.append(remove);
      }
      items.append(item);
    });
    return items;
  }

  function dropzone(type) {
    const zone = element("div", "doc-dropzone");
    zone.dataset.taxDrop = type.key;
    const input = element("input", "doc-file-input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".pdf,.jpg,.jpeg,.png,.webp";
    input.dataset.taxUpload = type.key;
    input.setAttribute("aria-label", `Subir un recibo de ${type.title}`);
    const content = element("div", "dropzone-content");
    content.innerHTML = `${ICONS.upload}<p class="dropzone-text"><strong>Arrastrá el recibo</strong> o <span class="dropzone-browse">seleccioná un archivo</span></p><p class="dropzone-formats">PDF, JPG, PNG o WEBP</p>`;
    zone.append(input, content);
    return zone;
  }

  function card(type) {
    const list = documentsFor(type);
    const article = element("article", "doc-upload-card property-tax-card");
    article.dataset.taxCard = type.key;
    if (list.length) article.classList.add("has-doc");

    const header = element("div", "doc-card-header");
    const titleWrap = element("div", "doc-card-title-wrap");
    const icon = element("span", "doc-card-num property-tax-card-icon");
    icon.innerHTML = ICONS[type.icon] || ICONS.file;
    const titleBlock = element("div");
    const title = element("h3", "doc-card-title");
    title.textContent = type.title;
    const description = element("p", "doc-card-desc");
    description.textContent = type.description;
    titleBlock.append(title, description);
    titleWrap.append(icon, titleBlock);
    const badge = element(
      "span",
      `doc-card-badge status-badge ${list.length ? "doc-approved" : "doc-pending"}`,
    );
    badge.textContent = list.length
      ? `${list.length} ${list.length === 1 ? "archivo" : "archivos"}`
      : "Sin recibo";
    header.append(titleWrap, badge);
    article.append(header);

    if (list.length) article.append(fileList(type));
    else
      article.append(
        note(
          canWrite(type)
            ? `Todavía no cargaste este recibo del ejercicio ${selectedYear}.`
            : `Sin recibos de este impuesto en ${selectedYear}.`,
        ),
      );

    if (canWrite(type)) article.append(dropzone(type));
    return article;
  }

  function render() {
    renderYearSelect();
    if (countTarget) countTarget.textContent = String(taxDocuments().length);
    container.replaceChildren();
    if (!entityId) {
      container.append(note("Guardá el inmueble para poder cargar sus impuestos."));
      return;
    }
    const grid = element("div", "property-tax-grid");
    PROPERTY_TAX_TYPES.forEach((type) => grid.append(card(type)));
    container.append(grid);
  }

  async function ensureFolder(name, parentId, icon, color) {
    const existing = findFolder(name, parentId);
    if (existing) return existing;
    const propertyId = entityId;
    try {
      const created = await api.createDocumentFolder({
        entityType: "property",
        entityId: propertyId,
        category: "tax",
        parentId,
        name,
        icon,
        color,
      });
      if (!created?.id) throw new Error("No se pudo crear la carpeta del ejercicio.");
      const property = getProperty();
      if (property) {
        property.documentFolders = [...(property.documentFolders || []), created];
      }
      return created;
    } catch (error) {
      // Otra subida simultánea pudo crear la misma carpeta: reintentar lectura.
      await options.refresh?.();
      const retry = findFolder(name, parentId);
      if (retry) return retry;
      throw error;
    }
  }

  async function handleUpload(typeKey, files) {
    const type = PROPERTY_TAX_TYPES.find((item) => item.key === typeKey);
    if (!type || !files?.length || uploading) return;
    if (!entityId) {
      toast("Guardá el inmueble antes de subir documentos.");
      return;
    }
    if (!canWrite(type)) {
      toast("Tu rol no tiene permiso para cargar este impuesto.");
      return;
    }
    const messages = validateDocumentFiles(files, options.getSettings?.() || {});
    if (messages.length) {
      toast(messages.join(" "));
      return;
    }
    uploading = true;
    container.classList.add("is-busy");
    try {
      const year = selectedYear;
      const yearRoot = await ensureFolder(year, "", "calendar", "amber");
      const typeRoot = await ensureFolder(type.folder, yearRoot.id, type.icon, "slate");
      await api.uploadDocuments(files, "property", entityId, {
        folderId: typeRoot.id,
        category: "tax",
      });
      await options.refresh?.();
      render();
      toast(files.length === 1 ? "Recibo subido." : "Recibos subidos.");
    } catch (error) {
      toast(error.message);
      render();
    } finally {
      uploading = false;
      container.classList.remove("is-busy");
    }
  }

  async function removeDocument(id) {
    if (!window.confirm("¿Eliminar este recibo? Esta acción no se puede deshacer.")) return;
    try {
      await api.deleteDocument(id);
      await options.refresh?.();
      render();
      toast("Recibo eliminado.");
    } catch (error) {
      toast(error.message);
    }
  }

  container.addEventListener("change", (event) => {
    const input = event.target.closest("[data-tax-upload]");
    if (!input) return;
    const files = [...(input.files || [])];
    input.value = "";
    void handleUpload(input.dataset.taxUpload, files);
  });

  container.addEventListener("click", (event) => {
    const remove = event.target.closest("[data-tax-delete]");
    if (remove) void removeDocument(remove.dataset.taxDelete);
  });

  container.addEventListener("dragover", (event) => {
    const zone = event.target.closest("[data-tax-drop]");
    if (!zone) return;
    event.preventDefault();
    zone.classList.add("dragover");
  });
  container.addEventListener("dragleave", (event) => {
    event.target.closest("[data-tax-drop]")?.classList.remove("dragover");
  });
  container.addEventListener("drop", (event) => {
    const zone = event.target.closest("[data-tax-drop]");
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove("dragover");
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length) void handleUpload(zone.dataset.taxDrop, files);
  });

  yearSelect?.addEventListener("change", () => {
    if (/^\d{4}$/.test(yearSelect.value)) selectedYear = yearSelect.value;
    render();
  });

  return {
    setEntity(id) {
      entityId = id || "";
      selectedYear = String(new Date().getFullYear());
      render();
    },
    refresh: render,
    get selectedYear() {
      return selectedYear;
    },
  };
}
