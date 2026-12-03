import { sanitizeHtml } from "./html.js";
import { pageItems } from "./pagination.js";
/**
 * Motor de tablas reutilizable: orden por columna, filtro único de texto,
 * agrupación, mostrar/ocultar columnas y paginación compacta con iconos.
 *
 * Uso:
 *   const table = createDataTable({ mount, columns, getRows, countEl, searchInput, ... });
 *   table.refresh();
 *
 * columns: [{ key, label, value, render, defaultVisible, hideable, sortable, groupable }]
 *   - value(row): texto usado para ordenar, agrupar y filtrar (siempre texto plano).
 *   - render(row): devuelve un Node o string HTML para la celda (opcional; por defecto el texto).
 */

import { state } from "./state.js";

const COLLATOR = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
let tableSequence = 0;

const ICON_CHEVRON_LEFT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>`;
const ICON_CHEVRON_RIGHT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`;
const ICON_CHEVRON_DOWN = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createDataTable(options) {
  const tabla = crearInstancia(options);
  // Registro para aplicar en vivo «Filas por página» desde Configuración.
  instancias.add(tabla);
  return tabla;
}

const instancias = new Set();

export function aplicarFilasPorPagina(filas) {
  const valor = Number(filas);
  if (!valor) return;
  instancias.forEach((tabla) => tabla.setPageSize?.(valor));
}

