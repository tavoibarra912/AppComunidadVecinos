import crypto from "node:crypto";
import { db, listProperties } from "./db.js";
import { recordAudit } from "./audit.js";
import {
  problem,
  transaction,
  integer,
  money,
  validDate,
  today,
  feeCommunity,
  selectedChargeProperties,
  distribute,
  canManage,
  notify,
  receiptById,
  receiptConcept,
  receiptView,
  canRectifyReceipt,
  noticeDefaults,
  formatMoney,
} from "./fees.js";

export const serviceLabels = {
  luz: "Luz",
  agua: "Agua",
  gas: "Gas",
  gasoleo: "Gasóleo",
};
export const serviceMethods = {
  coefficient: "Por coeficiente de participación",
  reading: "Por lecturas de contador",
  mixed: "Mixto: parte fija y parte variable",
  manual: "Importes manuales por inmueble",
};
export const serviceBillings = {
  receipts: "Emitir un recibo por inmueble",
  informative: "Solo reparto informativo, sin deuda",
};

// Fotos de contadores: se guardan como adjuntos del servicio, separados de la
// factura mediante `kind` y vinculados al inmueble con `propertyId`.
for (const [column, definition] of [
  ["kind", "TEXT NOT NULL DEFAULT 'invoice'"],
  ["propertyId", "TEXT NOT NULL DEFAULT ''"],
]) {
  if (
    !db
      .prepare("PRAGMA table_info(service_attachments)")
      .all()
      .some((item) => item.name === column)
  )
    db.exec(`ALTER TABLE service_attachments ADD COLUMN ${column} ${definition}`);
}

if (
  !db
    .prepare("PRAGMA table_info(fee_receipts)")
    .all()
    .some((column) => column.name === "serviceBillId")
)
  db.exec("ALTER TABLE fee_receipts ADD COLUMN serviceBillId TEXT NOT NULL DEFAULT ''");

if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id='service-bills-v1'").get()) {
  transaction(() => {
    // El índice anterior impedía que un inmueble tuviera una cuota ordinaria y
    // un servicio con el mismo periodo. Se recrea excluyendo ambos tipos.
    db.exec("DROP INDEX IF EXISTS fee_receipts_period");
    db.exec(
      "CREATE UNIQUE INDEX fee_receipts_period ON fee_receipts(communityId,propertyId,period) WHERE cancelledAt='' AND assessmentId='' AND serviceBillId=''",
    );
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS fee_receipts_assessment ON fee_receipts(communityId,propertyId,assessmentId,installment) WHERE cancelledAt='' AND assessmentId<>''",
    );
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS fee_receipts_service ON fee_receipts(communityId,propertyId,serviceBillId) WHERE cancelledAt='' AND serviceBillId<>''",
    );
    db.prepare("INSERT INTO schema_migrations(id) VALUES('service-bills-v1')").run();
  });
} else {
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS fee_receipts_period ON fee_receipts(communityId,propertyId,period) WHERE cancelledAt='' AND assessmentId='' AND serviceBillId=''",
  );
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS fee_receipts_service ON fee_receipts(communityId,propertyId,serviceBillId) WHERE cancelledAt='' AND serviceBillId<>''",
  );
}

const now = () => new Date().toISOString();

function audit(actor, action, id, details) {
  recordAudit({
    actor,
    action: `fee.service.${action}`,
    resourceType: "fee",
    resourceId: id,
    details,
  });
}

function text(value, label, max, required = false) {
  const result = typeof value === "string" ? value.trim() : "";
  if (required && !result) throw problem(`Indicá ${label}.`);
  if (result.length > max) throw problem(`${label} no puede superar ${max} caracteres.`);
  return result;
}

function readingValue(value, label) {
  const source = String(value ?? "")
    .trim()
    .replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(source))
    throw problem(`${label}: indicá una lectura válida con hasta tres decimales (m³).`);
  const result = Math.round(Number(source) * 1000);
  if (!Number.isSafeInteger(result) || result < 0)
    throw problem(`${label}: la lectura no es válida.`);
  return result;
}

function serviceReminders(input) {
  const defaults = noticeDefaults("service"),
    reminders = {};
  for (const [key, max] of [
    ["beforeDays", 60],
    ["afterDays", 365],
    ["repeatDays", 365],
  ])
    reminders[key] = integer(input.reminders?.[key] ?? defaults[key], 0, max, key);
  for (const key of ["internal", "email"]) {
    reminders[key] = input.reminders?.[key] ?? defaults[key];
    if (typeof reminders[key] !== "boolean") throw problem("Canal de avisos no válido.");
  }
  return reminders;
}

