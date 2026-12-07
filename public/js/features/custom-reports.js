import { state, hasPermission } from "../state.js";

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Error ${response.status}`);
  }
  return response;
}

function option(select, value, label) {
  select.add(new Option(label, value));
}

export async function openCustomReportsBuilder(root) {
  const dialog = document.createElement("dialog");
  dialog.className = "custom-reports-dialog";
  dialog.setAttribute("aria-labelledby", "custom-reports-title");
  dialog.addEventListener("close", () => dialog.remove(), { once: true });

  const heading = document.createElement("div");
  heading.className = "custom-reports-heading";
  const title = document.createElement("h2");
  title.id = "custom-reports-title";
  title.textContent = "Constructor de informes";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "secondary-button";
  close.textContent = "Cerrar";
  close.addEventListener("click", () => dialog.close());
  heading.append(title, close);
  dialog.append(heading);

  const savedBar = document.createElement("div");
  savedBar.className = "custom-reports-saved";
  const savedSelect = document.createElement("select");
  savedSelect.className = "filter-select";
  const loadButton = document.createElement("button");
  loadButton.type = "button";
  loadButton.className = "secondary-button";
  loadButton.textContent = "Abrir";
  const newButton = document.createElement("button");
  newButton.type = "button";
  newButton.className = "secondary-button";
  newButton.textContent = "Nuevo";
  savedBar.append(savedSelect, loadButton, newButton);
  dialog.append(savedBar);

  const form = document.createElement("div");
  form.className = "custom-reports-form";
  const name = document.createElement("input");
  name.type = "text";
  name.maxLength = 80;
  name.placeholder = "Nombre del informe";
  name.setAttribute("aria-label", "Nombre del informe");
  const description = document.createElement("textarea");
  description.maxLength = 500;
  description.placeholder = "Descripción";
  description.setAttribute("aria-label", "Descripción");
  const datasetSelect = document.createElement("select");
  datasetSelect.className = "filter-select";
  datasetSelect.setAttribute("aria-label", "Fuente de datos");
  const filters = document.createElement("div");
  filters.className = "custom-reports-filters";
  const columns = document.createElement("select");
  columns.multiple = true;
  columns.size = 6;
  columns.setAttribute("aria-label", "Métricas y dimensiones");
  const sortBy = document.createElement("select");
  sortBy.className = "filter-select";
  sortBy.setAttribute("aria-label", "Ordenar por");
  const sortDir = document.createElement("select");
  sortDir.className = "filter-select";
  option(sortDir, "asc", "Ascendente");
  option(sortDir, "desc", "Descendente");
  const groupBy = document.createElement("select");
  groupBy.className = "filter-select";
  groupBy.setAttribute("aria-label", "Agrupar por");
  option(groupBy, "", "Sin agrupación");
  const sourceInfo = document.createElement("p");
  sourceInfo.className = "custom-reports-source";
  const actionBar = document.createElement("div");
  actionBar.className = "custom-reports-actions";
  const makeButton = (text) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button";
    button.textContent = text;
    return button;
  };
  const previewButton = makeButton("Previsualizar");
  const saveButton = makeButton("Guardar");
  const duplicateButton = makeButton("Duplicar");
  const deleteButton = makeButton("Eliminar");
  const exportCsvButton = makeButton("Exportar CSV");
  const exportXlsxButton = makeButton("Exportar XLSX");
  actionBar.append(
    previewButton,
    saveButton,
    duplicateButton,
    deleteButton,
    exportCsvButton,
    exportXlsxButton,
  );
  form.append(
    name,
    description,
    datasetSelect,
    filters,
    columns,
    sortBy,
    sortDir,
    groupBy,
    sourceInfo,
    actionBar,
  );
  dialog.append(form);

  const status = document.createElement("p");
  status.className = "custom-reports-status";
  status.setAttribute("role", "status");
  dialog.append(status);
  const preview = document.createElement("div");
  preview.className = "custom-reports-preview";
  dialog.append(preview);
  root.append(dialog);
  dialog.showModal();

  let catalog = [];
  let savedReports = [];
  let currentReportId = "";
  let lastPreviewIds = [];

  const showError = (error) => {
    status.textContent = error.message || "No se pudo completar la operación.";
    status.classList.add("error");
  };
  const clearStatus = () => {
    status.textContent = "";
    status.classList.remove("error");
  };
  const filtersFor = (dataset) => {
    const values = {};
    for (const control of filters.querySelectorAll("[data-filter]"))
      if (control.value) values[control.dataset.filter] = control.value;
    return Object.fromEntries(
      Object.entries(values).filter(([key]) => dataset.filters.includes(key)),
    );
  };
  const configFor = () => {
    const dataset = catalog.find((entry) => entry.id === datasetSelect.value);
    if (!dataset) throw new Error("Selecciona una fuente de datos.");
    const selectedColumns = [...columns.selectedOptions].map((item) => item.value);
    if (!selectedColumns.length) throw new Error("Selecciona al menos una métrica o dimensión.");
    return {
      tableId: dataset.id,
      columns: selectedColumns,
      filters: filtersFor(dataset),
      sort: sortBy.value ? { key: sortBy.value, dir: sortDir.value } : null,
      groupBy: groupBy.value || null,
    };
  };
  const refreshSaved = async () => {
    const response = await request("/api/custom-reports");
    savedReports = (await response.json()).items;
    savedSelect.replaceChildren();
    option(savedSelect, "", "Informes guardados");
    savedReports.forEach((report) => option(savedSelect, report.id, report.name));
  };
  const renderDefinition = (dataset, config = null) => {
    filters.replaceChildren();
    columns.replaceChildren();
    sortBy.replaceChildren();
    option(sortBy, "", "Sin orden");
    groupBy.replaceChildren();
    option(groupBy, "", "Sin agrupación");
    for (const column of dataset.columns) {
      const label = `${column.label} (${column.type || "texto"})`;
      option(columns, column.key, label);
      option(sortBy, column.key, column.label);
      option(groupBy, column.key, column.label);
    }
    const selected = new Set(
      config?.columns || dataset.columns.slice(0, 3).map((column) => column.key),
    );
    for (const item of columns.options) item.selected = selected.has(item.value);
    if (config?.sort) {
      sortBy.value = config.sort.key;
      sortDir.value = config.sort.dir;
    }
    groupBy.value = config?.groupBy || "";

    const currentFilters = config?.filters || {};
    const supportedFilters = dataset.filters.filter((key) =>
      ["communityId", "period", "status", "category", "action", "query"].includes(key),
    );
    for (const key of supportedFilters) {
      const label = document.createElement("label");
      label.className = "custom-reports-filter";
      const caption = document.createElement("span");
      caption.textContent =
        {
          communityId: "Comunidad",
          period: "Periodo",
          status: "Estado",
          category: "Categoría",
          action: "Acción",
          query: "Texto",
        }[key] || key;
      let control;
      if (key === "communityId") {
        control = document.createElement("select");
        control.className = "filter-select";
        option(control, "", "Todas las comunidades");
        (state.communities || [])
          .filter((community) => hasPermission("community:read", community.id))
          .forEach((community) => option(control, community.id, community.name));
      } else {
        control = document.createElement("input");
        control.type = key === "period" ? "month" : "text";
        control.maxLength = 120;
      }
      control.dataset.filter = key;
      control.value = currentFilters[key] || "";
      label.append(caption, control);
      filters.append(label);
    }
    sourceInfo.textContent = `${dataset.formulas || ""} · Unidades: ${dataset.units || "No indicadas"} · Fuente: ${dataset.source || "No indicada"} · Ámbito: ${dataset.scope || "Permisos efectivos"}`;
  };
  const drawPreview = (data) => {
    preview.replaceChildren();
    lastPreviewIds = data.rows.map((row) => row.id);
    const summary = document.createElement("p");
    summary.textContent = `${data.rows.length} filas de ${data.total} coincidencias · ${data.formulas} · ${data.units} · Fuente: ${data.source}`;
    preview.append(summary);
    if (!data.rows.length) {
      const empty = document.createElement("p");
      empty.textContent = "No hay datos para estos filtros.";
      preview.append(empty);
      return;
    }
    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    data.columns.forEach((column) => {
      const th = document.createElement("th");
      th.textContent = column.label;
      headerRow.append(th);
    });
    head.append(headerRow);
    const body = document.createElement("tbody");
    data.rows.forEach((row) => {
      const tr = document.createElement("tr");
      data.columns.forEach((column) => {
        const td = document.createElement("td");
        td.textContent = String(row[column.key] ?? "");
        tr.append(td);
      });
      body.append(tr);
    });
    table.append(head, body);
    preview.append(table);
  };
  const runPreview = async () => {
    clearStatus();
    const config = configFor();
    const response = await request("/api/custom-reports/preview", {
      method: "POST",
      body: JSON.stringify({ config }),
    });
    drawPreview(await response.json());
    return config;
  };

  try {
    const response = await request("/api/custom-reports/catalog");
    catalog = await response.json();
    if (!catalog.length) throw new Error("No hay fuentes de informes disponibles para tu usuario.");
    catalog.forEach((dataset) => option(datasetSelect, dataset.id, dataset.title));
    renderDefinition(catalog[0]);
    await refreshSaved();
  } catch (error) {
    showError(error);
    return dialog;
  }

  datasetSelect.addEventListener("change", () => {
    const dataset = catalog.find((entry) => entry.id === datasetSelect.value);
    if (dataset) renderDefinition(dataset);
    preview.replaceChildren();
    lastPreviewIds = [];
  });
  newButton.addEventListener("click", () => {
    currentReportId = "";
    name.value = "";
    description.value = "";
    datasetSelect.value = catalog[0].id;
    renderDefinition(catalog[0]);
    preview.replaceChildren();
    lastPreviewIds = [];
    clearStatus();
  });
  loadButton.addEventListener("click", async () => {
    try {
      clearStatus();
      const id = savedSelect.value;
      if (!id) throw new Error("Selecciona un informe guardado.");
      const response = await request(`/api/custom-reports/${encodeURIComponent(id)}`);
      const report = await response.json();
      currentReportId = report.id;
      name.value = report.name;
      description.value = report.description;
      datasetSelect.value = report.config.tableId;
      const dataset = catalog.find((entry) => entry.id === report.config.tableId);
      if (!dataset) throw new Error("La fuente ya no está disponible con tus permisos.");
      renderDefinition(dataset, report.config);
      preview.replaceChildren();
      lastPreviewIds = [];
    } catch (error) {
      showError(error);
    }
  });
  previewButton.addEventListener("click", async () => {
    try {
      await runPreview();
    } catch (error) {
      showError(error);
    }
  });
  saveButton.addEventListener("click", async () => {
    try {
      const config = configFor();
      const method = currentReportId ? "PUT" : "POST";
      const path = currentReportId
        ? `/api/custom-reports/${encodeURIComponent(currentReportId)}`
        : "/api/custom-reports";
      const response = await request(path, {
        method,
        body: JSON.stringify({ name: name.value, description: description.value, config }),
      });
      const report = await response.json();
      currentReportId = report.id;
      await refreshSaved();
      savedSelect.value = report.id;
      clearStatus();
      status.textContent = "Informe guardado.";
    } catch (error) {
      showError(error);
    }
  });
  duplicateButton.addEventListener("click", async () => {
    try {
      if (!currentReportId) throw new Error("Guarda primero el informe que quieres duplicar.");
      const response = await request(
        `/api/custom-reports/${encodeURIComponent(currentReportId)}/duplicate`,
        { method: "POST", body: JSON.stringify({ name: `${name.value} (copia)` }) },
      );
      const report = await response.json();
      await refreshSaved();
      savedSelect.value = report.id;
      currentReportId = report.id;
      name.value = report.name;
      clearStatus();
      status.textContent = "Copia creada.";
    } catch (error) {
      showError(error);
    }
  });
  deleteButton.addEventListener("click", async () => {
    try {
      if (!currentReportId) throw new Error("Abre un informe guardado para eliminarlo.");
      await request(`/api/custom-reports/${encodeURIComponent(currentReportId)}`, {
        method: "DELETE",
      });
      currentReportId = "";
      name.value = "";
      description.value = "";
      preview.replaceChildren();
      lastPreviewIds = [];
      await refreshSaved();
      clearStatus();
      status.textContent = "Informe eliminado.";
    } catch (error) {
      showError(error);
    }
  });
  const exportReport = async (format) => {
    try {
      const config = await runPreview();
      if (!lastPreviewIds.length) throw new Error("No hay filas para exportar.");
      const response = await request("/api/custom-reports/export", {
        method: "POST",
        body: JSON.stringify({ config, format, itemIds: lastPreviewIds }),
      });
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name.value.trim() || "informe"}.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      clearStatus();
      status.textContent = `Informe exportado en ${format.toUpperCase()}.`;
    } catch (error) {
      showError(error);
    }
  };
  exportCsvButton.addEventListener("click", () => exportReport("csv"));
  exportXlsxButton.addEventListener("click", () => exportReport("xlsx"));

  return dialog;
}