function crearInstancia(options) {
  const {
    mount,
    columns,
    getRows,
    searchInput = null,
    addButton = null,
    countEl = null,
    entitySingular = "registro",
    entityPlural = "registros",
    pageSizeOptions = [5, 10, 25],
    defaultPageSize = 5,
    emptyTitle = "No hay registros que mostrar",
    emptyText = "Crea un registro o ajusta los criterios de búsqueda.",
  } = options;

  if (!mount) throw new Error("createDataTable: falta el elemento mount.");
  if (!Array.isArray(columns) || columns.length === 0)
    throw new Error("createDataTable: faltan columnas.");
  countEl?.remove?.();

  // --- Estado ---
  // Solo son visibles por defecto las columnas con defaultVisible === true;
  // las no ocultables (acciones) se fuerzan visibles.
  const visible = new Map(
    columns.map((col) => [col.key, col.hideable === false ? true : col.defaultVisible === true]),
  );
  let pageSize = defaultPageSize;
  const storageKey = options.storageKey ? `table-engine:${options.storageKey}` : null;
  if (storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (Array.isArray(saved.hidden)) {
        saved.hidden.forEach((key) => {
          const col = columns.find((item) => item.key === key);
          if (col && col.hideable !== false) visible.set(key, false);
        });
      }
      if (saved.pageSize && pageSizeOptions.includes(Number(saved.pageSize))) {
        pageSize = Number(saved.pageSize);
      }
    } catch {
      /* preferencias corruptas: se ignoran */
    }
  }
  const persistState = () => {
    if (!storageKey) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          hidden: columns
            .filter((col) => col.hideable !== false && !visible.get(col.key))
            .map((col) => col.key),
          pageSize,
          order: columnOrder,
        }),
      );
    } catch {
      /* almacenamiento no disponible */
    }
  };

  // Orden de columnas (reordenable arrastrando los encabezados)
  const byKey = new Map(columns.map((col) => [col.key, col]));
  let columnOrder = columns.map((col) => col.key);
  if (storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      if (Array.isArray(saved.order)) {
        const valid = [...new Set(saved.order.filter((key) => byKey.has(key)))];
        const missing = columns.map((col) => col.key).filter((key) => !valid.includes(key));
        columnOrder = [...valid, ...missing];
      }
    } catch {
      /* preferencias corruptas: se ignoran */
    }
  }
  // Las columnas nuevas pueden añadirse después de Acciones en un orden guardado.
  // Acciones conserva siempre el extremo derecho, también después de arrastrar.
  function pinActionsLast() {
    columnOrder = [
      ...columnOrder.filter((key) => key !== "actions"),
      ...columnOrder.filter((key) => key === "actions"),
    ];
  }
  pinActionsLast();
  const orderedColumns = () => columnOrder.map((key) => byKey.get(key));
  const sortableKeys = new Set(
    columns.filter((col) => col.sortable !== false && col.hideable !== false).map((col) => col.key),
  );
  const groupableCols = columns.filter((col) => col.groupable !== false && col.hideable !== false);
  let sortKey = null;
  let sortDir = "asc";
  let groupKey = "";
  let page = 1;
  let lastTotalPages = 1;
  if (
    state.settings?.filasPorPagina &&
    pageSizeOptions.includes(Number(state.settings.filasPorPagina)) &&
    !options.defaultPageSize
  ) {
    pageSize = Number(state.settings.filasPorPagina);
  }

  // --- Construcción del DOM ---
  mount.classList.add("table-engine");
  mount.replaceChildren();

  // Barra de controles: Agrupar por + Columnas
  const controls = el("div", "table-engine-controls");
  if (searchInput) {
    const searchHost = searchInput.closest("label") || searchInput;
    const oldToolbar = searchHost.parentElement;
    searchHost.classList.add("table-engine-search");
    if (!searchInput.getAttribute("aria-label") && !searchInput.labels?.length)
      searchInput.setAttribute("aria-label", "Buscar en la tabla");
    controls.append(searchHost);
    if (oldToolbar?.matches(".toolbar") && !oldToolbar.children.length) oldToolbar.hidden = true;
  }
  const groupLabel = el("label", "table-engine-group");
  groupLabel.append(el("span", null, "Agrupar por"));
  const groupSelect = el("select", "filter-select");
  groupSelect.append(new Option("Sin agrupación", ""));
  groupableCols.forEach((col) => groupSelect.add(new Option(col.label, col.key)));
  groupLabel.append(groupSelect);
  controls.append(groupLabel);

  const columnsWrap = el("div", "table-columns-wrap");
  const columnsBtn = el("button", "table-columns-btn");
  columnsBtn.type = "button";
  columnsBtn.append(el("span", null, "Columnas"));
  columnsBtn.insertAdjacentHTML("beforeend", sanitizeHtml(ICON_CHEVRON_DOWN));
  const columnsMenu = el("div", "table-columns-menu");
  const columnsMenuId = `table-columns-menu-${++tableSequence}`;
  columnsMenu.id = columnsMenuId;
  columnsMenu.hidden = true;
  columnsBtn.setAttribute("aria-expanded", "false");
  columnsBtn.setAttribute("aria-controls", columnsMenuId);
  columnsWrap.append(columnsBtn, columnsMenu);
  controls.append(columnsWrap);
  const actionSlot = el("div", "table-engine-actions");
  controls.append(actionSlot);
  if (addButton) actionSlot.append(addButton);
  mount.append(controls);

  // Tabla
  const tableWrap = el("div", "table-wrap");
  const table = el("table");
  table.classList.add("data-table");
  const thead = el("thead");
  const headRow = el("tr");
  const tbody = el("tbody");
  thead.append(headRow);
  table.append(thead, tbody);
  tableWrap.append(table);

  let dragKey = null;

  function buildHead() {
    headRow.replaceChildren();
    orderedColumns().forEach((col) => {
      const th = el("th");
      th.dataset.col = col.key;
      if (!visible.get(col.key)) th.hidden = true;
      const labelNode = col.srOnlyLabel
        ? el("span", "sr-only", col.label)
        : el("span", "th-sort-label", col.label);
      if (sortableKeys.has(col.key)) {
        const btn = el("button", "th-sort-btn");
        btn.type = "button";
        btn.append(labelNode);
        const indicator = el("span", "sort-ind", "↕");
        btn.append(indicator);
        btn.addEventListener("click", () => {
          if (sortKey !== col.key) {
            sortKey = col.key;
            sortDir = "asc";
          } else if (sortDir === "asc") {
            sortDir = "desc";
          } else {
            sortKey = null;
            sortDir = "asc";
          }
          refresh();
          // buildHead() recrea el encabezado: el foco vuelve al botón pulsado.
          thead.querySelector(`th[data-col="${col.key}"] .th-sort-btn`)?.focus();
        });
        th.append(btn);
        th.classList.add("th-sortable");
      } else {
        th.append(labelNode);
      }
      // Reordenar columnas arrastrando el encabezado
      th.draggable = col.key !== "actions";
      th.title = col.key === "actions" ? "Acciones" : "Arrastra para reordenar columnas";
      th.addEventListener("dragstart", (event) => {
        if (col.key === "actions") {
          event.preventDefault();
          return;
        }
        dragKey = col.key;
        event.dataTransfer.effectAllowed = "move";
        try {
          event.dataTransfer.setData("text/plain", col.key);
        } catch {
          /* IE */
        }
        th.classList.add("th-dragging");
      });
      th.addEventListener("dragend", () => {
        dragKey = null;
        headRow
          .querySelectorAll(".th-drag-over")
          .forEach((node) => node.classList.remove("th-drag-over"));
        th.classList.remove("th-dragging");
      });
      th.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dragKey && dragKey !== col.key) th.classList.add("th-drag-over");
      });
      th.addEventListener("dragleave", () => th.classList.remove("th-drag-over"));
      th.addEventListener("drop", (event) => {
        event.preventDefault();
        th.classList.remove("th-drag-over");
        if (!dragKey || dragKey === col.key) return;
        const from = columnOrder.indexOf(dragKey);
        const to = columnOrder.indexOf(col.key);
        if (from < 0 || to < 0) return;
        columnOrder.splice(to, 0, columnOrder.splice(from, 1)[0]);
        pinActionsLast();
        dragKey = null;
        persistState();
        refresh();
      });
      headRow.append(th);
    });
  }

  const emptyState = el("div", "empty-state");
  emptyState.hidden = true;
  const emptyTitleNode = el("h2", null, emptyTitle);
  const emptyTextNode = el("p", null, emptyText);
  emptyState.append(emptyTitleNode, emptyTextNode);
  tableWrap.append(emptyState);
  mount.append(tableWrap);

  // Pie: tamaño de página + info + paginador compacto
  const footer = el("div", "table-engine-footer");
  const sizeLabel = el("label", "table-page-size");
  sizeLabel.append(el("span", null, "Mostrar"));
  const sizeSelect = el("select", "pagination-select");
  pageSizeOptions.forEach((size) => sizeSelect.add(new Option(String(size), String(size))));
  sizeSelect.value = String(pageSize);
  sizeLabel.append(sizeSelect, el("span", null, "por página"));
  footer.append(sizeLabel);

  const info = el("span", "table-info");
  info.setAttribute("aria-live", "polite");
  footer.append(info);

  const pager = el("nav", "table-pager");
  pager.setAttribute("aria-label", "Paginación");
  const prevBtn = el("button", "pager-btn");
  prevBtn.type = "button";
  prevBtn.innerHTML = sanitizeHtml(ICON_CHEVRON_LEFT);
  prevBtn.setAttribute("aria-label", "Página anterior");
  const nextBtn = el("button", "pager-btn");
  nextBtn.type = "button";
  nextBtn.innerHTML = sanitizeHtml(ICON_CHEVRON_RIGHT);
  nextBtn.setAttribute("aria-label", "Página siguiente");
  pager.append(prevBtn, nextBtn);
  footer.append(pager);
  mount.append(footer);

  // --- Menú de columnas ---
  const orderButtons = [];
  function setColumnsMenu(open) {
    columnsMenu.hidden = !open;
    columnsBtn.setAttribute("aria-expanded", String(open));
  }
  function moveColumn(key, direction) {
    const from = columnOrder.indexOf(key);
    if (from < 0) return;
    let to = from + direction;
    // Acciones está anclada al extremo derecho: se salta al reordenar.
    if (columnOrder[to] === "actions") to += direction;
    if (to < 0 || to >= columnOrder.length) return;
    columnOrder.splice(to, 0, columnOrder.splice(from, 1)[0]);
    pinActionsLast();
    persistState();
    refresh();
  }
  function syncOrderButtons() {
    for (const entry of orderButtons) {
      const index = columnOrder.indexOf(entry.key);
      entry.left.disabled = index <= 0;
      entry.right.disabled =
        index < 0 || index >= columnOrder.length - 1 || columnOrder[index + 1] === "actions";
    }
  }
  columns.forEach((col) => {
    if (col.hideable === false) return;
    const item = el("div", "table-column-item");
    const label = el("label", "table-column-toggle");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = visible.get(col.key);
    checkbox.addEventListener("change", () => {
      visible.set(col.key, checkbox.checked);
      persistState();
      refresh();
    });
    label.append(checkbox, el("span", null, col.label));
    const order = el("span", "table-column-order");
    const left = el("button", "table-column-move", "‹");
    left.type = "button";
    left.title = `Mover ${col.label} a la izquierda`;
    left.setAttribute("aria-label", `Mover la columna ${col.label} a la izquierda`);
    left.addEventListener("click", () => moveColumn(col.key, -1));
    const right = el("button", "table-column-move", "›");
    right.type = "button";
    right.title = `Mover ${col.label} a la derecha`;
    right.setAttribute("aria-label", `Mover la columna ${col.label} a la derecha`);
    right.addEventListener("click", () => moveColumn(col.key, 1));
    order.append(left, right);
    item.append(label, order);
    columnsMenu.append(item);
    orderButtons.push({ key: col.key, left, right });
  });
  columnsBtn.addEventListener("click", () => setColumnsMenu(columnsMenu.hidden));
  columnsWrap.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || columnsMenu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    setColumnsMenu(false);
    columnsBtn.focus();
  });
  document.addEventListener("click", (event) => {
    if (!columnsMenu.hidden && !columnsWrap.contains(event.target)) setColumnsMenu(false);
  });

  groupSelect.addEventListener("change", () => {
    groupKey = groupSelect.value;
    refresh();
  });

  sizeSelect.addEventListener("change", () => {
    pageSize = Number(sizeSelect.value);
    page = 1;
    persistState();
    refresh();
  });

  // Al llegar a un extremo la flecha se deshabilita y el navegador suelta el
  // foco: se devuelve a la página activa para no perder el lugar.
  function keepPagerFocus(control) {
    if (control.disabled) pager.querySelector(".pager-page.active")?.focus();
  }

  prevBtn.addEventListener("click", () => {
    if (page > 1) {
      page--;
      refresh();
      keepPagerFocus(prevBtn);
    }
  });

  nextBtn.addEventListener("click", () => {
    // totalPages se recalcula dentro de refresh; usamos el último valor conocido
    if (page < lastTotalPages) {
      page++;
      refresh();
      keepPagerFocus(nextBtn);
    }
  });

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      page = 1;
      refresh();
    });
  }

  function currentQuery() {
    return searchInput ? searchInput.value.trim().toLocaleLowerCase("es") : "";
  }

  function columnValue(col, row) {
    return String(col.value ? col.value(row) : "").toLocaleLowerCase("es");
  }

  function configuredRows() {
    const query = currentQuery();
    let rows = (getRows() || []).filter(
      (row) => !query || columns.some((col) => columnValue(col, row).includes(query)),
    );
    if (sortKey) {
      const col = byKey.get(sortKey);
      rows = rows
        .slice()
        .sort(
          (a, b) =>
            (sortDir === "desc" ? -1 : 1) *
            COLLATOR.compare(String(col.value?.(a) ?? ""), String(col.value?.(b) ?? "")),
        );
    }
    if (groupKey) {
      const col = byKey.get(groupKey);
      rows = rows
        .slice()
        .sort((a, b) =>
          COLLATOR.compare(
            String(col.value?.(a) ?? "") || "—",
            String(col.value?.(b) ?? "") || "—",
          ),
        );
    }
    return rows;
  }

  function refresh() {
    const allRows = getRows() || [];
    const rows = configuredRows();

    // 3. Paginación (sobre las filas filtradas; la agrupación se aplica dentro de la página)
    const totalItems = rows.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    lastTotalPages = totalPages;
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;
    const start = (page - 1) * pageSize;
    const pagedRows = rows.slice(start, start + pageSize);

    // 4. Render de celdas
    tbody.replaceChildren();
    const visibleCols = orderedColumns().filter((col) => visible.get(col.key));

    if (totalItems === 0) {
      // Distinguir «no hay datos» de «la búsqueda no encuentra nada» evita
      // invitar a crear el primer registro cuando la tabla sí tiene filas.
      emptyTitleNode.textContent = allRows.length ? "No hay coincidencias" : emptyTitle;
      emptyTextNode.textContent = allRows.length
        ? "Prueba con otra búsqueda o cambia los filtros."
        : emptyText;
      emptyState.hidden = false;
      tableWrap.classList.add("is-empty");
    } else {
      emptyState.hidden = true;
      tableWrap.classList.remove("is-empty");
    }

    if (groupKey) {
      const groupCol = columns.find((item) => item.key === groupKey);
      const groups = new Map();
      pagedRows.forEach((row) => {
        const rawValue = groupCol.value ? groupCol.value(row) : "";
        const key = String(rawValue ?? "") || "—";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      });
      const orderedKeys = [...groups.keys()].sort((a, b) => COLLATOR.compare(a, b));
      orderedKeys.forEach((key) => {
        const groupRows = groups.get(key);
        const groupRow = el("tr", "table-group-row");
        const cell = el("td");
        cell.colSpan = String(visibleCols.length);
        cell.append(
          el("span", "table-group-label", key),
          el(
            "span",
            "table-group-count",
            `${groupRows.length} ${groupRows.length === 1 ? entitySingular : entityPlural}`,
          ),
        );
        groupRow.append(cell);
        tbody.append(groupRow);
        groupRows.forEach((row) => tbody.append(buildRow(row, visibleCols)));
      });
    } else {
      pagedRows.forEach((row) => tbody.append(buildRow(row, visibleCols)));
    }

    // Visibilidad y orden de columnas en el thead
    buildHead();
    columns.forEach((col) => {
      const th = thead.querySelector(`th[data-col="${col.key}"]`);
      if (th) th.hidden = !visible.get(col.key);
    });

    // 5. Pie de tabla
    const shown = pagedRows.length;
    info.textContent =
      totalItems === 0
        ? `Sin ${entityPlural}`
        : `Mostrando ${start + 1}–${start + shown} de ${totalItems} ${totalItems === 1 ? entitySingular : entityPlural}`;
    sizeLabel.style.visibility = totalItems === 0 ? "hidden" : "visible";
    pager.style.visibility = totalItems === 0 || totalPages <= 1 ? "hidden" : "visible";

    prevBtn.disabled = page <= 1;
    nextBtn.disabled = page >= totalPages;
    pager.querySelectorAll(".pager-page, .pager-ellipsis").forEach((node) => node.remove());
    for (const item of pageItems(totalPages, page)) {
      if (item === "…") {
        const gap = el("span", "pager-ellipsis", "…");
        gap.setAttribute("aria-hidden", "true");
        pager.insertBefore(gap, nextBtn);
        continue;
      }
      const pageBtn = el("button", "pager-btn pager-page", String(item));
      pageBtn.type = "button";
      pageBtn.setAttribute("aria-label", `Página ${item}`);
      if (item === page) {
        pageBtn.classList.add("active");
        pageBtn.setAttribute("aria-current", "page");
      }
      pageBtn.addEventListener("click", () => {
        page = item;
        refresh();
        pager.querySelector(".pager-page.active")?.focus();
      });
      pager.insertBefore(pageBtn, nextBtn);
    }

    syncOrderButtons();

    // Indicadores de orden
    thead.querySelectorAll("th.th-sortable").forEach((th) => {
      const indicator = th.querySelector(".sort-ind");
      th.setAttribute(
        "aria-sort",
        th.dataset.col !== sortKey ? "none" : sortDir === "asc" ? "ascending" : "descending",
      );
      if (!indicator) return;
      if (th.dataset.col === sortKey) {
        indicator.textContent = sortDir === "asc" ? "↑" : "↓";
        indicator.classList.add("active");
      } else {
        indicator.textContent = "↕";
        indicator.classList.remove("active");
      }
    });

    // 6. Contador externo (resultado de la búsqueda)
    if (countEl) {
      countEl.textContent = `${allRows.length === 0 ? 0 : rows.length} ${rows.length === 1 ? entitySingular : entityPlural}`;
    }
  }

  function buildRow(row, visibleCols) {
    const tr = el("tr");
    visibleCols.forEach((col) => {
      const td = el("td");
      td.dataset.col = col.key;
      // En móvil la tabla se muestra como tarjetas: cada celda necesita su
      // etiqueta impresa para no perder el contexto de la columna.
      if (col.label && !col.srOnlyLabel) td.dataset.label = col.label;
      if (col.key === "actions") td.classList.add("cell-actions");
      const rendered = col.render ? col.render(row) : null;
      if (rendered instanceof Node) {
        td.append(rendered);
      } else if (typeof rendered === "string") {
        td.innerHTML = sanitizeHtml(rendered);
      } else {
        td.textContent = col.value ? col.value(row) : "";
      }
      tr.append(td);
    });
    return tr;
  }

  refresh();

  const tabla = {
    refresh,
    setExportControl(control) {
      actionSlot.querySelector(".table-export-wrap")?.remove();
      if (control) actionSlot.insertBefore(control, actionSlot.firstChild);
    },
    getExportState() {
      const query = currentQuery();
      const rows = configuredRows();
      return {
        itemIds: rows.map((row) => String(row.id ?? row.tenant?.id)),
        columns: orderedColumns()
          .filter((col) => visible.get(col.key) && col.key !== "actions")
          .map((col) => col.key),
        sort: sortKey ? { key: sortKey, dir: sortDir } : null,
        groupBy: groupKey || null,
        filters: { query },
      };
    },
    setPageSize(size) {
      if (!pageSizeOptions.includes(Number(size))) return;
      pageSize = Number(size);
      page = 1;
      sizeSelect.value = String(pageSize);
      refresh();
    },
  };
  return tabla;
}