export function serviceBillById(id) {
  const row = db.prepare("SELECT * FROM service_bills WHERE id=?").get(id);
  if (!row) throw problem("Servicio no encontrado.", 404);
  return row;
}

function payload(row) {
  return JSON.parse(row.data);
}

function parsePeriod(value) {
  if (typeof value !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(value))
    throw problem("Indicá un periodo de factura válido (AAAA-MM).");
  return value;
}

function coefficientData(entries, all) {
  let sum = 0;
  for (const entry of entries) {
    const source = String(entry.property.participationCoef).replace(",", ".").trim();
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(source) || Number(source) <= 0 || Number(source) > 100)
      throw problem(`${entry.property.plot}: coeficiente no válido (hasta cuatro decimales).`);
    entry.weight = Math.round(Number(source) * 10000);
    sum += entry.weight;
  }
  if (!sum) throw problem("Los coeficientes seleccionados suman cero.");
  if (entries.length === all.length && sum !== 1000000)
    throw problem(
      `Los coeficientes suman ${(sum / 10000).toFixed(4)} %. Deben sumar 100 %. Revisá los inmuebles.`,
    );
  return Object.fromEntries(
    entries.map((entry) => [entry.property.id, Math.round((entry.weight / sum) * 1000000) / 10000]),
  );
}

function readingData(entries, input, defaultDate, existing = {}) {
  const readings = {};
  for (const entry of entries) {
    const item = input.readings?.[entry.property.id];
    const previous = readingValue(item?.previous, `${entry.property.plot}: lectura anterior`);
    const current = readingValue(item?.current, `${entry.property.plot}: lectura actual`);
    if (current < previous)
      throw problem(
        `${entry.property.plot}: la lectura actual no puede ser menor que la anterior.`,
      );
    const saved = existing?.[entry.property.id];
    const rawDate = typeof item?.date === "string" ? item.date.trim() : "";
    if (rawDate && !validDate(rawDate))
      throw problem(`${entry.property.plot}: la fecha de lectura no es válida.`);
    const incident =
      item?.incident === undefined
        ? saved?.incident || ""
        : text(item.incident, `${entry.property.plot}: la incidencia`, 500);
    readings[entry.property.id] = {
      previous,
      current,
      consumption: current - previous,
      date: rawDate || saved?.date || defaultDate,
      incident,
    };
  }
  return readings;
}

function proportional(total, entries, label) {
  if (total <= 0) throw problem(`${label} debe ser mayor que cero.`);
  if (!entries.length) throw problem(`No hay inmuebles con consumo para ${label}.`);
  return distribute(total, entries);
}

