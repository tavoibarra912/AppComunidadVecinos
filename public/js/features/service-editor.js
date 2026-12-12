import { api } from "../api.js";
import { state } from "../state.js";
import { toast, makeSelectSearchable, showValidationErrors } from "../utils.js";
import { createRichText } from "../rich-text.js";
import { coefficientCensus, coefficientCensusText } from "../coefficient-census.js";

export function buildServiceEditor(ctx, service, ui) {
  const {
    el,
    button,
    iconButton,
    tabBar,
    field,
    euroField,
    hint,
    info,
    money,
    amount,
    parseMoneyInput,
    parseReadingInput,
    formatReading,
    madridDate,
    serviceLabels,
    serviceMethods,
    serviceBillings,
    renderPanel,
    reloadAll,
    showService,
  } = ui;
  const editing = !!service;
  const shell = el("section", undefined, "fee-service-editor");
  const header = el("div", undefined, "fee-editor-heading");
  const copy = el("div");
  copy.append(
    el("p", "SERVICIOS", "eyebrow"),
    el("h2", editing ? "Editar servicio" : "Nuevo servicio"),
  );
  const close = iconButton("Cerrar formulario de servicio", requestClose, "cancel", "close");
  close.classList.add("btn-lg");
  close.querySelector("svg").setAttribute("width", "20");
  close.querySelector("svg").setAttribute("height", "20");
  header.append(copy, close);
  shell.append(header);
  info(
    shell,
    "Los campos marcados con * son obligatorios. Guarda el borrador y revisa la vista previa antes de emitir los recibos.",
  );
  const error = el("p", undefined, "fee-error");
  error.dataset.feeError = "";
  error.setAttribute("role", "alert");
  error.tabIndex = -1;
  error.hidden = true;
  shell.append(error);
  const form = el("form", undefined, "fee-service-form");
  form.noValidate = true;
  form.setAttribute("aria-label", "Formulario de servicio");
  shell.append(form);
  const panes = new Map();
  const sections = [
    ["general", "General"],
    ["split", "Reparto"],
    ["readings", "Lecturas"],
  ];
  const nav = tabBar(form, sections, "general", activate, "Secciones del servicio");
  const sectionId = `service-${ctx.id}`;
  for (const [id, label] of sections) {
    const pane = el("section", undefined, "fee-editor-pane");
    pane.dataset.servicePane = id;
    pane.id = `${sectionId}-${id}`;
    pane.setAttribute("role", "tabpanel");
    const tab = nav.querySelector(`[data-tab="${id}"]`);
    tab.id = `${pane.id}-tab`;
    tab.setAttribute("aria-controls", pane.id);
    pane.setAttribute("aria-labelledby", tab.id);
    pane.hidden = id !== "general";
    pane.append(
      el(
        "h3",
        label === "General"
          ? "Datos de la factura"
          : label === "Reparto"
            ? "Inmuebles y criterio de reparto"
            : "Lecturas de contador",
      ),
    );
    panes.set(id, pane);
    form.append(pane);
  }
  let dirty = false,
    saving = false;
  form.addEventListener("input", () => {
    dirty = true;
    error.hidden = true;
  });
  form.addEventListener("change", () => {
    dirty = true;
    error.hidden = true;
  });
  function activate(id) {
    if (saving) return;
    for (const [key, pane] of panes) {
      pane.hidden = key !== id;
      const tab = nav.querySelector(`[data-tab="${key}"]`);
      tab.classList.toggle("active", key === id);
      tab.setAttribute("aria-selected", String(key === id));
      tab.tabIndex = key === id ? 0 : -1;
    }
  }
  function fail(message, pane, input) {
    if (pane) activate(pane);
    error.textContent = message;
    error.hidden = false;
    if (input) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    } else error.focus();
    return false;
  }
  const discard = el("div", undefined, "fee-discard-notice");
  discard.hidden = true;
  discard.setAttribute("role", "alert");
  discard.append(
    el("p", "Tienes cambios sin guardar. ¿Quieres descartarlos?"),
    button("Seguir editando", () => {
      discard.hidden = true;
    }),
    button("Descartar cambios", leave),
  );
  shell.append(discard);
  function requestClose() {
    if (saving) return;
    if (dirty) {
      discard.hidden = false;
      discard.querySelector("button").focus();
    } else leave();
  }
  function leave() {
    ctx.serviceEditor = null;
    renderPanel(ctx.root, ctx);
    ctx.root.querySelector(".fee-services button")?.focus();
  }

  const general = panes.get("general");
  const grid = el("div", undefined, "fee-form-grid");
  general.append(grid);
  const serviceInput = field(
    grid,
    "Tipo de suministro *",
    "select",
    service?.service || "agua",
    Object.entries(serviceLabels),
  );
  serviceInput.required = true;
  serviceInput.dataset.noCombo = "";
  const supplier = field(grid, "Proveedor (opcional)", "text", service?.supplier || "");
  supplier.maxLength = 120;
  const invoice = field(grid, "Número de factura (opcional)", "text", service?.invoiceNumber || "");
  invoice.maxLength = 80;
  const period = field(
    grid,
    "Periodo de la factura *",
    "month",
    service?.period || madridDate().slice(0, 7),
  );
  period.required = true;
  const issueDate = field(
    grid,
    "Fecha de la factura *",
    "date",
    service?.issueDate || madridDate(),
  );
  issueDate.required = true;
  const dueDate = field(
    grid,
    "Vencimiento del recibo *",
    "date",
    service?.dueDate || defaultDueDate(),
  );
  dueDate.required = true;
  const total = euroField(grid, "Importe total de la factura (€) *", service?.totalAmount ?? "");
  hint(total, "Importe íntegro que se repartirá entre los inmuebles.");
  const legalBasis = field(
    grid,
    "Base legal o acuerdo de Junta (opcional)",
    "text",
    service?.legalBasis || "",
  );
  legalBasis.maxLength = 300;
  legalBasis.closest(".fee-field").classList.add("fee-field-wide");
  hint(
    legalBasis,
    "Necesaria para repartos distintos del coeficiente. Indica el acuerdo, la norma o el criterio aprobado.",
  );
  const centralHeating = field(
    grid,
    "¿Es calefacción o refrigeración centralizada? (opcional)",
    "checkbox",
    service?.centralHeating === true,
  );
  hint(
    centralHeating,
    "Marcá esta casilla solo si la factura corresponde al sistema centralizado del edificio (no a un equipo individual de la vivienda). No cambia el reparto: activa un aviso si la parte variable queda fuera del 60–75 % recomendado por el RD 736/2020.",
  );
  const notesWrap = el("div", undefined, "fee-field fee-field-wide rich-text-field");
  const notesLabel = el("span", "Observaciones (opcional)", "rich-text-label");
  notesLabel.id = `${sectionId}-notes-label`;
  const notesEditorBox = el("div", undefined, "rich-text-editor");
  const notesToolbar = el("div", undefined, "rich-text-toolbar");
  notesToolbar.setAttribute("role", "toolbar");
  notesToolbar.setAttribute("aria-label", "Formato de las observaciones");
  for (const [command, label, html] of [
    ["bold", "Negrita", "<strong>B</strong>"],
    ["italic", "Cursiva", "<em>I</em>"],
    ["underline", "Subrayado", "<u>U</u>"],
    ["insertUnorderedList", "Lista con viñetas", "• Lista"],
    ["insertOrderedList", "Lista numerada", "1. Lista"],
    ["createLink", "Insertar enlace", "Enlace"],
    ["removeFormat", "Quitar formato", "Limpiar"],
  ]) {
    const control = el("button");
    control.type = "button";
    control.dataset.richCommand = command;
    control.title = label;
    control.setAttribute("aria-label", label);
    control.innerHTML = html;
    notesToolbar.append(control);
  }
  const notesEditor = el("div", undefined, "rich-text-content");
  notesEditor.id = `${sectionId}-notes-editor`;
  notesEditor.contentEditable = "true";
  notesEditor.setAttribute("role", "textbox");
  notesEditor.setAttribute("aria-multiline", "true");
  notesEditor.setAttribute("aria-labelledby", notesLabel.id);
  notesEditor.dataset.placeholder = "Escribí observaciones sobre este servicio…";
  notesEditor.dataset.maxlength = "2000";
  notesEditorBox.append(notesToolbar, notesEditor);
  const notes = el("textarea");
  notes.name = "notes";
  notes.hidden = true;
  notes.maxLength = 2000;
  notesWrap.append(notesLabel, notesEditorBox, notes);
  grid.append(notesWrap);
  const notesRich = createRichText({
    editor: notesEditor,
    input: notes,
    toolbar: notesToolbar,
  });
  notesRich?.setValue(service?.notes || "");
  info(
    general,
    "El reparto queda congelado al guardar: los cambios posteriores de coeficientes, censo o titulares no alteran los importes aprobados.",
  );

  const split = panes.get("split");
  const method = field(
    split,
    "Criterio de reparto *",
    "select",
    service?.method || "coefficient",
    Object.entries(serviceMethods),
  );
  method.required = true;
  method.dataset.noCombo = "";
  hint(
    method,
    "Coeficiente: proporcional a la participación. Lecturas: solo consumo. Mixto: parte fija por coeficiente y variable por consumo. Manual: importes por inmueble.",
  );
  const census = coefficientCensus(ctx.data.properties || []);
  const censusWarning = el("p", "", "fee-warning");
  censusWarning.textContent = `${coefficientCensusText(census)}. La emisión por coeficiente quedará bloqueada hasta que los coeficientes sumen 100 %.`;
  split.append(censusWarning);
  const syncCensusWarning = () => {
    censusWarning.hidden = census.complete || !["coefficient", "mixed"].includes(method.value);
  };
  method.addEventListener("change", syncCensusWarning);
  syncCensusWarning();
  const billing = field(
    split,
    "Modo de facturación *",
    "select",
    service?.billing || "receipts",
    Object.entries(serviceBillings),
  );
  billing.required = true;
  billing.dataset.noCombo = "";
  hint(
    billing,
    "Con recibos se genera una deuda por inmueble. Solo reparto deja constancia informativa sin crear deuda ni recibos.",
  );
  const variableShare = field(
    split,
    "Parte variable de la factura (%) *",
    "number",
    service?.variableShare || 60,
  );
  variableShare.min = "1";
  variableShare.max = "99";
  hint(
    variableShare,
    "Porcentaje del total que se reparte por lecturas; el resto se reparte por coeficiente. Para calefacción centralizada se recomienda entre 60 % y 75 %.",
  );
  const variableShareField = variableShare.closest(".fee-field");

  const properties = ctx.data.properties || [];
  const selected = new Set(service?.propertyIds || properties.map((property) => property.id));
  const manualInputs = new Map();
  const selectedHeading = el("div", undefined, "detail-section-heading fee-included-heading");
  const selectedCopy = el("div");
  const selectedTitle = el("h4");
  selectedCopy.append(
    selectedTitle,
    el(
      "p",
      "Busca y vincula los inmuebles que participan en el servicio. Puedes quitar cualquiera antes de guardar.",
      "detail-section-subtitle",
    ),
  );
  const propertyActions = el("div", undefined, "heading-actions");
  const link = iconButton(
    "Vincular inmueble",
    () => {
      picker.hidden = !picker.hidden;
      if (!picker.hidden) picker.querySelector("input")?.focus();
    },
    "info",
    "link",
  );
  const all = button("Agregar todos", () => {
    properties.forEach((property) => selected.add(property.id));
    dirty = true;
    renderProperties();
  });
  propertyActions.append(all, link);
  selectedHeading.append(selectedCopy, propertyActions);
  split.append(selectedHeading);
  const picker = el("div", undefined, "community-edit-link-panel fee-property-picker");
  picker.hidden = true;
  const select = field(picker, "Inmueble a vincular (opcional)", "select");
  const confirm = iconButton(
    "Agregar inmueble seleccionado",
    () => {
      if (!select.value) {
        fail("Elige un inmueble en el buscador.", "split");
        return;
      }
      selected.add(select.value);
      dirty = true;
      renderProperties();
    },
    "save",
  );
  picker.append(
    confirm,
    iconButton(
      "Cerrar buscador de inmuebles",
      () => {
        picker.hidden = true;
      },
      "cancel",
      "close",
    ),
  );
  split.append(picker);
  const propertyList = el("div", undefined, "community-properties-list fee-selected-properties");
  const selectionSummary = el("p", undefined, "fee-selection-summary");
  selectionSummary.setAttribute("aria-live", "polite");
  split.append(propertyList, selectionSummary);

  const readingValues = new Map();
  function latestReading(propertyId) {
    return ctx.data.serviceMeters?.[serviceInput.value]?.[propertyId]?.reading;
  }
  function ensureReading(propertyId) {
    if (readingValues.has(propertyId)) return readingValues.get(propertyId);
    const saved = service?.readings?.[propertyId],
      latest = latestReading(propertyId),
      value = {
        previous: saved
          ? formatReading(saved.previous)
          : latest !== undefined
            ? formatReading(latest)
            : "0",
        current: saved ? formatReading(saved.current) : "",
      };
    readingValues.set(propertyId, value);
    return value;
  }
  function formatCoefficient(property) {
    const number = Number(String(property.coefficient).replace(",", "."));
    return Number.isFinite(number) ? number : 0;
  }
  function effectiveCoefficients() {
    const entries = properties.filter((property) => selected.has(property.id));
    const sum = entries.reduce((total, property) => total + formatCoefficient(property), 0);
    return new Map(
      entries.map((property) => [property.id, sum ? (formatCoefficient(property) / sum) * 100 : 0]),
    );
  }
  function renderProperties() {
    propertyList.replaceChildren();
    selectedTitle.textContent = `Inmuebles incluidos (${selected.size}) *`;
    const available = properties.filter((property) => !selected.has(property.id));
    select.replaceChildren();
    for (const [value, label] of [
      ["", "Buscar inmueble…"],
      ...available.map((property) => [
        property.id,
        `${property.plot} · coeficiente ${property.coefficient} %`,
      ]),
    ]) {
      const option = el("option", label);
      option.value = value;
      select.append(option);
    }
    select.value = "";
    select.dispatchEvent(new Event("change"));
    for (const node of [confirm, link, all]) {
      node.disabled = !available.length;
      node.dataset.feeDisabled = String(!available.length);
    }
    const effective = effectiveCoefficients();
    for (const property of properties) {
      let input = manualInputs.get(property.id);
      if (!input) {
        const holder = el("div");
        input = euroField(
          holder,
          `${property.plot} · importe (€) *`,
          service?.allocations?.[property.id] ?? "",
        );
        input.addEventListener("input", updateSummary);
        manualInputs.set(property.id, input);
      }
      input.disabled = !selected.has(property.id) || method.value !== "manual";
      input.required = !input.disabled;
      input.closest(".fee-field").hidden = method.value !== "manual";
      if (!selected.has(property.id)) continue;
      const card = el("div", undefined, "community-property-card fee-property-card");
      const copy = el("div", undefined, "community-property-info");
      const live = state.properties.find((candidate) => candidate.id === property.id);
      const coefficient = effective.get(property.id) || 0;
      copy.append(
        el("span", property.plot, "community-property-title"),
        el(
          "span",
          `Coeficiente ${property.coefficient} %${
            method.value === "coefficient" || method.value === "mixed"
              ? ` · efectivo ${coefficient.toFixed(2)} %`
              : ""
          }${live?.address ? ` · ${live.address}` : ""}`,
          "community-property-sub",
        ),
      );
      card.append(
        copy,
        input.closest(".fee-field"),
        iconButton(
          `Quitar inmueble ${property.plot}`,
          () => {
            selected.delete(property.id);
            dirty = true;
            renderProperties();
          },
          "delete",
          "remove",
        ),
      );
      propertyList.append(card);
    }
    if (!selected.size)
      info(
        propertyList,
        "No hay inmuebles incluidos. Usa el botón de vincular o agrega todos los de la comunidad.",
      );
    updateSummary();
    renderReadings();
  }
  method.addEventListener("change", renderProperties);
  billing.addEventListener("change", updateSummary);
  serviceInput.addEventListener("change", () => {
    if (!editing)
      for (const property of properties)
        if (!ensureReading(property.id).current)
          ensureReading(property.id).previous =
            latestReading(property.id) !== undefined
              ? formatReading(latestReading(property.id))
              : "0";
    renderReadings();
  });

  const readingsPane = panes.get("readings");
  const readingsIntro = el("div");
  readingsPane.append(readingsIntro);
  const readingsBox = el("div", undefined, "fee-readings");
  const readingsSummary = el("p", undefined, "fee-selection-summary");
  readingsSummary.setAttribute("aria-live", "polite");
  readingsPane.append(readingsBox, readingsSummary);
  // Fotos elegidas en esta edición y todavía no subidas (se envían al guardar).
  const pendingReadingPhotos = new Map();
  function renderReadings() {
    readingsBox.replaceChildren();
    readingsIntro.replaceChildren();
    if (!["reading", "mixed"].includes(method.value)) {
      info(
        readingsIntro,
        "Este reparto no usa lecturas. Elige «Por lecturas de contador» o «Mixto» en Reparto para cargar los contadores.",
      );
      readingsSummary.textContent = "";
      return;
    }
    info(
      readingsIntro,
      "La lectura anterior se propone desde la última factura del mismo suministro. Puedes corregirla antes de guardar.",
    );
    const entries = properties.filter((property) => selected.has(property.id));
    if (!entries.length) {
      info(readingsIntro, "Agrega inmuebles en Reparto para cargar sus lecturas.");
      readingsSummary.textContent = "";
      return;
    }
    for (const property of entries) {
      const value = ensureReading(property.id);
      const card = el("div", undefined, "fee-reading-row");
      const title = el("div", undefined, "fee-reading-heading");
      const latest = ctx.data.serviceMeters?.[serviceInput.value]?.[property.id];
      title.append(
        el("strong", property.plot),
        el(
          "span",
          latest
            ? `Última lectura: ${formatReading(latest.reading)} m³ · ${latest.period}`
            : "Sin lectura anterior registrada",
          "fee-field-hint",
        ),
      );
      card.append(title);
      const previous = field(card, "Lectura anterior (m³) *", "text", value.previous);
      previous.inputMode = "decimal";
      previous.maxLength = 12;
      previous.dataset.reading = "previous";
      previous.required = true;
      const current = field(card, "Lectura actual (m³) *", "text", value.current);
      current.inputMode = "decimal";
      current.maxLength = 12;
      current.dataset.reading = "current";
      current.required = true;
      const consumption = el("span", "", "fee-reading-consumption");
      consumption.setAttribute("aria-live", "polite");
      function updateReading() {
        value.previous = previous.value;
        value.current = current.value;
        inputChanged();
        const before = parseReadingInput(previous.value),
          after = parseReadingInput(current.value);
        consumption.textContent =
          before === null || after === null
            ? "Lecturas pendientes de completar"
            : after < before
              ? "La lectura actual es menor que la anterior"
              : `Consumo: ${formatReading(after - before)} m³`;
        consumption.classList.toggle(
          "is-invalid",
          before !== null && after !== null && after < before,
        );
        updateSummary();
      }
      function inputChanged() {
        dirty = true;
        error.hidden = true;
      }
      previous.addEventListener("input", updateReading);
      current.addEventListener("input", updateReading);
      card.append(consumption);

      const photos = el("div", undefined, "fee-reading-photos");
      const photosHeader = el("div", undefined, "fee-photos-header");
      photosHeader.append(
        el("span", "Fotos del contador (opcional)", "fee-field-label"),
        el(
          "span",
          "Adjuntá una o más fotos como referencia de la lectura. Máximo 6 por inmueble y 10 MB por archivo.",
          "fee-field-hint",
        ),
      );
      photos.append(photosHeader);

      const existingPhotos = (service?.attachments || []).filter(
        (attachment) => attachment.kind === "reading" && attachment.propertyId === property.id,
      );
      if (existingPhotos.length > 0) {
        const existingSection = el("div", undefined, "fee-photos-existing");
        existingSection.append(el("h4", "Fotos guardadas", "fee-photos-subtitle"));
        for (const photo of existingPhotos) {
          const row = el("div", undefined, "fee-proof");
          const link = el("a", photo.fileName);
          link.href = `/api/fees/service-attachments/${encodeURIComponent(photo.id)}/download`;
          link.download = photo.fileName;
          row.append(link);
          row.append(
            iconButton(
              `Quitar ${photo.fileName}`,
              async () => {
                await api.fees(`/service-attachments/${encodeURIComponent(photo.id)}`, "DELETE");
                service.attachments = (service.attachments || []).filter(
                  (item) => item.id !== photo.id,
                );
                renderReadings();
                toast("Foto del contador eliminada.");
              },
              "delete",
              "trash",
            ),
          );
          existingSection.append(row);
        }
        photos.append(existingSection);
      }

      const uploadSection = el("div", undefined, "fee-photos-upload");
      uploadSection.append(el("h4", "Agregar fotos nuevas", "fee-photos-subtitle"));
      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "image/png,image/jpeg,image/webp";
      fileInput.multiple = true;
      fileInput.id = `service-reading-photos-${property.id}`;
      const fileLabel = el("label", undefined, "fee-field fee-photos-dropzone");
      const fileCaption = el("span", "Agregar fotos", "fee-field-label");
      fileCaption.htmlFor = fileInput.id;
      fileLabel.append(fileCaption, fileInput);
      const pendingList = el("ul", undefined, "fee-reading-photo-list");
      function renderPending() {
        pendingList.replaceChildren();
        for (const [index, file] of (pendingReadingPhotos.get(property.id) || []).entries()) {
          const item = el("li", file.name);
          const remove = el("button", "Quitar", "text-link-button");
          remove.type = "button";
          remove.addEventListener("click", () => {
            const list = pendingReadingPhotos.get(property.id) || [];
            list.splice(index, 1);
            if (list.length) pendingReadingPhotos.set(property.id, list);
            else pendingReadingPhotos.delete(property.id);
            renderPending();
          });
          item.append(" ", remove);
          pendingList.append(item);
        }
      }
      fileInput.addEventListener("change", () => {
        const list = pendingReadingPhotos.get(property.id) || [];
        const existingCount = (service?.attachments || []).filter(
          (attachment) => attachment.kind === "reading" && attachment.propertyId === property.id,
        ).length;
        let total = existingCount + list.length;
        for (const file of fileInput.files || []) {
          if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
            toast(`"${file.name}" no es una imagen PNG, JPG o WebP.`);
            continue;
          }
          if (file.size > 10 * 1024 * 1024) {
            toast(`"${file.name}" supera 10 MB y no se agregó.`);
            continue;
          }
          if (total >= 6) {
            toast("Cada contador admite hasta 6 fotos de referencia.");
            break;
          }
          list.push(file);
          total += 1;
        }
        if (list.length) pendingReadingPhotos.set(property.id, list);
        fileInput.value = "";
        renderPending();
        dirty = true;
      });
      uploadSection.append(fileLabel, pendingList);
      photos.append(uploadSection);
      card.append(photos);

      readingsBox.append(card);
      updateReading();
    }
    updateSummary();
  }
  function readingError() {
    if (!["reading", "mixed"].includes(method.value)) return "";
    for (const property of properties.filter((item) => selected.has(item.id))) {
      const value = ensureReading(property.id),
        previous = parseReadingInput(value.previous),
        current = parseReadingInput(value.current);
      if (previous === null) return `${property.plot}: la lectura anterior no es válida.`;
      if (current === null) return `${property.plot}: la lectura actual no es válida.`;
      if (current < previous)
        return `${property.plot}: la lectura actual no puede ser menor que la anterior.`;
    }
    return "";
  }

  const footer = el("div", undefined, "fee-editor-footer");
  const footerSummary = el("p", undefined, "fee-editor-summary");
  const save = iconButton(
    editing ? "Guardar cambios" : "Crear servicio",
    saveDraft,
    "save",
    "disk",
    true,
  );
  save.classList.add("btn-lg");
  save.dataset.feeDefaultAction = "";
  const back = iconButton("Volver a servicios", requestClose, "cancel", "close");
  back.classList.add("btn-lg");
  const footerActions = el("div", undefined, "fee-service-actions");
  footerActions.append(back, save);
  footer.append(footerSummary, footerActions);
  form.append(footer);

  function updateSummary() {
    const expected = parseMoneyInput(total.value) || 0;
    const manualSum = [...selected].reduce(
      (sum, id) => sum + (parseMoneyInput(manualInputs.get(id)?.value) || 0),
      0,
    );
    selectionSummary.textContent =
      method.value === "manual"
        ? `${selected.size} ${selected.size === 1 ? "inmueble" : "inmuebles"} · Repartido ${money(manualSum)} de ${money(expected)}`
        : `${selected.size} ${selected.size === 1 ? "inmueble seleccionado" : "inmuebles seleccionados"} · ${
            method.value === "coefficient"
              ? "Reparto proporcional por coeficiente"
              : method.value === "reading"
                ? "Reparto por lecturas"
                : method.value === "mixed"
                  ? `Parte variable ${variableShare.value || 0} % por lecturas`
                  : "Importes manuales"
          }`;
    readingsSummary.textContent = ["reading", "mixed"].includes(method.value)
      ? `${selected.size} ${selected.size === 1 ? "contador" : "contadores"} · Consumo total ${formatReading(
          [...selected].reduce((sum, id) => {
            const value = readingValues.get(id) || {};
            const previous = parseReadingInput(value.previous),
              current = parseReadingInput(value.current);
            return (
              sum +
              (previous !== null && current !== null && current >= previous
                ? current - previous
                : 0)
            );
          }, 0),
        )} m³`
      : "";
    footerSummary.textContent = `${money(expected)} · ${selected.size} ${
      selected.size === 1 ? "inmueble" : "inmuebles"
    } · ${serviceLabels[serviceInput.value]}`;
  }
  total.addEventListener("input", updateSummary);
  variableShare.addEventListener("input", updateSummary);

  async function saveDraft() {
    if (saving) return;
    error.hidden = true;
    for (const input of form.querySelectorAll("input,select,textarea")) {
      if (input.disabled || input.closest(".fee-property-picker")) continue;
      if (input.dataset.money !== undefined)
        input.setCustomValidity(
          parseMoneyInput(input.value) > 0
            ? ""
            : "Introducí un importe positivo con un máximo de dos decimales.",
        );
      if (input.dataset.reading !== undefined)
        input.setCustomValidity(
          parseReadingInput(input.value) !== null
            ? ""
            : "Introduce una lectura válida con hasta tres decimales.",
        );
      if (!input.checkValidity())
        return fail(
          `${input.labels?.[0]?.textContent || "Revisa el campo"}: ${input.validationMessage}`,
          input.closest("[data-service-pane]")?.dataset.servicePane,
          input,
        );
    }
    if (!selected.size) return fail("Elige al menos un inmueble.", "split");
    const expected = parseMoneyInput(total.value);
    if (
      method.value === "manual" &&
      [...selected].reduce(
        (sum, id) => sum + (parseMoneyInput(manualInputs.get(id)?.value) || 0),
        0,
      ) !== expected
    )
      return fail(
        "La suma de importes por inmueble debe coincidir con el total de la factura.",
        "split",
      );
    const readingMessage = readingError();
    if (readingMessage) return fail(readingMessage, "readings");
    saving = true;
    save.disabled = close.disabled = back.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      const saved = await api.fees(
        editing
          ? `/services/${encodeURIComponent(service.id)}`
          : `/communities/${encodeURIComponent(ctx.id)}/services`,
        editing ? "PUT" : "POST",
        {
          service: serviceInput.value,
          supplier: supplier.value,
          invoiceNumber: invoice.value,
          period: period.value,
          issueDate: issueDate.value,
          dueDate: dueDate.value,
          totalAmount: total.value,
          billing: billing.value,
          method: method.value,
          variableShare: variableShare.value,
          centralHeating: centralHeating.checked,
          legalBasis: legalBasis.value,
          notes: notes.value,
          propertyIds: [...selected],
          manual: Object.fromEntries([...selected].map((id) => [id, manualInputs.get(id).value])),
          readings: Object.fromEntries(
            [...selected].map((id) => {
              const value = ensureReading(id);
              return [id, { previous: value.previous, current: value.current }];
            }),
          ),
        },
      );
      const photoErrors = [];
      for (const [propertyId, files] of pendingReadingPhotos) {
        // Si el inmueble se quitó del reparto, sus fotos ya no aplican.
        if (!selected.has(propertyId)) continue;
        for (const file of files) {
          const formData = new FormData();
          formData.append("file", file);
          try {
            await api.fees(
              `/services/${encodeURIComponent(saved.id)}/reading-photos/${encodeURIComponent(propertyId)}`,
              "POST",
              formData,
            );
          } catch (failure) {
            const plot =
              state.properties.find((property) => property.id === propertyId)?.plot || propertyId;
            photoErrors.push(`${plot} · ${file.name}: ${failure.message}`);
          }
        }
      }
      pendingReadingPhotos.clear();
      ctx.serviceEditor = null;
      await reloadAll();
      toast(
        editing ? "Servicio actualizado." : "Servicio guardado. Todavía no se emitieron recibos.",
      );
      showService(saved.id);
      if (photoErrors.length)
        showValidationErrors(
          photoErrors,
          "El servicio se guardó, pero algunas fotos no se pudieron subir",
        );
    } catch (failure) {
      showValidationErrors([failure.message], "No se pudo guardar el servicio");
    } finally {
      saving = false;
      save.disabled = close.disabled = back.disabled = false;
      form.removeAttribute("aria-busy");
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveDraft();
  });
  function toggleMethod() {
    variableShareField.hidden = method.value !== "mixed";
    variableShare.disabled = method.value !== "mixed";
    variableShare.required = method.value === "mixed";
    renderReadings();
  }
  method.addEventListener("change", toggleMethod);
  toggleMethod();
  renderProperties();
  makeSelectSearchable(select, "Buscar inmueble…");
  const search = select.closest(".combo-box")?.querySelector("input");
  if (search) {
    search.setAttribute("aria-label", "Buscar inmueble para vincular");
    select.closest(".fee-field").querySelector("label").htmlFor = search.id;
  }
  ctx.serviceEditor = shell;
  ctx.tab = "services";
  renderPanel(ctx.root, ctx);
  serviceInput.focus();

  function defaultDueDate() {
    const due = new Date(`${madridDate()}T12:00:00Z`);
    due.setUTCDate(due.getUTCDate() + 30);
    return due.toISOString().slice(0, 10);
  }
}
