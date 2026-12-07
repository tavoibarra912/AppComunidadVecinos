import { db } from "./db.js";
import { allowed, policyData, visibleData } from "./security.js";
import { canReadReceipt, receiptView, canManage, paymentView } from "./fees.js";
import { serviceView } from "./services.js";
import { TABLE_VIEWS } from "./export-views.js";
import { allPosts, canModerate, phase } from "./communication-store.js";
import { calculateIncidentMetrics } from "./incident-metrics.js";

function context(user) {
  const policy = policyData();
  return {
    policy,
    visible: visibleData(user, policy),
    permits: (permission, resourceId) => allowed(user, permission, resourceId, policy),
  };
}

function reportPeriod(period = "") {
  if (!period) return { from: "", to: "" };
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    const error = new Error("El periodo del informe debe tener formato AAAA-MM.");
    error.status = 400;
    throw error;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const from = `${period}-01`;
  const to = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { from, to };
}

export const EXPORT_INVENTORY = {
  ...TABLE_VIEWS,
  report_financial: {
    id: "report_financial",
    title: "Informe Financiero y Liquidación por Comunidad",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas: "Total Emitido - Total Cobrado = Pendiente; Tasa Cobro = (Cobrado / Emitido) * 100",
    units: "Euros (€), Porcentaje (%)",
    source: "fee_receipts, fee_payments",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "period", label: "Periodo", type: "string" },
      { key: "issuedTotal", label: "Total emitido (€)", type: "currency" },
      { key: "paidTotal", label: "Total cobrado (€)", type: "currency" },
      { key: "pendingTotal", label: "Pendiente (€)", type: "currency" },
      { key: "collectionRate", label: "Tasa de cobro (%)", type: "number" },
      { key: "receiptsCount", label: "Nº Recibos", type: "number" },
      { key: "arrearsCount", label: "Impagados", type: "number" },
    ],
    fetchData: (user, filters = {}, sort = null) => {
      const policy = policyData();
      const visible = visibleData(user, policy);
      const allowedCommIds = new Set(visible.communities.map((c) => c.id));
      const rawRows = db.prepare("SELECT * FROM fee_receipts").all();
      const receipts = rawRows
        .filter((r) => allowedCommIds.has(r.communityId) && canReadReceipt(user, r, policy))
        .map((row) => receiptView(row));

      const commMap = new Map(visible.communities.map((c) => [c.id, c.name]));

      // Agrupación por comunidad y periodo
      const grouped = new Map();
      for (const r of receipts) {
        if (r.cancelledAt) continue;
        const key = `${r.communityId}_${r.period || "General"}`;
        if (!grouped.has(key)) {
          grouped.set(key, {
            communityId: r.communityId,
            period: r.period || "General",
            issuedTotal: 0,
            paidTotal: 0,
            pendingTotal: 0,
            receiptsCount: 0,
            arrearsCount: 0,
          });
        }
        const item = grouped.get(key);
        item.issuedTotal += r.amount || 0;
        item.paidTotal += r.paid || 0;
        item.pendingTotal += r.outstanding || 0;
        item.receiptsCount += 1;
        if (r.outstanding > 0) item.arrearsCount += 1;
      }

      let rows = [...grouped.values()].map((g, idx) => {
        const rate = g.issuedTotal > 0 ? (g.paidTotal / g.issuedTotal) * 100 : 100;
        return {
          id: JSON.stringify([g.communityId, g.period]),
          communityId: g.communityId,
          communityName: commMap.get(g.communityId) || g.communityId,
          period: g.period,
          issuedTotal: Number((g.issuedTotal / 100).toFixed(2)),
          paidTotal: Number((g.paidTotal / 100).toFixed(2)),
          pendingTotal: Number((g.pendingTotal / 100).toFixed(2)),
          collectionRate: Number(rate.toFixed(1)),
          receiptsCount: g.receiptsCount,
          arrearsCount: g.arrearsCount,
        };
      });

      if (filters.communityId) {
        rows = rows.filter((r) => r.communityId === filters.communityId);
      }
      if (filters.period) {
        rows = rows.filter((r) => r.period === filters.period);
      }
      return rows;
    },
  },

  report_arrears: {
    id: "report_arrears",
    title: "Informe de Morosidad y Deuda Acumulada",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas: "Deuda acumulada = Suma de importes pendientes en recibos vencidos no cancelados",
    units: "Euros (€), Días",
    source: "fee_receipts",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "propertyRef", label: "Inmueble", type: "string" },
      { key: "ownerName", label: "Titular", type: "string" },
      { key: "debtTotal", label: "Deuda total (€)", type: "currency" },
      { key: "pendingReceiptsCount", label: "Recibos impagados", type: "number" },
      { key: "oldestPeriod", label: "Periodo más antiguo", type: "string" },
      { key: "oldestDueDate", label: "Vencimiento más antiguo", type: "date" },
      { key: "status", label: "Estado reclamación", type: "string" },
    ],
    fetchData: (user, filters = {}, sort = null) => {
      const policy = policyData();
      const visible = visibleData(user, policy);
      const allowedCommIds = new Set(visible.communities.map((c) => c.id));
      const rawRows = db.prepare("SELECT * FROM fee_receipts").all();
      const receipts = rawRows
        .filter(
          (r) =>
            allowedCommIds.has(r.communityId) && !r.cancelledAt && canReadReceipt(user, r, policy),
        )
        .map((row) => receiptView(row))
        .filter(
          (row) => row.outstanding > 0 && row.dueDate < new Date().toISOString().slice(0, 10),
        );

      const commMap = new Map(visible.communities.map((c) => [c.id, c.name]));
      const propMap = new Map(visible.properties.map((p) => [p.id, p]));

      // Agrupación por inmueble
      const byProp = new Map();
      for (const r of receipts) {
        if (!byProp.has(r.propertyId)) {
          byProp.set(r.propertyId, {
            communityId: r.communityId,
            propertyId: r.propertyId,
            debtTotal: 0,
            pendingCount: 0,
            ownerName: (r.snapshot?.owners || []).map((o) => o.name).join(", ") || "—",
            periods: [],
            dueDates: [],
          });
        }
        const item = byProp.get(r.propertyId);
        item.debtTotal += r.outstanding || 0;
        item.pendingCount += 1;
        if (r.period) item.periods.push(r.period);
        if (r.dueDate) item.dueDates.push(r.dueDate);
      }

      let rows = [...byProp.values()].map((item, idx) => {
        const prop = propMap.get(item.propertyId);
        item.periods.sort();
        item.dueDates.sort();

        return {
          id: JSON.stringify([item.communityId, item.propertyId]),
          communityId: item.communityId,
          communityName: commMap.get(item.communityId) || item.communityId,
          propertyRef: prop ? prop.plot || prop.id : item.propertyId,
          ownerName: item.ownerName,
          debtTotal: Number((item.debtTotal / 100).toFixed(2)),
          pendingReceiptsCount: item.pendingCount,
          oldestPeriod: item.periods[0] || "—",
          oldestDueDate: item.dueDates[0] || "—",
          status: "Vencido",
        };
      });

      if (filters.communityId) {
        rows = rows.filter((r) => r.communityId === filters.communityId);
      }
      return rows;
    },
  },

  report_services: {
    id: "report_services",
    title: "Informe de Suministros y Consumos Repercutidos",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas:
      "Consumo total = Suma de consumos registrados; Coste unitario = Importe total / Consumo",
    units: "kWh, m³, Euros (€)",
    source: "service_bills",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "serviceConcept", label: "Suministro", type: "string" },
      { key: "period", label: "Periodo", type: "string" },
      { key: "provider", label: "Proveedor", type: "string" },
      { key: "billAmount", label: "Importe factura (€)", type: "currency" },
      { key: "totalConsumption", label: "Consumo total", type: "number" },
      { key: "unit", label: "Unidad", type: "string" },
      { key: "unitCost", label: "Coste medio / unidad (€)", type: "currency" },
      { key: "propertiesAffected", label: "Inmuebles", type: "number" },
    ],
    fetchData: (user, filters = {}, sort = null) => {
      const policy = policyData();
      const visible = visibleData(user, policy);
      const allowedCommIds = new Set(visible.communities.map((c) => c.id));
      const rawRows = db.prepare("SELECT * FROM service_bills ORDER BY createdAt DESC").all();
      const commMap = new Map(visible.communities.map((c) => [c.id, c.name]));

      let rows = rawRows
        .filter((s) => allowedCommIds.has(s.communityId) && canManage(user, s.communityId, policy))
        .map((s) => ({ ...s, view: serviceView(s) }))
        .map((s) => {
          let data = {};
          try {
            data = JSON.parse(s.data || "{}");
          } catch {}
          const consumption =
            (s.view.breakdown || []).reduce(
              (sum, item) => sum + Number(item.consumption ?? item.reading?.consumption ?? 0),
              0,
            ) / 1000;
          const amount = Number(s.totalAmount || 0);
          const unitCost = consumption > 0 ? amount / consumption : 0;
          const propCount = s.view.propertyIds.length;

          return {
            id: s.id,
            communityId: s.communityId,
            communityName: commMap.get(s.communityId) || s.communityId,
            serviceConcept: s.view.concept,
            period: s.period || "",
            provider: s.supplier || "—",
            billAmount: Number((amount / 100).toFixed(2)),
            totalConsumption: consumption,
            unit: s.view.service === "agua" ? "m³" : "Unidad del contador",
            unitCost: Number((unitCost / 100).toFixed(4)),
            propertiesAffected: propCount,
          };
        });

      if (filters.communityId) {
        rows = rows.filter((r) => r.communityId === filters.communityId);
      }
      return rows;
    },
  },

  report_comparison: {
    id: "report_comparison",
    title: "Comparativa y Benchmarking entre Comunidades",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas:
      "Cuota media por unidad = Total emitido / Total inmuebles; Tasa de cobro = (Cobrado / Emitido) * 100",
    units: "Euros (€), Porcentaje (%)",
    source:
      "communities, properties, fee_receipts, service_bills, owners, tenants y community_incidents",
    scope:
      "Comunidades visibles para el usuario; métricas de incidencias solo donde puede gestionarlas",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "propertiesCount", label: "Nº Inmuebles", type: "number" },
      { key: "totalIssued", label: "Total emitido (€)", type: "currency" },
      { key: "averagePerProperty", label: "Media por inmueble (€)", type: "currency" },
      { key: "collectionRate", label: "Tasa de cobro (%)", type: "number" },
      { key: "activeServicesCount", label: "Servicios activos", type: "number" },
      { key: "occupiedProperties", label: "Inmuebles ocupados", type: "number" },
      { key: "occupancyRate", label: "Ocupación (%)", type: "number" },
      { key: "ownersCount", label: "Propietarios", type: "number" },
      { key: "activeTenantsCount", label: "Contratos activos", type: "number" },
      { key: "openIncidents", label: "Incidencias abiertas", type: "number" },
      { key: "overdueIncidents", label: "Incidencias vencidas", type: "number" },
      { key: "averageResolutionHours", label: "Resolución media (h)", type: "number" },
    ],
    fetchData: (user, filters = {}, sort = null) => {
      const policy = policyData();
      const visible = visibleData(user, policy);
      const receipts = db
        .prepare("SELECT * FROM fee_receipts WHERE cancelledAt=''")
        .all()
        .filter((row) => canReadReceipt(user, row, policy))
        .map((row) => receiptView(row));
      const services = db
        .prepare("SELECT * FROM service_bills WHERE cancelledAt=''")
        .all()
        .filter((row) => canManage(user, row.communityId, policy));

      const propsByComm = new Map();
      for (const p of visible.properties) {
        propsByComm.set(p.communityId, (propsByComm.get(p.communityId) || 0) + 1);
      }

      const receiptsByComm = new Map();
      for (const r of receipts) {
        if (!receiptsByComm.has(r.communityId)) {
          receiptsByComm.set(r.communityId, { issued: 0, paid: 0 });
        }
        const item = receiptsByComm.get(r.communityId);
        item.issued += r.amount || 0;
        item.paid += r.paid || 0;
      }

      const servicesByComm = new Map();
      for (const s of services) {
        servicesByComm.set(s.communityId, (servicesByComm.get(s.communityId) || 0) + 1);
      }

      const propertyGroups = new Map();
      for (const property of visible.properties) {
        const group = propertyGroups.get(property.communityId) || {
          total: 0,
          occupied: 0,
        };
        group.total += 1;
        if (property.occupancy === "owner" || property.occupancy === "tenant") group.occupied += 1;
        propertyGroups.set(property.communityId, group);
      }
      const ownersByComm = new Map();
      for (const owner of visible.owners) {
        const communityIds = new Set(
          visible.properties
            .filter(
              (property) =>
                (owner.propertyIds || []).includes(property.id) ||
                property.id === owner.propertyId ||
                (property.ownerIds || []).includes(owner.id),
            )
            .map((property) => property.communityId),
        );
        if (owner.communityId) communityIds.add(owner.communityId);
        for (const communityId of communityIds)
          ownersByComm.set(communityId, (ownersByComm.get(communityId) || 0) + 1);
      }
      const tenantsByComm = new Map();
      const propertyCommunity = new Map(
        visible.properties.map((property) => [property.id, property.communityId]),
      );
      for (const tenant of visible.tenants) {
        const communityId = propertyCommunity.get(tenant.propertyId);
        if (!communityId) continue;
        const today = new Date().toISOString().slice(0, 10);
        if (
          (!tenant.contractStart || tenant.contractStart <= today) &&
          (!tenant.contractEnd || tenant.contractEnd >= today)
        )
          tenantsByComm.set(communityId, (tenantsByComm.get(communityId) || 0) + 1);
      }
      const incidentMetrics = new Map(
        visible.communities.map((community) => {
          if (!canManage(user, community.id, policy))
            return [community.id, { open: 0, overdue: 0, resolutionHours: null }];
          const metrics = calculateIncidentMetrics({ communityId: community.id });
          return [
            community.id,
            {
              open: metrics.totals.open,
              overdue: metrics.totals.overdue,
              resolutionHours: metrics.timingsHours.resolution.average,
            },
          ];
        }),
      );

      let rows = visible.communities.map((c) => {
        const propCount = propsByComm.get(c.id) || 0;
        const residency = propertyGroups.get(c.id) || { total: propCount, occupied: 0 };
        const rec = receiptsByComm.get(c.id) || { issued: 0, paid: 0 };
        const avg = propCount > 0 ? rec.issued / propCount : 0;
        const rate = rec.issued > 0 ? (rec.paid / rec.issued) * 100 : 100;
        const incidents = incidentMetrics.get(c.id) || {
          open: 0,
          overdue: 0,
          resolutionHours: null,
        };

        return {
          id: c.id,
          communityId: c.id,
          communityName: c.name || c.id,
          propertiesCount: propCount,
          totalIssued: Number((rec.issued / 100).toFixed(2)),
          averagePerProperty: Number((avg / 100).toFixed(2)),
          collectionRate: Number(rate.toFixed(1)),
          activeServicesCount: servicesByComm.get(c.id) || 0,
          occupiedProperties: residency.occupied,
          occupancyRate: residency.total
            ? Number(((residency.occupied / residency.total) * 100).toFixed(1))
            : 0,
          ownersCount: ownersByComm.get(c.id) || 0,
          activeTenantsCount: tenantsByComm.get(c.id) || 0,
          openIncidents: incidents.open,
          overdueIncidents: incidents.overdue,
          averageResolutionHours: incidents.resolutionHours,
        };
      });

      return rows;
    },
  },
  report_aging: {
    id: "report_aging",
    title: "Antigüedad de deuda por titular e inmueble",
    pantalla: "Informes",
    readPermission: "fee:read",
    exportPermission: "reports:export",
    readAnyPermissions: ["fee:read", "fee:manage"],
    formulas:
      "Deuda por titular = saldo vencido del recibo × porcentaje de titularidad guardado al emitir; antigüedad = días desde vencimiento.",
    units: "Euros (€), días, recibos",
    source: "fee_receipts y fee_allocations; porcentajes del snapshot del recibo",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "propertyRef", label: "Inmueble", type: "string" },
      { key: "ownerName", label: "Titular", type: "string" },
      { key: "aging0To30", label: "0–30 días (€)", type: "currency" },
      { key: "aging31To60", label: "31–60 días (€)", type: "currency" },
      { key: "aging61To90", label: "61–90 días (€)", type: "currency" },
      { key: "agingOver90", label: "Más de 90 días (€)", type: "currency" },
      { key: "debtTotal", label: "Deuda vencida (€)", type: "currency" },
      { key: "partialReceipts", label: "Recibos con pago parcial", type: "number" },
      { key: "oldestDueDate", label: "Vencimiento más antiguo", type: "date" },
    ],
    fetchData: (user, filters = {}) => {
      const { policy, visible } = context(user);
      const ownerMap = new Map(visible.owners.map((owner) => [owner.id, owner]));
      const propertyMap = new Map(visible.properties.map((property) => [property.id, property]));
      const communityMap = new Map(
        visible.communities.map((community) => [community.id, community.name]),
      );
      const today = new Date().toISOString().slice(0, 10);
      const grouped = new Map();
      const receipts = db
        .prepare("SELECT * FROM fee_receipts WHERE cancelledAt='' ORDER BY dueDate")
        .all()
        .filter(
          (receipt) =>
            (!filters.communityId || receipt.communityId === filters.communityId) &&
            (!filters.period || receipt.period === filters.period) &&
            canReadReceipt(user, receipt, policy),
        );
      for (const receipt of receipts) {
        const view = receiptView(receipt, today);
        if (view.outstanding <= 0 || receipt.dueDate >= today) continue;
        const daysLate = Math.floor(
          (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${receipt.dueDate}T00:00:00Z`)) /
            86400000,
        );
        const bucket =
          daysLate <= 30
            ? "aging0To30"
            : daysLate <= 60
              ? "aging31To60"
              : daysLate <= 90
                ? "aging61To90"
                : "agingOver90";
        const allSnapshotOwners = view.snapshot.owners || [];
        const visibleSnapshotOwners = allSnapshotOwners.filter((owner) => ownerMap.has(owner.id));
        const weightedOwners = allSnapshotOwners
          .map((owner) => ({ ...owner, percentage: Number(owner.percentage) }))
          .filter((owner) => Number.isFinite(owner.percentage) && owner.percentage > 0);
        const percentageTotal = weightedOwners.reduce((sum, owner) => sum + owner.percentage, 0);
        const owners =
          percentageTotal > 0
            ? weightedOwners
                .filter((owner) => ownerMap.has(owner.id))
                .map((owner) => ({
                  id: owner.id,
                  name: `${ownerMap.get(owner.id)?.name || owner.name || ""} ${ownerMap.get(owner.id)?.surname || ""}`.trim(),
                  share: owner.percentage / percentageTotal,
                }))
            : visibleSnapshotOwners.length
              ? [
                  {
                    id: "",
                    name:
                      visibleSnapshotOwners
                        .map((owner) => {
                          const visibleOwner = ownerMap.get(owner.id);
                          return visibleOwner
                            ? `${visibleOwner.name || ""} ${visibleOwner.surname || ""}`.trim()
                            : "";
                        })
                        .filter(Boolean)
                        .join(", ") || "Titular sin reparto acreditado",
                    share: 1,
                  },
                ]
              : [];
        for (const owner of owners) {
          const key = JSON.stringify([receipt.communityId, receipt.propertyId, owner.id]);
          const group = grouped.get(key) || {
            id: key,
            communityId: receipt.communityId,
            propertyId: receipt.propertyId,
            ownerId: owner.id,
            communityName: communityMap.get(receipt.communityId) || receipt.communityId,
            propertyRef:
              propertyMap.get(receipt.propertyId)?.plot ||
              view.snapshot.property ||
              receipt.propertyId,
            ownerName: owner.name,
            aging0To30: 0,
            aging31To60: 0,
            aging61To90: 0,
            agingOver90: 0,
            debtTotal: 0,
            partialReceipts: 0,
            oldestDueDate: receipt.dueDate,
          };
          const ownerDebt = Math.round(view.outstanding * owner.share);
          group[bucket] += ownerDebt;
          group.debtTotal += ownerDebt;
          if (view.paid > 0) group.partialReceipts += 1;
          if (!group.oldestDueDate || receipt.dueDate < group.oldestDueDate)
            group.oldestDueDate = receipt.dueDate;
          grouped.set(key, group);
        }
      }
      return [...grouped.values()]
        .map((row) => ({
          ...row,
          aging0To30: Number((row.aging0To30 / 100).toFixed(2)),
          aging31To60: Number((row.aging31To60 / 100).toFixed(2)),
          aging61To90: Number((row.aging61To90 / 100).toFixed(2)),
          agingOver90: Number((row.agingOver90 / 100).toFixed(2)),
          debtTotal: Number((row.debtTotal / 100).toFixed(2)),
        }))
        .sort((a, b) => b.debtTotal - a.debtTotal);
    },
  },
  report_monthly_collections: {
    id: "report_monthly_collections",
    title: "Evolución mensual de cuotas emitidas y cobradas",
    pantalla: "Informes",
    readPermission: "fee:read",
    exportPermission: "reports:export",
    readAnyPermissions: ["fee:read", "fee:manage"],
    formulas:
      "Emitido = importe de recibos no anulados por periodo; cobrado = asignaciones efectivas agrupadas por fecha real de pago.",
    units: "Euros (€), recibos, porcentaje",
    source: "fee_receipts, fee_payments y fee_allocations",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "period", label: "Mes", type: "string" },
      { key: "issuedTotal", label: "Emitido (€)", type: "currency" },
      { key: "paidTotal", label: "Cobrado (€)", type: "currency" },
      { key: "collectionRate", label: "Cobrado / emitido (%)", type: "number" },
      { key: "receiptsCount", label: "Recibos emitidos", type: "number" },
    ],
    fetchData: (user, filters = {}) => {
      const { policy, visible } = context(user);
      const communityMap = new Map(
        visible.communities.map((community) => [community.id, community.name]),
      );
      const groups = new Map();
      const ensure = (communityId, period) => {
        const key = JSON.stringify([communityId, period]);
        if (!groups.has(key))
          groups.set(key, {
            id: key,
            communityId,
            communityName: communityMap.get(communityId) || communityId,
            period,
            issuedCents: 0,
            paidCents: 0,
            receiptsCount: 0,
          });
        return groups.get(key);
      };
      const receipts = db
        .prepare("SELECT * FROM fee_receipts WHERE cancelledAt='' ORDER BY period")
        .all()
        .filter(
          (receipt) =>
            (!filters.communityId || receipt.communityId === filters.communityId) &&
            canReadReceipt(user, receipt, policy),
        );
      for (const receipt of receipts) {
        const issueMonth = /^\d{4}-\d{2}/.test(receipt.period)
          ? receipt.period.slice(0, 7)
          : receipt.createdAt.slice(0, 7);
        const issued = ensure(receipt.communityId, issueMonth);
        issued.issuedCents += receipt.amount;
        issued.receiptsCount += 1;
        const view = receiptView(receipt);
        for (const payment of view.payments) {
          if (payment.reversedAt) continue;
          const paymentMonth = /^\d{4}-\d{2}/.test(payment.paidOn)
            ? payment.paidOn.slice(0, 7)
            : payment.createdAt.slice(0, 7);
          ensure(receipt.communityId, paymentMonth).paidCents += payment.amount;
        }
      }
      const currentMonth = new Date();
      currentMonth.setUTCDate(1);
      currentMonth.setUTCHours(0, 0, 0, 0);
      currentMonth.setUTCMonth(currentMonth.getUTCMonth() - 11);
      const firstMonth = currentMonth.toISOString().slice(0, 7);
      return [...groups.values()]
        .filter(
          (row) => row.period >= firstMonth && (!filters.period || row.period === filters.period),
        )
        .map((row) => {
          const issuedTotal = row.issuedCents / 100;
          const paidTotal = row.paidCents / 100;
          return {
            id: row.id,
            communityId: row.communityId,
            communityName: row.communityName,
            period: row.period,
            issuedTotal: Number(issuedTotal.toFixed(2)),
            paidTotal: Number(paidTotal.toFixed(2)),
            collectionRate: issuedTotal ? Number(((paidTotal / issuedTotal) * 100).toFixed(1)) : 0,
            receiptsCount: row.receiptsCount,
          };
        })
        .sort((a, b) => b.period.localeCompare(a.period));
    },
  },
  report_credits: {
    id: "report_credits",
    title: "Saldos a favor por propietario",
    pantalla: "Informes",
    readPermission: "fee:read",
    exportPermission: "reports:export",
    readAnyPermissions: ["fee:read", "fee:manage"],
    formulas: "Saldo a favor = cobro no asignado a recibos; no se descuenta de la deuda.",
    units: "Euros (€)",
    source: "fee_payments y fee_allocations",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "ownerName", label: "Propietario", type: "string" },
      { key: "paidOn", label: "Fecha del cobro", type: "date" },
      { key: "amount", label: "Cobro (€)", type: "currency" },
      { key: "allocated", label: "Asignado a recibos (€)", type: "currency" },
      { key: "credit", label: "Saldo a favor (€)", type: "currency" },
      { key: "reference", label: "Referencia", type: "string" },
    ],
    fetchData: (user, filters = {}) => {
      const { policy, visible, permits } = context(user);
      const ownerIds = new Set(
        policy.owners.filter((owner) => owner.userId === user.id).map((owner) => owner.id),
      );
      const owners = new Map(visible.owners.map((owner) => [owner.id, owner]));
      const communities = new Map(
        visible.communities.map((community) => [community.id, community.name]),
      );
      return db
        .prepare("SELECT * FROM fee_payments ORDER BY paidOn DESC,createdAt DESC")
        .all()
        .filter(
          (payment) =>
            (!filters.communityId || payment.communityId === filters.communityId) &&
            (canManage(user, payment.communityId, policy) ||
              (permits("fee:read", payment.communityId) && ownerIds.has(payment.ownerId))),
        )
        .map((payment) => {
          const view = paymentView(payment);
          return {
            id: payment.id,
            communityId: payment.communityId,
            communityName: communities.get(payment.communityId) || payment.communityId,
            ownerId: payment.ownerId,
            ownerName: owners.has(payment.ownerId)
              ? `${owners.get(payment.ownerId).name || ""} ${owners.get(payment.ownerId).surname || ""}`.trim()
              : "Propietario",
            paidOn: payment.paidOn,
            amount: Number((payment.amount / 100).toFixed(2)),
            allocated: Number(((payment.amount - view.credit) / 100).toFixed(2)),
            credit: Number((view.credit / 100).toFixed(2)),
            reference: payment.reference || "",
          };
        })
        .filter((row) => row.credit > 0);
    },
  },
  report_communications: {
    id: "report_communications",
    title: "Comunicaciones: lectura, recepción y participación",
    pantalla: "Informes",
    readPermission: "comm:moderar",
    exportPermission: "comm:export",
    formulas:
      "Tasa de lectura = lecturas / destinatarios; tasa de recepción = confirmaciones / destinatarios; participación = votos / destinatarios.",
    units: "Publicaciones, destinatarios, porcentaje",
    source:
      "communication_posts, communication_recipients, communication_comments, communication_ballots y communication_outbox",
    scope: "Comunidades donde el usuario puede moderar Comunicación",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "status", label: "Estado", type: "string" },
      { key: "phase", label: "Fase", type: "string" },
      { key: "period", label: "Mes", type: "string" },
      { key: "type", label: "Tipo", type: "string" },
      { key: "title", label: "Publicación", type: "string" },
      { key: "audience", label: "Audiencia", type: "string" },
      { key: "recipientCount", label: "Destinatarios", type: "number" },
      { key: "readCount", label: "Lecturas", type: "number" },
      { key: "receiptCount", label: "Recepciones confirmadas", type: "number" },
      { key: "rsvpAccepted", label: "Asistencias confirmadas", type: "number" },
      { key: "rsvpDeclined", label: "Asistencias rechazadas", type: "number" },
      { key: "readRate", label: "Tasa de lectura (%)", type: "number" },
      { key: "receiptRate", label: "Tasa de recepción (%)", type: "number" },
      { key: "commentCount", label: "Comentarios", type: "number" },
      { key: "voteCount", label: "Votos", type: "number" },
      { key: "attendanceCount", label: "Asistencias", type: "number" },
      { key: "externalAccepted", label: "Envíos aceptados por proveedor", type: "number" },
      { key: "externalFailed", label: "Envíos fallidos", type: "number" },
      { key: "externalUncertain", label: "Envíos inciertos", type: "number" },
      { key: "externalPending", label: "Envíos pendientes", type: "number" },
      { key: "externalSkipped", label: "Envíos omitidos", type: "number" },
    ],
    fetchData: (user, filters = {}) => {
      if (filters.period) reportPeriod(filters.period);
      const { policy, visible } = context(user);
      const communityNames = new Map(
        visible.communities.map((community) => [community.id, community.name]),
      );
      return allPosts()
        .filter(
          (post) =>
            (!filters.communityId || post.communityId === filters.communityId) &&
            canModerate(user, post.communityId, policy),
        )
        .map((post) => {
          const period = (post.publishAt || post.createdAt).slice(0, 7);
          const recipients = db
            .prepare(
              `SELECT COUNT(*) AS total,
                SUM(CASE WHEN readAt<>'' THEN 1 ELSE 0 END) AS reads,
                SUM(CASE WHEN receiptAt<>'' THEN 1 ELSE 0 END) AS receipts,
                SUM(CASE WHEN rsvp='accepted' THEN 1 ELSE 0 END) AS rsvpAccepted,
                SUM(CASE WHEN rsvp='declined' THEN 1 ELSE 0 END) AS rsvpDeclined,
                SUM(CASE WHEN attended=1 THEN 1 ELSE 0 END) AS attended
               FROM communication_recipients WHERE postId=?`,
            )
            .get(post.id);
          const commentCount = db
            .prepare(
              "SELECT COUNT(*) AS count FROM communication_comments WHERE postId=? AND deleted=0",
            )
            .get(post.id).count;
          const voteCount = db
            .prepare("SELECT COUNT(*) AS count FROM communication_ballots WHERE postId=?")
            .get(post.id).count;
          const deliveries = db
            .prepare(
              "SELECT state,COUNT(*) AS count FROM communication_outbox WHERE postId=? GROUP BY state",
            )
            .all(post.id);
          const deliveryCount = (deliveryState) =>
            deliveries.find((delivery) => delivery.state === deliveryState)?.count || 0;
          const recipientCount = Number(recipients.total) || 0;
          const readCount = Number(recipients.reads) || 0;
          const receiptCount = Number(recipients.receipts) || 0;
          return {
            id: post.id,
            communityId: post.communityId,
            communityName: communityNames.get(post.communityId) || post.communityId,
            period,
            type: post.type || "aviso",
            title: post.title || "",
            status: post.status || "unknown",
            phase: phase(post),
            audience: post.audience?.mode || "personalizada",
            recipientCount,
            readCount,
            receiptCount,
            rsvpAccepted: Number(recipients.rsvpAccepted) || 0,
            rsvpDeclined: Number(recipients.rsvpDeclined) || 0,
            readRate: recipientCount ? Number(((readCount / recipientCount) * 100).toFixed(1)) : 0,
            receiptRate: recipientCount
              ? Number(((receiptCount / recipientCount) * 100).toFixed(1))
              : 0,
            commentCount,
            voteCount,
            attendanceCount: Number(recipients.attended) || 0,
            externalAccepted: deliveryCount("accepted"),
            externalFailed: deliveryCount("failed"),
            externalUncertain: deliveryCount("uncertain"),
            externalPending: deliveryCount("pending") + deliveryCount("sending"),
            externalSkipped: deliveryCount("skipped"),
          };
        })
        .filter((row) => !filters.period || row.period === filters.period);
    },
  },
  report_population: {
    id: "report_population",
    title: "Censo, contratos y movimientos",
    pantalla: "Informes",
    readPermission: "owner:read",
    exportPermission: "reports:export",
    formulas:
      "Contrato activo: hoy entre inicio y fin; próximo: inicio futuro; finalizado: fin anterior a hoy; altas y finalizaciones por mes registrado.",
    units: "Personas, inmuebles, contratos",
    source: "owners, properties y tenants",
    scope: "Comunidades e inmuebles visibles para el usuario",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "period", label: "Mes de movimientos", type: "string" },
      { key: "properties", label: "Inmuebles", type: "number" },
      { key: "occupiedProperties", label: "Inmuebles ocupados", type: "number" },
      { key: "vacantProperties", label: "Inmuebles vacantes", type: "number" },
      { key: "occupancyRate", label: "Ocupación (%)", type: "number" },
      { key: "owners", label: "Propietarios", type: "number" },
      { key: "ownersWithoutAccount", label: "Sin cuenta de usuario", type: "number" },
      { key: "ownersWithoutContact", label: "Sin canal electrónico", type: "number" },
      { key: "ownerAdds", label: "Altas de propietarios", type: "number" },
      { key: "activeTenants", label: "Contratos activos", type: "number" },
      { key: "upcomingTenants", label: "Contratos próximos", type: "number" },
      { key: "endedTenants", label: "Contratos finalizados", type: "number" },
      { key: "tenantAdds", label: "Altas de inquilinos", type: "number" },
      { key: "tenantEnds", label: "Finalizaciones de contrato", type: "number" },
    ],
    fetchData: (user, filters = {}) => {
      if (filters.period) reportPeriod(filters.period);
      const { visible } = context(user);
      const today = new Date().toISOString().slice(0, 10);
      const propertiesByCommunity = new Map();
      const ownersByCommunity = new Map();
      const tenantsByCommunity = new Map();
      for (const property of visible.properties) {
        const group = propertiesByCommunity.get(property.communityId) || [];
        group.push(property);
        propertiesByCommunity.set(property.communityId, group);
      }
      for (const owner of visible.owners) {
        const propertyIds = new Set(
          [...(owner.propertyIds || []), owner.propertyId].filter(Boolean),
        );
        const communityIds = new Set(
          visible.properties
            .filter(
              (property) =>
                propertyIds.has(property.id) || (property.ownerIds || []).includes(owner.id),
            )
            .map((property) => property.communityId),
        );
        if (owner.communityId) communityIds.add(owner.communityId);
        for (const communityId of communityIds) {
          const group = ownersByCommunity.get(communityId) || [];
          group.push(owner);
          ownersByCommunity.set(communityId, group);
        }
      }
      const propertyCommunity = new Map(
        visible.properties.map((property) => [property.id, property.communityId]),
      );
      for (const tenant of visible.tenants) {
        const communityId = propertyCommunity.get(tenant.propertyId);
        if (!communityId) continue;
        const group = tenantsByCommunity.get(communityId) || [];
        group.push(tenant);
        tenantsByCommunity.set(communityId, group);
      }
      return visible.communities
        .filter((community) => !filters.communityId || community.id === filters.communityId)
        .map((community) => {
          const owners = ownersByCommunity.get(community.id) || [];
          const tenants = tenantsByCommunity.get(community.id) || [];
          const properties = propertiesByCommunity.get(community.id) || [];
          const contracts = tenants.reduce(
            (counts, tenant) => {
              const status =
                tenant.contractStart && tenant.contractStart > today
                  ? "upcoming"
                  : tenant.contractEnd && tenant.contractEnd < today
                    ? "ended"
                    : "active";
              counts[status] += 1;
              if (!filters.period || tenant.createdAt?.slice(0, 7) === filters.period)
                counts.adds += 1;
              if (!filters.period || tenant.contractEnd?.slice(0, 7) === filters.period)
                counts.ends += 1;
              return counts;
            },
            { active: 0, upcoming: 0, ended: 0, adds: 0, ends: 0 },
          );
          return {
            id: community.id,
            communityId: community.id,
            communityName: community.name,
            period: filters.period || "Actual",
            properties: properties.length,
            occupiedProperties: properties.filter(
              (property) => property.occupancy === "owner" || property.occupancy === "tenant",
            ).length,
            vacantProperties: properties.filter((property) => property.occupancy === "vacant")
              .length,
            occupancyRate: properties.length
              ? Number(
                  (
                    (properties.filter(
                      (property) =>
                        property.occupancy === "owner" || property.occupancy === "tenant",
                    ).length /
                      properties.length) *
                    100
                  ).toFixed(1),
                )
              : 0,
            owners: owners.length,
            ownersWithoutAccount: owners.filter((owner) => !owner.userId).length,
            ownersWithoutContact: owners.filter(
              (owner) => !owner.email && !owner.phone && !owner.otherPhone,
            ).length,
            ownerAdds: owners.filter(
              (owner) => !filters.period || owner.createdAt?.slice(0, 7) === filters.period,
            ).length,
            activeTenants: contracts.active,
            upcomingTenants: contracts.upcoming,
            endedTenants: contracts.ended,
            tenantAdds: contracts.adds,
            tenantEnds: contracts.ends,
          };
        });
    },
  },
  report_incidents: {
    id: "report_incidents",
    title: "Incidencias y tiempos de respuesta",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas:
      "Abiertas = nueva + en revisión + asignada + en curso; vencidas = incidencias abiertas con fecha límite pasada; tiempos en horas desde la creación.",
    units: "Incidencias, horas",
    source: "community_incidents y community_incident_events",
    scope: "Comunidades donde el usuario puede gestionar incidencias",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "communityName", label: "Comunidad", type: "string" },
      { key: "period", label: "Periodo", type: "string" },
      { key: "incidents", label: "Incidencias", type: "number" },
      { key: "open", label: "Abiertas", type: "number" },
      { key: "overdue", label: "Vencidas", type: "number" },
      { key: "resolved", label: "Resueltas", type: "number" },
      { key: "closed", label: "Cerradas", type: "number" },
      { key: "firstResponseHours", label: "Primera respuesta media (h)", type: "number" },
      { key: "assignmentHours", label: "Asignación media (h)", type: "number" },
      { key: "resolutionHours", label: "Resolución media (h)", type: "number" },
      { key: "resolutionSamples", label: "Resoluciones medidas", type: "number" },
      { key: "recurrentLocations", label: "Ubicaciones reincidentes", type: "number" },
    ],
    fetchData: (user, filters = {}) => {
      const { policy, visible } = context(user);
      const communities = visible.communities.filter(
        (community) =>
          (!filters.communityId || community.id === filters.communityId) &&
          canManage(user, community.id, policy),
      );
      const { from, to } = reportPeriod(filters.period);
      return communities.map((community) => {
        const metrics = calculateIncidentMetrics({
          communityId: community.id,
          from,
          to,
        });
        const stateCount = (state) =>
          metrics.byState.find((entry) => entry.state === state)?.count || 0;
        return {
          id: community.id,
          communityId: community.id,
          communityName: community.name,
          period: filters.period || "Todo el historial",
          incidents: metrics.totals.incidents,
          open: metrics.totals.open,
          overdue: metrics.totals.overdue,
          resolved: stateCount("resolved"),
          closed: stateCount("closed"),
          firstResponseHours: metrics.timingsHours.firstResponse.average,
          assignmentHours: metrics.timingsHours.assignment.average,
          resolutionHours: metrics.timingsHours.resolution.average,
          resolutionSamples: metrics.timingsHours.resolution.count,
          recurrentLocations: metrics.recurrence.length,
        };
      });
    },
  },
  report_audit_activity: {
    id: "report_audit_activity",
    title: "Actividad de auditoría",
    pantalla: "Informes",
    readPermission: "audit:read",
    exportPermission: "audit:export",
    formulas: "Actividad = eventos auditados agrupados por mes, acción y resultado.",
    units: "Eventos, actores distintos",
    source: "access_audit",
    scope: "Plataforma; requiere permiso de lectura y exportación de auditoría",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "period", label: "Mes", type: "string" },
      { key: "action", label: "Acción", type: "string" },
      { key: "outcome", label: "Resultado", type: "string" },
      { key: "events", label: "Eventos", type: "number" },
      { key: "actors", label: "Actores distintos", type: "number" },
    ],
    fetchData: (_user, filters = {}) => {
      const where = [];
      const params = [];
      if (filters.period) {
        reportPeriod(filters.period);
        where.push("substr(createdAt,1,7)=?");
        params.push(filters.period);
      }
      if (filters.action) {
        where.push("action=?");
        params.push(filters.action);
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      return db
        .prepare(
          `SELECT substr(createdAt,1,7) AS period, action, outcome,
            COUNT(*) AS events, COUNT(DISTINCT actorId) AS actors
           FROM access_audit ${clause}
           GROUP BY substr(createdAt,1,7), action, outcome
           ORDER BY period DESC, action, outcome`,
        )
        .all(...params)
        .map((row, index) => ({
          id: `${row.period}-${row.action}-${row.outcome}-${index}`,
          ...row,
        }));
    },
  },
  report_members: {
    id: "report_members",
    title: "Censo de socios y propietarios",
    pantalla: "Informes",
    readPermission: "reports:read",
    exportPermission: "reports:export",
    formulas:
      "Una fila por propietario visible; la condición indica si figura como asociado en el censo.",
    units: "Personas, inmuebles",
    source: "Propietarios, inmuebles y comunidades",
    formats: ["csv", "xlsx", "pdf"],
    maxRows: 5000,
    columns: [
      { key: "community", label: "Comunidad", type: "string" },
      { key: "member", label: "Condición", type: "string" },
      { key: "name", label: "Propietario", type: "string" },
      { key: "documentType", label: "Tipo de documento", type: "string" },
      { key: "document", label: "Documento", type: "string" },
      { key: "email", label: "Email", type: "string" },
      { key: "phone", label: "Teléfono", type: "string" },
      { key: "address", label: "Dirección", type: "string" },
      { key: "city", label: "Municipio", type: "string" },
      { key: "province", label: "Provincia", type: "string" },
      { key: "postalCode", label: "C. Postal", type: "string" },
      { key: "properties", label: "Inmuebles", type: "string" },
      { key: "propertiesCount", label: "Nº inmuebles", type: "number" },
    ],
    fetchData: (user, filters = {}) => {
      const policy = policyData();
      const visible = visibleData(user, policy);
      return visible.owners
        .filter((o) => allowed(user, "owner:read", o.id, policy))
        .map((o) => {
          const props = visible.properties.filter(
            (p) =>
              (p.ownerIds || []).includes(o.id) ||
              p.id === o.propertyId ||
              (o.propertyIds || []).includes(p.id),
          );
          const communityIds = [...new Set(props.map((p) => p.communityId).filter(Boolean))];
          const communities = communityIds
            .map((id) => visible.communities.find((c) => c.id === id)?.name)
            .filter(Boolean);
          return {
            id: o.id,
            __groupValues: { name: `${o.name || ""} ${o.surname || ""}`.trim() },
            communityIds,
            communityId: communityIds[0] || "",
            communityName: communities[0] || "Sin comunidad",
            community: communities.join(", ") || "Sin comunidad",
            member: o.isMember ? "Asociado" : "No asociado",
            name: `${o.name || ""} ${o.surname || ""}`.trim() || "Sin nombre",
            documentType: o.documentType || "",
            document: o.dni || "",
            email: o.email || "",
            phone: o.phone || o.otherPhone || "",
            address: o.address || "",
            city: o.city || "",
            province: o.province || "",
            postalCode: o.postalCode || "",
            properties: props.map((p) => p.plot).join(", "),
            propertiesCount: props.length,
          };
        })
        .filter((row) => !filters.communityId || row.communityIds.includes(filters.communityId));
    },
  },
};

for (const entry of Object.values(EXPORT_INVENTORY)) {
  if (entry.id.startsWith("communication_"))
    entry.readAnyPermissions = ["comm:publicar", "community:manage"];
  if (entry.id === "report_communications")
    entry.readAnyPermissions = ["comm:moderar", "community:manage"];
  if (["receipts", "payments", "receipt_payments"].includes(entry.id))
    entry.readAnyPermissions = ["fee:read", "fee:manage"];
  entry.scopeKey =
    {
      communities: "id",
      properties: "id",
      owners: "id",
      tenants: "id",
      documents: "entityId",
      owner_notifications: "scopeId",
      admin_notifications: "scopeId",
    }[entry.id] || "communityId";
  if (entry.id.startsWith("report_")) {
    entry.authorizedRoles =
      entry.id === "report_audit_activity"
        ? ["super_admin"]
        : ["super_admin", "administrator", "community_admin"];
    entry.filters =
      {
        report_financial: ["communityId", "period"],
        report_arrears: ["communityId"],
        report_services: ["communityId", "period"],
        report_comparison: [],
        report_aging: ["communityId", "period"],
        report_monthly_collections: ["communityId", "period"],
        report_credits: ["communityId"],
        report_communications: ["communityId", "period"],
        report_population: ["communityId", "period"],
        report_incidents: ["communityId", "period"],
        report_audit_activity: ["period", "action"],
        report_members: ["communityId"],
      }[entry.id] || [];
  }
  entry.source ||= "Base de datos de la aplicación";
  entry.scope ||= "Permisos efectivos por recurso";
  entry.limits = {
    pdf: { rows: 500, bytes: 10 * 1024 * 1024, ms: 15000 },
    xlsx: { rows: 5000, bytes: 10 * 1024 * 1024, ms: 15000 },
    csv: { rows: 5000, bytes: 10 * 1024 * 1024, ms: 10000 },
  };
  entry.filters ||= [
    "query",
    "view",
    "communityId",
    "entityType",
    "entityId",
    "category",
    "folderId",
    "period",
    "status",
    "action",
    "ownerId",
    "propertyId",
    "assessmentId",
    "serviceBillId",
    "kind",
    "creditOnly",
  ];
}