export function saveService(communityId, input, actor, id = "") {
  feeCommunity(communityId);
  const service = input.service;
  if (!Object.hasOwn(serviceLabels, service)) throw problem("Tipo de suministro no válido.");
  const supplier = text(input.supplier, "el proveedor", 120);
  const invoiceNumber = text(input.invoiceNumber, "el número de factura", 80);
  const period = parsePeriod(input.period);
  if (!validDate(input.issueDate)) throw problem("La fecha de factura no es válida.");
  if (!validDate(input.dueDate)) throw problem("El vencimiento no es válido.");
  if (input.dueDate < input.issueDate)
    throw problem("El vencimiento no puede ser anterior a la fecha de factura.");
  const totalAmount = money(input.totalAmount, "El importe total");
  if (!Object.hasOwn(serviceBillings, input.billing))
    throw problem("Modo de facturación no válido.");
  if (!Object.hasOwn(serviceMethods, input.method)) throw problem("Criterio de reparto no válido.");
  const billing = input.billing;
  const method = input.method;
  const legalBasis = text(input.legalBasis, "la base legal", 300);
  const notes = text(input.notes, "las notas", 2000);
  const centralHeating = input.centralHeating === true;
  let variableShare = 0;
  if (method === "mixed") {
    variableShare = integer(Number(input.variableShare), 1, 99, "Porcentaje de la parte variable");
  }
  const { all, selected, entries } = selectedChargeProperties(communityId, input);
  const coefficients = {},
    effectiveCoefficients = {};
  if (method === "coefficient" || method === "mixed") {
    const effective = coefficientData(entries, all);
    for (const entry of entries) {
      coefficients[entry.property.id] = entry.property.participationCoef;
      effectiveCoefficients[entry.property.id] = effective[entry.property.id];
    }
  } else {
    for (const entry of entries) coefficients[entry.property.id] = entry.property.participationCoef;
  }

  const existingReadings = id ? payload(serviceBillById(id)).readings || {} : {};
  const readings =
    method === "reading" || method === "mixed"
      ? readingData(entries, input, input.issueDate, existingReadings)
      : {};
  const allocations = {},
    fixedParts = new Map(),
    variableParts = new Map(),
    omitted = [],
    warnings = [];

  if (method === "coefficient") {
    for (const entry of distribute(totalAmount, entries)) {
      if (entry.amount <= 0)
        throw problem(
          `${entry.property.plot}: el reparto le asigna cero euros. Ajustá la selección o el importe.`,
        );
      allocations[entry.property.id] = entry.amount;
    }
  } else if (method === "manual") {
    let sum = 0;
    for (const entry of entries) {
      const amount = money(input.manual?.[entry.property.id], `Importe de ${entry.property.plot}`);
      allocations[entry.property.id] = amount;
      sum += amount;
    }
    if (sum !== totalAmount)
      throw problem("La suma de importes por inmueble debe coincidir con el total de la factura.");
  } else if (method === "reading") {
    const withConsumption = entries.filter((entry) => readings[entry.property.id].consumption > 0);
    for (const entry of entries)
      if (!readings[entry.property.id].consumption) {
        omitted.push({
          propertyId: entry.property.id,
          plot: entry.property.plot,
          reason: "Sin consumo en el periodo",
        });
        warnings.push(`${entry.property.plot}: sin consumo; no se genera recibo de este servicio.`);
      }
    for (const entry of proportional(
      totalAmount,
      withConsumption.map((entry) => ({
        ...entry,
        weight: readings[entry.property.id].consumption,
      })),
      "el reparto por lecturas",
    )) {
      if (entry.amount <= 0)
        throw problem(
          `${entry.property.plot}: el reparto le asigna cero euros. Revisá las lecturas o el importe.`,
        );
      allocations[entry.property.id] = entry.amount;
      variableParts.set(entry.property.id, entry.amount);
    }
  } else {
    const variableAmount = Math.round((totalAmount * variableShare) / 100);
    const fixedAmount = totalAmount - variableAmount;
    if (fixedAmount <= 0 || variableAmount <= 0)
      throw problem(
        "El importe es demasiado bajo para separar la parte fija y la variable. Ajustá el total o el porcentaje.",
      );
    const withConsumption = entries.filter((entry) => readings[entry.property.id].consumption > 0);
    if (!withConsumption.length)
      throw problem(
        "Todas las lecturas tienen consumo cero: no se puede repartir la parte variable.",
      );
    for (const entry of distribute(fixedAmount, entries))
      fixedParts.set(entry.property.id, entry.amount);
    for (const entry of proportional(
      variableAmount,
      withConsumption.map((entry) => ({
        ...entry,
        weight: readings[entry.property.id].consumption,
      })),
      "la parte variable",
    ))
      variableParts.set(entry.property.id, entry.amount);
    for (const entry of entries) {
      const fixed = fixedParts.get(entry.property.id) || 0,
        variable = variableParts.get(entry.property.id) || 0,
        amount = fixed + variable;
      if (amount <= 0) {
        omitted.push({
          propertyId: entry.property.id,
          plot: entry.property.plot,
          reason: "Sin importe asignado",
        });
        continue;
      }
      allocations[entry.property.id] = amount;
      if (!readings[entry.property.id].consumption)
        warnings.push(`${entry.property.plot}: sin consumo; solo paga la parte fija del servicio.`);
    }
  }

  if (method !== "coefficient" && !legalBasis)
    warnings.push(
      "Este reparto no es por coeficiente. Registrá la base legal o el acuerdo de Junta que lo autoriza.",
    );
  if (method === "mixed" && centralHeating && (variableShare < 60 || variableShare > 75))
    warnings.push(
      `La parte variable es el ${variableShare} %. Para calefacción o refrigeración centralizada, el RD 736/2020 recomienda entre el 60 % y el 75 %.`,
    );

  const breakdown = entries
    .filter((entry) => allocations[entry.property.id] > 0)
    .map((entry) => {
      const reading = readings[entry.property.id];
      const amount = allocations[entry.property.id];
      const fixed =
        method === "mixed"
          ? fixedParts.get(entry.property.id) || 0
          : method === "reading"
            ? 0
            : amount;
      const variable =
        method === "reading" || method === "mixed" ? variableParts.get(entry.property.id) || 0 : 0;
      return {
        propertyId: entry.property.id,
        plot: entry.property.plot || entry.property.address,
        coefficient: effectiveCoefficients[entry.property.id] ?? entry.property.participationCoef,
        effectiveCoefficient: effectiveCoefficients[entry.property.id] ?? null,
        previous: reading?.previous ?? null,
        current: reading?.current ?? null,
        consumption: reading?.consumption ?? null,
        fixed,
        variable,
        amount,
      };
    });

  const data = {
    method,
    billing,
    variableShare,
    centralHeating,
    legalBasis,
    notes,
    propertyIds: selected.map((property) => property.id),
    coefficients,
    effectiveCoefficients,
    readings,
    allocations,
    fixedAmount:
      method === "mixed" ? [...fixedParts.values()].reduce((sum, value) => sum + value, 0) : null,
    variableAmount:
      method === "mixed"
        ? [...variableParts.values()].reduce((sum, value) => sum + value, 0)
        : null,
    breakdown,
    omitted,
    warnings,
    subset: selected.length < all.length,
    // Sin pestaña propia de avisos: si el cliente no envía recordatorios, los
    // servicios nuevos usan los valores generales de Notificaciones y los
    // existentes conservan los que ya tenían guardados.
    reminders: input.reminders === undefined ? null : serviceReminders(input),
  };

  return transaction(() => {
    if (id) {
      const row = serviceBillById(id);
      if (row.communityId !== communityId)
        throw problem("El servicio pertenece a otra comunidad.", 403);
      if (row.cancelledAt) throw problem("El servicio está anulado.", 409);
      if (
        row.issuedAt ||
        db.prepare("SELECT 1 FROM fee_receipts WHERE serviceBillId=? LIMIT 1").get(id)
      )
        throw problem(
          "El servicio ya fue emitido o repartido. Para cambiarlo, anulalo y creá uno nuevo.",
          409,
        );
      if (data.reminders === null) data.reminders = JSON.parse(row.data).reminders || {};
      db.prepare(
        `UPDATE service_bills SET service=?,supplier=?,invoiceNumber=?,period=?,issueDate=?,dueDate=?,totalAmount=?,data=? WHERE id=?`,
      ).run(
        service,
        supplier,
        invoiceNumber,
        period,
        input.issueDate,
        input.dueDate,
        totalAmount,
        JSON.stringify(data),
        id,
      );
      audit(actor, "update", id, {
        communityId,
        totalAmount,
        method,
        billing,
      });
      return serviceView(serviceBillById(id));
    }
    const serviceId = crypto.randomUUID();
    if (data.reminders === null) data.reminders = {};
    db.prepare(
      `INSERT INTO service_bills(id,communityId,service,supplier,invoiceNumber,period,issueDate,dueDate,totalAmount,data,createdAt,actorId) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      serviceId,
      communityId,
      service,
      supplier,
      invoiceNumber,
      period,
      input.issueDate,
      input.dueDate,
      totalAmount,
      JSON.stringify(data),
      now(),
      actor.id,
    );
    audit(actor, "create", serviceId, {
      communityId,
      totalAmount,
      method,
      billing,
    });
    return serviceView(serviceBillById(serviceId));
  });
}

export function services(communityId) {
  return db
    .prepare(
      "SELECT * FROM service_bills WHERE communityId=? ORDER BY issueDate DESC,createdAt DESC",
    )
    .all(communityId)
    .map((row) => serviceView(row));
}

export function serviceConcept(row) {
  return `Servicio de ${serviceLabels[row.service] || row.service} · ${row.period}`;
}

export function serviceAttachments(serviceBillId) {
  return db
    .prepare(
      "SELECT id,serviceBillId,fileName,mime,kind,propertyId,createdAt,actorId FROM service_attachments WHERE serviceBillId=? ORDER BY createdAt DESC",
    )
    .all(serviceBillId);
}

/**
 * Repartos informativos visibles para los perfiles de propietario indicados.
 * Devuelve una entrada por factura con las propiedades del usuario y sus
 * importes, sin crear recibos ni deuda.
 */
export function informativeServicesFor(ownerIds, communityId = "") {
  if (!Array.isArray(ownerIds) || !ownerIds.length) return [];
  const properties = listProperties();
  const rows = db
    .prepare(
      `SELECT * FROM service_bills WHERE cancelledAt='' AND issuedAt<>''${
        communityId ? " AND communityId=?" : ""
      } ORDER BY issueDate DESC,createdAt DESC`,
    )
    .all(...(communityId ? [communityId] : []));
  const result = [];
  for (const row of rows) {
    const data = payload(row);
    if (data.billing !== "informative") continue;
    const included = new Set(data.propertyIds || []),
      breakdown = new Map((data.breakdown || []).map((item) => [item.propertyId, item])),
      mine = properties.filter(
        (property) =>
          property.communityId === row.communityId &&
          included.has(property.id) &&
          property.ownerIds.some((ownerId) => ownerIds.includes(ownerId)),
      );
    if (!mine.length) continue;
    result.push({
      id: row.id,
      communityId: row.communityId,
      service: row.service,
      serviceLabel: serviceLabels[row.service] || row.service,
      supplier: row.supplier,
      invoiceNumber: row.invoiceNumber,
      period: row.period,
      issueDate: row.issueDate,
      dueDate: row.dueDate,
      totalAmount: row.totalAmount,
      issuedAt: row.issuedAt,
      concept: serviceConcept(row),
      method: data.method,
      legalBasis: data.legalBasis,
      notes: data.notes,
      warnings: data.warnings || [],
      attachments: serviceAttachments(row.id)
        .filter((attachment) => attachment.kind !== "reading")
        .map((attachment) => ({
          id: attachment.id,
          fileName: attachment.fileName,
          mime: attachment.mime,
          createdAt: attachment.createdAt,
        })),
      properties: mine.map((property) => {
        const item = breakdown.get(property.id) || {};
        return {
          propertyId: property.id,
          plot: property.plot,
          coefficient:
            data.effectiveCoefficients?.[property.id] ??
            data.coefficients?.[property.id] ??
            property.participationCoef,
          previous: item.previous ?? null,
          current: item.current ?? null,
          consumption: item.consumption ?? null,
          fixed: item.fixed ?? 0,
          variable: item.variable ?? 0,
          amount: data.allocations?.[property.id] ?? 0,
        };
      }),
    });
  }
  return result;
}

export function serviceView(row, date = today()) {
  const data = payload(row),
    receipts = db
      .prepare("SELECT * FROM fee_receipts WHERE serviceBillId=? ORDER BY propertyId")
      .all(row.id),
    active = receipts
      .filter((receipt) => !receipt.cancelledAt)
      .map((receipt) => receiptView(receipt, date)),
    paid = active.reduce((sum, view) => sum + view.paid, 0),
    outstanding = active.reduce((sum, view) => sum + view.outstanding, 0),
    issuedAmount = active.reduce((sum, view) => sum + view.amount, 0),
    issued = !!row.issuedAt || receipts.length > 0;
  const needsRectification = !row.cancelledAt && receipts.some(canRectifyReceipt);
  let status = "draft";
  if (row.cancelledAt) status = "cancelled";
  else if (!issued) status = "draft";
  else if (data.billing === "informative") status = "informative";
  else if (needsRectification) status = "rectification";
  else if (outstanding === 0 && issuedAmount > 0) status = "paid";
  else if (paid > 0) status = "partial";
  else if (active.some((receipt) => receipt.outstanding > 0 && receipt.dueDate < date))
    status = "overdue";
  else status = "issued";
  return {
    id: row.id,
    communityId: row.communityId,
    service: row.service,
    serviceLabel: serviceLabels[row.service] || row.service,
    supplier: row.supplier,
    invoiceNumber: row.invoiceNumber,
    period: row.period,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    totalAmount: row.totalAmount,
    createdAt: row.createdAt,
    actorId: row.actorId,
    issuedAt: row.issuedAt,
    cancelledAt: row.cancelledAt,
    cancellationReason: row.cancellationReason,
    concept: serviceConcept(row),
    canEdit: !row.cancelledAt && !row.issuedAt && receipts.length === 0,
    needsRectification,
    method: data.method,
    billing: data.billing,
    variableShare: data.variableShare,
    centralHeating: data.centralHeating,
    legalBasis: data.legalBasis,
    notes: data.notes,
    propertyIds: data.propertyIds,
    allocations: data.allocations,
    coefficients: data.coefficients,
    effectiveCoefficients: data.effectiveCoefficients,
    readings: data.readings,
    breakdown: data.breakdown,
    // Lectura de contador por inmueble para mostrarla en el listado de Servicios
    // (anterior → actual y consumo), sin abrir el detalle del servicio.
    readingSummary: (data.breakdown || [])
      .filter((item) =>
        [item?.previous, item?.current, item?.consumption].some(
          (value) => value !== null && value !== undefined,
        ),
      )
      .map((item) => ({
        propertyId: item.propertyId,
        plot: item.plot || "Inmueble",
        previous: item.previous ?? null,
        current: item.current ?? null,
        consumption: item.consumption ?? null,
      })),
    omitted: data.omitted,
    warnings: data.warnings,
    subset: !!data.subset,
    reminders: data.reminders,
    receiptCount: receipts.length,
    attachmentCount: serviceAttachments(row.id).filter(
      (attachment) => attachment.kind !== "reading",
    ).length,
    totals: {
      total: row.totalAmount,
      issued: issuedAmount,
      paid,
      outstanding,
      rectification: receipts
        .filter(canRectifyReceipt)
        .reduce((sum, receipt) => sum + receipt.amount, 0),
      cancelled: receipts
        .filter((receipt) => receipt.cancelledAt)
        .reduce((sum, receipt) => sum + receipt.amount, 0),
    },
    status,
  };
}

export function serviceDetail(row, date = today()) {
  return {
    ...serviceView(row, date),
    receipts: db
      .prepare("SELECT * FROM fee_receipts WHERE serviceBillId=? ORDER BY propertyId")
      .all(row.id)
      .map((receipt) => receiptView(receipt, date)),
    attachments: serviceAttachments(row.id),
  };
}

export function previewService(id) {
  const row = serviceBillById(id);
  feeCommunity(row.communityId);
  if (row.cancelledAt) throw problem("El servicio está anulado.", 409);
  if (row.issuedAt) throw problem("El servicio ya fue emitido o repartido.", 409);
  const data = payload(row);
  const { entries } = selectedChargeProperties(row.communityId, {
    propertyIds: data.propertyIds,
  });
  const community = db.prepare("SELECT name,iban FROM communities WHERE id=?").get(row.communityId);
  const omitted = new Set((data.omitted || []).map((item) => item.propertyId));
  const breakdown = new Map((data.breakdown || []).map((item) => [item.propertyId, item]));
  const warnings = [...(data.warnings || [])];
  if (row.dueDate < today())
    warnings.push(`El vencimiento ${row.dueDate} ya pasó; los recibos se emitirán vencidos.`);
  if (data.method !== "coefficient" && !data.legalBasis)
    warnings.push(
      "Este reparto no es por coeficiente. Registrá la base legal o el acuerdo de Junta que lo autoriza.",
    );
  const rows = [];
  for (const entry of entries) {
    const amount = data.allocations?.[entry.property.id];
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      if (omitted.has(entry.property.id)) continue;
      throw problem(`${entry.property.plot}: falta su importe en el reparto del servicio.`);
    }
    const item = breakdown.get(entry.property.id) || {},
      reading = data.readings?.[entry.property.id] || null;
    rows.push({
      propertyId: entry.property.id,
      amount,
      fixed: item.fixed ?? amount,
      variable: item.variable ?? 0,
      reading,
      snapshot: {
        currency: "EUR",
        property: entry.property.plot || entry.property.address,
        community: community.name,
        communityIban: community.iban || "",
        owners: entry.owners,
        coefficient:
          data.effectiveCoefficients?.[entry.property.id] ??
          data.coefficients?.[entry.property.id] ??
          entry.property.participationCoef,
        service: row.service,
        serviceLabel: serviceLabels[row.service] || row.service,
        servicePeriod: row.period,
        serviceSupplier: row.supplier,
        serviceInvoice: row.invoiceNumber,
        serviceBillId: row.id,
        serviceMethod: data.method,
        serviceBilling: data.billing,
        serviceReadingPrevious: reading?.previous ?? null,
        serviceReadingCurrent: reading?.current ?? null,
        serviceReadingConsumption: reading?.consumption ?? null,
        agreement: data.legalBasis || "Servicio de suministros",
      },
    });
  }
  if (!rows.length) throw problem("El reparto no incluye ningún inmueble con importe.");
  const total = rows.reduce((sum, item) => sum + item.amount, 0);
  if (total !== row.totalAmount)
    throw problem("No se pudo repartir el importe de la factura. Revisá los importes.");
  const result = {
    serviceId: row.id,
    serviceLabel: serviceLabels[row.service] || row.service,
    period: row.period,
    dueDate: row.dueDate,
    total,
    method: data.method,
    billing: data.billing,
    variableShare: data.variableShare,
    rows,
    warnings: [...new Set(warnings)],
  };
  return {
    ...result,
    token: crypto.createHash("sha256").update(JSON.stringify(result)).digest("hex"),
  };
}

export function issueService(id, input, actor) {
  return transaction(() => {
    const row = serviceBillById(id);
    if (!canManage(actor, row.communityId))
      throw problem("No tienes permiso para emitir servicios de esta comunidad.", 403);
    if (row.cancelledAt) throw problem("El servicio está anulado.", 409);
    if (row.issuedAt) throw problem("El servicio ya fue emitido o repartido.", 409);
    const batch = previewService(id);
    if (input.token !== batch.token)
      throw problem("Los datos cambiaron. Volvé a revisar la vista previa antes de emitir.", 409);
    const ids = [];
    if (batch.billing === "receipts")
      for (const item of batch.rows) {
        const receiptId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO fee_receipts(id,communityId,propertyId,planId,period,periodEnd,dueDate,amount,snapshot,createdAt,actorId,serviceBillId) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          receiptId,
          row.communityId,
          item.propertyId,
          "",
          row.period,
          row.dueDate,
          row.dueDate,
          item.amount,
          JSON.stringify(item.snapshot),
          now(),
          actor.id,
          row.id,
        );
        ids.push(receiptId);
        notify(
          receiptById(receiptId),
          "issued",
          row.id,
          `Nuevo recibo de servicio: ${batch.serviceLabel}`,
          `${receiptConcept(receiptById(receiptId))} de ${item.snapshot.property}: ${formatMoney(item.amount)}. Vencimiento: ${batch.dueDate}.${
            item.snapshot.communityIban
              ? ` IBAN para transferencia: ${item.snapshot.communityIban}.`
              : ""
          }`,
        );
      }
    db.prepare("UPDATE service_bills SET issuedAt=? WHERE id=?").run(now(), row.id);
    audit(actor, "issue", row.id, {
      communityId: row.communityId,
      billing: batch.billing,
      total: batch.total,
      count: ids.length,
    });
    return {
      ids,
      total: batch.total,
      billing: batch.billing,
      serviceId: row.id,
    };
  });
}

export function cancelService(id, input, actor) {
  const note = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!note || note.length > 500) throw problem("Indicá el motivo (máximo 500 caracteres).");
  return transaction(() => {
    const row = serviceBillById(id);
    if (!canManage(actor, row.communityId))
      throw problem("No tienes permiso para anular servicios de esta comunidad.", 403);
    if (row.cancelledAt) throw problem("El servicio ya está anulado.", 409);
    const receipts = db
      .prepare("SELECT * FROM fee_receipts WHERE serviceBillId=? AND cancelledAt=''")
      .all(id);
    for (const receipt of receipts)
      if (receiptView(receipt).paid > 0)
        throw problem(
          "Hay cobros aplicados a este servicio. Revierte primero los cobros y vuelve a intentarlo.",
          409,
        );
    const cancelledAt = now();
    for (const receipt of receipts) {
      db.prepare("UPDATE fee_receipts SET cancelledAt=?,cancellationReason=? WHERE id=?").run(
        cancelledAt,
        note,
        receipt.id,
      );
      notify(
        receiptById(receipt.id),
        "cancelled",
        `${row.id}:${receipt.propertyId}`,
        "Servicio anulado",
        `Se anuló el servicio de ${serviceLabels[row.service] || row.service} · ${row.period} de ${JSON.parse(receipt.snapshot).property}. Motivo: ${note}`,
      );
    }
    db.prepare("UPDATE service_bills SET cancelledAt=?,cancellationReason=? WHERE id=?").run(
      cancelledAt,
      note,
      row.id,
    );
    audit(actor, "cancel", row.id, {
      communityId: row.communityId,
      count: receipts.length,
      reason: note,
    });
    return serviceDetail(serviceBillById(row.id));
  });
}

/**
 * Última lectura conocida por servicio e inmueble. Se usa para proponer la
 * lectura anterior al cargar una nueva factura y evitar volver a escribirla.
 */
export function lastServiceReadings(communityId) {
  const result = Object.fromEntries(Object.keys(serviceLabels).map((service) => [service, {}]));
  const rows = db
    .prepare(
      "SELECT * FROM service_bills WHERE communityId=? AND cancelledAt='' AND issuedAt<>'' ORDER BY issueDate DESC,createdAt DESC",
    )
    .all(communityId);
  for (const row of rows) {
    const data = payload(row);
    if (!["reading", "mixed"].includes(data.method)) continue;
    for (const [propertyId, reading] of Object.entries(data.readings || {})) {
      if (result[row.service][propertyId]) continue;
      result[row.service][propertyId] = {
        reading: reading.current,
        previous: reading.previous,
        period: row.period,
        issueDate: row.issueDate,
        serviceBillId: row.id,
      };
    }
  }
  return result;
}

/**
 * Pantalla de contadores: última lectura de cada inmueble por suministro, con
 * la fecha, la incidencia anotada y las fotos de referencia asociadas.
 */
export function communityMeters(communityId) {
  const bills = db
    .prepare(
      "SELECT * FROM service_bills WHERE communityId=? AND cancelledAt='' ORDER BY issueDate DESC,createdAt DESC",
    )
    .all(communityId);
  const properties = new Map(
    listProperties()
      .filter((property) => property.communityId === communityId)
      .map((property) => [property.id, property]),
  );
  const seen = new Set();
  const meters = [];
  for (const bill of bills) {
    const data = payload(bill);
    if (!["reading", "mixed"].includes(data.method)) continue;
    for (const [propertyId, reading] of Object.entries(data.readings || {})) {
      const key = `${bill.service}:${propertyId}`;
      if (seen.has(key)) continue;
      const property = properties.get(propertyId);
      if (!property) continue;
      seen.add(key);
      meters.push({
        propertyId,
        plot: property.plot || property.address || propertyId,
        service: bill.service,
        serviceLabel: serviceLabels[bill.service] || bill.service,
        serviceBillId: bill.id,
        period: bill.period,
        issueDate: bill.issueDate,
        date: reading.date || bill.issueDate,
        previous: reading.previous ?? null,
        current: reading.current ?? null,
        consumption: reading.consumption ?? null,
        incident: reading.incident || "",
        photos: [],
      });
    }
  }
  const billIds = new Set(meters.map((meter) => meter.serviceBillId));
  const photos = db
    .prepare(
      "SELECT id,serviceBillId,propertyId,fileName,mime FROM service_attachments WHERE kind='reading' ORDER BY createdAt",
    )
    .all();
  const byReading = new Map(
    meters.map((meter) => [`${meter.serviceBillId}:${meter.propertyId}`, meter]),
  );
  for (const photo of photos) {
    if (!billIds.has(photo.serviceBillId)) continue;
    byReading
      .get(`${photo.serviceBillId}:${photo.propertyId}`)
      ?.photos.push({ id: photo.id, fileName: photo.fileName, mime: photo.mime });
  }
  return meters.sort(
    (left, right) =>
      left.plot.localeCompare(right.plot, "es") || left.service.localeCompare(right.service, "es"),
  );
}

/**
 * Anota la fecha y la incidencia de una lectura concreta. Los importes del
 * reparto no se recalculan: la anotación es informativa y queda auditada.
 */
export function updateServiceReading(id, propertyId, input, actor) {
  const row = serviceBillById(id);
  if (!canManage(actor, row.communityId))
    throw problem("No tienes permiso para gestionar cuotas de esta comunidad.", 403);
  if (row.cancelledAt) throw problem("El servicio está anulado.", 409);
  const property = listProperties().find(
    (item) => item.id === propertyId && item.communityId === row.communityId,
  );
  if (!property) throw problem("Inmueble no encontrado.", 404);
  const data = payload(row);
  const reading = data.readings?.[propertyId];
  if (!reading) throw problem("El inmueble no tiene lectura en este servicio.", 404);
  const rawDate = typeof input.date === "string" ? input.date.trim() : "";
  if (rawDate && !validDate(rawDate)) throw problem("La fecha de lectura no es válida.");
  const date = rawDate || reading.date || row.issueDate;
  const incident =
    input.incident === undefined
      ? reading.incident || ""
      : text(input.incident, "la incidencia", 500);
  return transaction(() => {
    data.readings[propertyId] = { ...reading, date, incident };
    db.prepare("UPDATE service_bills SET data=? WHERE id=?").run(JSON.stringify(data), row.id);
    audit(actor, "reading", row.id, { propertyId, date, incident });
    return { propertyId, date, incident };
  });
}

export function serviceAttachmentById(id) {
  const row = db.prepare("SELECT * FROM service_attachments WHERE id=?").get(id);
  if (!row) throw problem("Adjunto no encontrado.", 404);
  return row;
}
