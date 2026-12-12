import { state, getCurrentUser, hasPermission } from "../state.js";
import { createDataTable } from "../table.js";
import { createExportDropdown } from "../export-client.js";
import { openCustomReportsBuilder } from "./custom-reports.js";
import { toast } from "../utils.js";

const REPORTS = [
  {
    id: "report_financial",
    readPermission: "reports:read",
    title: "Balance Financiero y Liquidación",
    description:
      "Compara lo que la comunidad ha emitido en cuotas con lo que realmente ha cobrado. Sirve para saber cuánto dinero falta por entrar y qué comunidades cobran mejor.",
    tips: [
      "«Emitido» es la suma de todos los recibos girados; «Cobrado», lo que ya está pagado.",
      "La diferencia es el pendiente de cobro: incluye recibos aún no vencidos y recibos vencidos.",
      "Una tasa de cobro alta (por encima del 90%) indica una gestión financiera saneada.",
    ],
    formulas:
      "Total Emitido - Total Cobrado = Pendiente de cobro; Tasa de cobro = (Cobrado / Emitido) × 100",
    units: "Euros (€), Porcentaje (%)",
    source: "Cuotas ordinarias y extraordinarias (fee_receipts)",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "period", label: "Periodo", value: (r) => r.period, defaultVisible: true },
      {
        key: "issuedTotal",
        label: "Emitido (€)",
        value: (r) => r.issuedTotal,
        defaultVisible: true,
      },
      { key: "paidTotal", label: "Cobrado (€)", value: (r) => r.paidTotal, defaultVisible: true },
      {
        key: "pendingTotal",
        label: "Pendiente (€)",
        value: (r) => r.pendingTotal,
        defaultVisible: true,
      },
      {
        key: "collectionRate",
        label: "Cobro (%)",
        value: (r) => r.collectionRate,
        defaultVisible: true,
      },
      {
        key: "receiptsCount",
        label: "Nº Recibos",
        value: (r) => r.receiptsCount,
        defaultVisible: true,
      },
      {
        key: "arrearsCount",
        label: "Impagados",
        value: (r) => r.arrearsCount,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_arrears",
    readPermission: "reports:read",
    title: "Morosidad y Deuda Acumulada",
    description:
      "Muestra qué inmuebles deben dinero y desde cuándo. Es la lista de trabajo para reclamar recibos vencidos y evitar que la deuda siga creciendo.",
    tips: [
      "Solo aparecen recibos vencidos con importe pendiente; los anulados no cuentan.",
      "La deuda se agrupa por inmueble, con el titular y el periodo más antiguo sin pagar.",
      "Empieza por las deudas con vencimiento más antiguo: son las de mayor riesgo.",
    ],
    formulas: "Deuda acumulada = Suma de importes pendientes de cobro en recibos vencidos",
    units: "Euros (€), Días",
    source: "Recibos con saldo pendiente (fee_receipts)",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "propertyRef", label: "Inmueble", value: (r) => r.propertyRef, defaultVisible: true },
      { key: "ownerName", label: "Titular", value: (r) => r.ownerName, defaultVisible: true },
      {
        key: "debtTotal",
        label: "Deuda total (€)",
        value: (r) => r.debtTotal,
        defaultVisible: true,
      },
      {
        key: "pendingReceiptsCount",
        label: "Recibos pendientes",
        value: (r) => r.pendingReceiptsCount,
        defaultVisible: true,
      },
      {
        key: "oldestPeriod",
        label: "Periodo más antiguo",
        value: (r) => r.oldestPeriod,
        defaultVisible: true,
      },
      {
        key: "oldestDueDate",
        label: "Vencimiento",
        value: (r) => r.oldestDueDate,
        defaultVisible: true,
      },
      { key: "status", label: "Estado", value: (r) => r.status, defaultVisible: true },
    ],
  },
  {
    id: "report_aging",
    readPermission: "fee:read",
    title: "Antigüedad de deuda",
    description:
      "Desglosa la deuda vencida por inmueble y titular en tramos de antigüedad, sin mezclar los saldos a favor con la deuda.",
    tips: [
      "Solo se incluyen recibos no anulados con saldo pendiente y vencimiento anterior a hoy.",
      "La parte de cada titular usa el porcentaje guardado en el recibo al emitirse.",
      "Los pagos parciales reducen el saldo del recibo antes de clasificar su antigüedad.",
    ],
    formulas:
      "Deuda por titular = saldo vencido × porcentaje acreditado al emitir; antigüedad = días desde el vencimiento.",
    units: "Euros (€), días, recibos",
    source: "Recibos, asignaciones de pagos y snapshot de titularidad",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "propertyRef", label: "Inmueble", value: (r) => r.propertyRef, defaultVisible: true },
      { key: "ownerName", label: "Titular", value: (r) => r.ownerName, defaultVisible: true },
      {
        key: "aging0To30",
        label: "0–30 días (€)",
        value: (r) => r.aging0To30,
        defaultVisible: true,
      },
      {
        key: "aging31To60",
        label: "31–60 días (€)",
        value: (r) => r.aging31To60,
        defaultVisible: true,
      },
      {
        key: "aging61To90",
        label: "61–90 días (€)",
        value: (r) => r.aging61To90,
        defaultVisible: true,
      },
      {
        key: "agingOver90",
        label: "Más de 90 días (€)",
        value: (r) => r.agingOver90,
        defaultVisible: true,
      },
      {
        key: "debtTotal",
        label: "Deuda vencida (€)",
        value: (r) => r.debtTotal,
        defaultVisible: true,
      },
      {
        key: "partialReceipts",
        label: "Recibos con pago parcial",
        value: (r) => r.partialReceipts,
        defaultVisible: true,
      },
      {
        key: "oldestDueDate",
        label: "Vencimiento más antiguo",
        value: (r) => r.oldestDueDate,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_monthly_collections",
    readPermission: "fee:read",
    title: "Evolución mensual de cuotas",
    description:
      "Compara recibos emitidos con cobros realmente asignados, agrupando estos últimos por la fecha de pago de los recibos.",
    tips: [
      "Incluye los últimos 12 meses con actividad de emisión o cobro.",
      "El cobro se asigna al mes en que se recibió, aunque corresponda a un recibo de otro periodo.",
      "El saldo a favor no se resta de la deuda ni se suma a los cobros asignados.",
    ],
    formulas:
      "Emitido = recibos no anulados por periodo; cobrado = asignaciones efectivas por fecha de pago.",
    units: "Euros (€), recibos, porcentaje",
    source: "Recibos, cobros y asignaciones",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "period", label: "Mes", value: (r) => r.period, defaultVisible: true },
      {
        key: "issuedTotal",
        label: "Emitido (€)",
        value: (r) => r.issuedTotal,
        defaultVisible: true,
      },
      { key: "paidTotal", label: "Cobrado (€)", value: (r) => r.paidTotal, defaultVisible: true },
      {
        key: "collectionRate",
        label: "Cobrado / emitido (%)",
        value: (r) => r.collectionRate,
        defaultVisible: true,
      },
      {
        key: "receiptsCount",
        label: "Recibos emitidos",
        value: (r) => r.receiptsCount,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_credits",
    readPermission: "fee:read",
    title: "Saldos a favor",
    description:
      "Muestra los importes de pagos que todavía no se han asignado a recibos; aparecen separados de la deuda pendiente.",
    tips: [
      "Solo se incluyen pagos no revertidos con saldo sin asignar.",
      "El importe asignado y el saldo a favor salen de las asignaciones reales de cobros.",
      "El saldo a favor no se descuenta automáticamente de recibos pendientes.",
    ],
    formulas: "Saldo a favor = importe del pago − asignaciones activas a recibos.",
    units: "Euros (€)",
    source: "Cobros y asignaciones",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "ownerName", label: "Propietario", value: (r) => r.ownerName, defaultVisible: true },
      { key: "paidOn", label: "Fecha del cobro", value: (r) => r.paidOn, defaultVisible: true },
      { key: "amount", label: "Cobro (€)", value: (r) => r.amount, defaultVisible: true },
      {
        key: "allocated",
        label: "Asignado a recibos (€)",
        value: (r) => r.allocated,
        defaultVisible: true,
      },
      { key: "credit", label: "Saldo a favor (€)", value: (r) => r.credit, defaultVisible: true },
      { key: "reference", label: "Referencia", value: (r) => r.reference, defaultVisible: true },
    ],
  },
  {
    id: "report_services",
    readPermission: "reports:read",
    title: "Suministros y Consumos",
    description:
      "Resume las facturas de suministros (luz, agua, gas…) y cómo se reparten entre los inmuebles. Ayuda a detectar consumos altos y comparar proveedores.",
    tips: [
      "Cada fila es una factura de suministro de una comunidad y un periodo.",
      "El coste unitario permite comparar facturas con consumos distintos.",
      "Los inmuebles afectados indican a cuántas unidades se reparte cada factura.",
    ],
    formulas: "Coste medio / unidad = Importe total / Consumo total registrado",
    units: "kWh, m³, Euros (€)",
    source: "Facturas de suministros y consumos (service_bills)",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      {
        key: "serviceConcept",
        label: "Suministro",
        value: (r) => r.serviceConcept,
        defaultVisible: true,
      },
      { key: "period", label: "Periodo", value: (r) => r.period, defaultVisible: true },
      { key: "provider", label: "Proveedor", value: (r) => r.provider, defaultVisible: true },
      { key: "billAmount", label: "Importe (€)", value: (r) => r.billAmount, defaultVisible: true },
      {
        key: "totalConsumption",
        label: "Consumo",
        value: (r) => r.totalConsumption,
        defaultVisible: true,
      },
      { key: "unitCost", label: "Coste unitario", value: (r) => r.unitCost, defaultVisible: true },
      {
        key: "propertiesAffected",
        label: "Inmuebles",
        value: (r) => r.propertiesAffected,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_comparison",
    readPermission: "reports:read",
    title: "Comparativa y Benchmarking",
    description:
      "Pone a todas las comunidades en la misma tabla: tamaño, importe emitido por inmueble y eficacia del cobro. Sirve para detectar diferencias y compartir buenas prácticas.",
    tips: [
      "La media por inmueble permite comparar comunidades de tamaños muy distintos.",
      "La tasa de cobro muestra qué comunidades cobran con más rapidez.",
      "Los servicios activos indican la carga de gestión de cada comunidad.",
    ],
    formulas:
      "Cuota media por unidad = Total emitido / Total inmuebles; Tasa de cobro = (Cobrado / Emitido) × 100",
    units: "Euros (€), Porcentaje (%)",
    source: "Consolidado de comunidades, inmuebles y cuotas",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      {
        key: "propertiesCount",
        label: "Inmuebles",
        value: (r) => r.propertiesCount,
        defaultVisible: true,
      },
      {
        key: "totalIssued",
        label: "Total emitido (€)",
        value: (r) => r.totalIssued,
        defaultVisible: true,
      },
      {
        key: "averagePerProperty",
        label: "Media / inmueble (€)",
        value: (r) => r.averagePerProperty,
        defaultVisible: true,
      },
      {
        key: "collectionRate",
        label: "Tasa de cobro (%)",
        value: (r) => r.collectionRate,
        defaultVisible: true,
      },
      {
        key: "activeServicesCount",
        label: "Servicios activos",
        value: (r) => r.activeServicesCount,
        defaultVisible: true,
      },
      {
        key: "occupiedProperties",
        label: "Inmuebles ocupados",
        value: (r) => r.occupiedProperties,
        defaultVisible: true,
      },
      {
        key: "occupancyRate",
        label: "Ocupación (%)",
        value: (r) => r.occupancyRate,
        defaultVisible: true,
      },
      {
        key: "ownersCount",
        label: "Propietarios",
        value: (r) => r.ownersCount,
        defaultVisible: true,
      },
      {
        key: "activeTenantsCount",
        label: "Contratos activos",
        value: (r) => r.activeTenantsCount,
        defaultVisible: true,
      },
      {
        key: "openIncidents",
        label: "Incidencias abiertas",
        value: (r) => r.openIncidents,
        defaultVisible: true,
      },
      {
        key: "overdueIncidents",
        label: "Incidencias vencidas",
        value: (r) => r.overdueIncidents,
        defaultVisible: true,
      },
      {
        key: "averageResolutionHours",
        label: "Resolución media (h)",
        value: (r) => r.averageResolutionHours ?? "—",
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_communications",
    readPermission: "comm:moderar",
    title: "Comunicaciones y participación",
    description:
      "Mide el alcance de las comunicaciones publicadas, su lectura, recepción confirmada y participación sin mostrar datos personales de destinatarios.",
    tips: [
      "La lectura y la recepción se expresan como proporción de las personas destinatarias.",
      "Los envíos externos se agrupan por el resultado registrado por el proveedor.",
    ],
    formulas:
      "Tasa de lectura = lecturas / destinatarios; tasa de recepción = confirmaciones / destinatarios.",
    units: "Publicaciones, destinatarios, porcentaje",
    source: "Publicaciones y métricas agregadas de Comunicación",
    exportPermission: "comm:export",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "status", label: "Estado", value: (r) => r.status, defaultVisible: true },
      { key: "phase", label: "Fase", value: (r) => r.phase, defaultVisible: true },
      { key: "period", label: "Mes", value: (r) => r.period, defaultVisible: true },
      { key: "type", label: "Tipo", value: (r) => r.type, defaultVisible: true },
      { key: "title", label: "Publicación", value: (r) => r.title, defaultVisible: true },
      { key: "audience", label: "Audiencia", value: (r) => r.audience, defaultVisible: false },
      {
        key: "recipientCount",
        label: "Destinatarios",
        value: (r) => r.recipientCount,
        defaultVisible: true,
      },
      { key: "readCount", label: "Lecturas", value: (r) => r.readCount, defaultVisible: true },
      {
        key: "receiptCount",
        label: "Recepciones",
        value: (r) => r.receiptCount,
        defaultVisible: true,
      },
      {
        key: "rsvpAccepted",
        label: "Asistencias confirmadas",
        value: (r) => r.rsvpAccepted,
        defaultVisible: true,
      },
      {
        key: "rsvpDeclined",
        label: "Asistencias rechazadas",
        value: (r) => r.rsvpDeclined,
        defaultVisible: true,
      },
      { key: "readRate", label: "Lectura (%)", value: (r) => r.readRate, defaultVisible: true },
      {
        key: "receiptRate",
        label: "Recepción (%)",
        value: (r) => r.receiptRate,
        defaultVisible: true,
      },
      {
        key: "commentCount",
        label: "Comentarios",
        value: (r) => r.commentCount,
        defaultVisible: true,
      },
      { key: "voteCount", label: "Votos", value: (r) => r.voteCount, defaultVisible: true },
      {
        key: "attendanceCount",
        label: "Asistencias",
        value: (r) => r.attendanceCount,
        defaultVisible: true,
      },
      {
        key: "externalAccepted",
        label: "Envíos aceptados",
        value: (r) => r.externalAccepted,
        defaultVisible: true,
      },
      {
        key: "externalFailed",
        label: "Envíos fallidos",
        value: (r) => r.externalFailed,
        defaultVisible: true,
      },
      {
        key: "externalUncertain",
        label: "Envíos inciertos",
        value: (r) => r.externalUncertain,
        defaultVisible: true,
      },
      {
        key: "externalPending",
        label: "Envíos pendientes",
        value: (r) => r.externalPending,
        defaultVisible: true,
      },
      {
        key: "externalSkipped",
        label: "Envíos omitidos",
        value: (r) => r.externalSkipped,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_population",
    readPermission: "owner:read",
    title: "Censo, contratos y movimientos",
    description:
      "Resumen agregado del censo, las cuentas y los contratos por comunidad, sin exportar datos identificativos de personas.",
    tips: [
      "El estado contractual se calcula usando las fechas de inicio y finalización registradas.",
      "Selecciona un mes para acotar las altas y finalizaciones de ese periodo.",
    ],
    formulas:
      "Contrato activo: hoy entre inicio y fin; próximo: inicio futuro; finalizado: fin anterior a hoy.",
    units: "Personas, inmuebles y contratos",
    source: "Propietarios, inmuebles e inquilinos",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "period", label: "Periodo", value: (r) => r.period, defaultVisible: true },
      { key: "properties", label: "Inmuebles", value: (r) => r.properties, defaultVisible: true },
      {
        key: "occupiedProperties",
        label: "Inmuebles ocupados",
        value: (r) => r.occupiedProperties,
        defaultVisible: true,
      },
      {
        key: "vacantProperties",
        label: "Inmuebles vacantes",
        value: (r) => r.vacantProperties,
        defaultVisible: true,
      },
      {
        key: "occupancyRate",
        label: "Ocupación (%)",
        value: (r) => r.occupancyRate,
        defaultVisible: true,
      },
      { key: "owners", label: "Propietarios", value: (r) => r.owners, defaultVisible: true },
      {
        key: "ownersWithoutAccount",
        label: "Sin cuenta",
        value: (r) => r.ownersWithoutAccount,
        defaultVisible: true,
      },
      {
        key: "ownersWithoutContact",
        label: "Sin canal electrónico",
        value: (r) => r.ownersWithoutContact,
        defaultVisible: true,
      },
      {
        key: "ownerAdds",
        label: "Altas de propietarios",
        value: (r) => r.ownerAdds,
        defaultVisible: true,
      },
      {
        key: "activeTenants",
        label: "Contratos activos",
        value: (r) => r.activeTenants,
        defaultVisible: true,
      },
      {
        key: "upcomingTenants",
        label: "Contratos próximos",
        value: (r) => r.upcomingTenants,
        defaultVisible: true,
      },
      {
        key: "endedTenants",
        label: "Contratos finalizados",
        value: (r) => r.endedTenants,
        defaultVisible: true,
      },
      {
        key: "tenantAdds",
        label: "Altas de inquilinos",
        value: (r) => r.tenantAdds,
        defaultVisible: true,
      },
      {
        key: "tenantEnds",
        label: "Finalizaciones",
        value: (r) => r.tenantEnds,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_incidents",
    readPermission: "community:manage",
    title: "Incidencias y tiempos de respuesta",
    description:
      "Consolida volumen, estados, vencimientos y tiempos medidos de atención sin exponer los datos personales de quienes notificaron la incidencia.",
    tips: [
      "Los tiempos solo promedian incidencias con marca temporal disponible.",
      "El periodo se aplica a la fecha de creación de la incidencia.",
    ],
    formulas:
      "Abiertas = nueva + en revisión + asignada + en curso; vencidas = abiertas con fecha límite pasada.",
    units: "Incidencias, horas",
    source: "Incidencias vecinales y eventos de seguimiento",
    columns: [
      {
        key: "communityName",
        label: "Comunidad",
        value: (r) => r.communityName,
        defaultVisible: true,
      },
      { key: "period", label: "Periodo", value: (r) => r.period, defaultVisible: true },
      { key: "incidents", label: "Incidencias", value: (r) => r.incidents, defaultVisible: true },
      { key: "open", label: "Abiertas", value: (r) => r.open, defaultVisible: true },
      { key: "overdue", label: "Vencidas", value: (r) => r.overdue, defaultVisible: true },
      { key: "resolved", label: "Resueltas", value: (r) => r.resolved, defaultVisible: true },
      { key: "closed", label: "Cerradas", value: (r) => r.closed, defaultVisible: true },
      {
        key: "firstResponseHours",
        label: "Primera respuesta media (h)",
        value: (r) => r.firstResponseHours ?? "—",
        defaultVisible: true,
      },
      {
        key: "assignmentHours",
        label: "Asignación media (h)",
        value: (r) => r.assignmentHours ?? "—",
        defaultVisible: true,
      },
      {
        key: "resolutionHours",
        label: "Resolución media (h)",
        value: (r) => r.resolutionHours ?? "—",
        defaultVisible: true,
      },
      {
        key: "resolutionSamples",
        label: "Muestra de resolución",
        value: (r) => r.resolutionSamples,
        defaultVisible: true,
      },
      {
        key: "recurrentLocations",
        label: "Ubicaciones reincidentes",
        value: (r) => r.recurrentLocations,
        defaultVisible: true,
      },
    ],
  },
  {
    id: "report_audit_activity",
    readPermission: "audit:read",
    title: "Actividad de auditoría",
    description:
      "Consulta tendencias agregadas de actividad de auditoría. El informe no incluye nombres, identificadores, direcciones IP ni detalles de los eventos.",
    tips: [
      "Cada fila agrupa eventos por mes, acción y resultado.",
      "El número de actores distintos es agregado y no identifica a las personas.",
    ],
    formulas: "Actividad = eventos auditados agrupados por mes, acción y resultado.",
    units: "Eventos, actores distintos",
    source: "Registro de auditoría",
    exportPermission: "audit:export",
    columns: [
      { key: "period", label: "Mes", value: (r) => r.period, defaultVisible: true },
      { key: "action", label: "Acción", value: (r) => r.action, defaultVisible: true },
      { key: "outcome", label: "Resultado", value: (r) => r.outcome, defaultVisible: true },
      { key: "events", label: "Eventos", value: (r) => r.events, defaultVisible: true },
      { key: "actors", label: "Actores distintos", value: (r) => r.actors, defaultVisible: true },
    ],
  },
  {
    id: "report_members",
    title: "Censo de socios y propietarios",
    description:
      "Lista a todas las personas propietarias con su condición de socio, sus datos de contacto y los inmuebles que tienen. Es el censo de trabajo para juntas, notificaciones y convocatorias.",
    tips: [
      "La condición «Asociado» procede de la ficha de cada propietario; «No asociado» indica que no figura como socio.",
      "Cada fila es una persona: un mismo propietario con varios inmuebles aparece una sola vez.",
      "Usa el filtro de comunidad para preparar el censo de una junta concreta.",
    ],
    formulas:
      "Censo = propietarios visibles con condición de socio, contacto e inmuebles vinculados",
    units: "Personas, Inmuebles",
    source: "Fichas de propietarios, inmuebles y comunidades",
    columns: [
      {
        key: "community",
        label: "Comunidad",
        value: (r) => r.community,
        defaultVisible: true,
      },
      { key: "member", label: "Condición", value: (r) => r.member, defaultVisible: true },
      { key: "name", label: "Propietario", value: (r) => r.name, defaultVisible: true },
      {
        key: "documentType",
        label: "Tipo de documento",
        value: (r) => r.documentType,
        defaultVisible: false,
      },
      { key: "document", label: "Documento", value: (r) => r.document, defaultVisible: true },
      { key: "email", label: "Email", value: (r) => r.email, defaultVisible: true },
      { key: "phone", label: "Teléfono", value: (r) => r.phone, defaultVisible: true },
      { key: "address", label: "Dirección", value: (r) => r.address, defaultVisible: false },
      { key: "city", label: "Municipio", value: (r) => r.city, defaultVisible: false },
      { key: "province", label: "Provincia", value: (r) => r.province, defaultVisible: false },
      { key: "postalCode", label: "C. Postal", value: (r) => r.postalCode, defaultVisible: false },
      { key: "properties", label: "Inmuebles", value: (r) => r.properties, defaultVisible: true },
      {
        key: "propertiesCount",
        label: "Nº inmuebles",
        value: (r) => r.propertiesCount,
        defaultVisible: true,
      },
    ],
  },
];

const REPORT_FILTERS = {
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
};

let activeReportIndex = 0;
let selectedCommunityId = "";
let selectedPeriod = "";
let dataTableInstance = null;

/** Filas cargadas desde el servidor para el informe activo */
let cachedRows = [];
let loadingRows = false;
let reportRequest = 0;
let reportError = "";

/** Pinta KPIs y gráfica con los datos ya cargados; lo fija renderInformesPage. */
let insightsPainter = null;

/** Nodo con KPIs y gráfica del informe activo, para imprimirlo junto a la tabla. */
let insightsElement = null;

const MONEY = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 2,
});
const NUMBER = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
const money = (value) => MONEY.format(Number(value) || 0);
const number = (value) => NUMBER.format(Number(value) || 0);
const total = (rows, key) => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);

function byCommunity(rows) {
  const groups = new Map();
  rows.forEach((row) => {
    const name = row.communityName || "Sin comunidad";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  });
  return [...groups.entries()].map(([name, list]) => ({ name, rows: list }));
}

const rateTone = (rate) =>
  rate >= 90
    ? "Cobro muy saludable"
    : rate >= 70
      ? "Cobro aceptable"
      : "Conviene reforzar el cobro";

function buildInsights(report, rows) {
  if (report.id === "report_financial") {
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      issued: total(group.rows, "issuedTotal"),
      paid: total(group.rows, "paidTotal"),
      pending: total(group.rows, "pendingTotal"),
    }));
    const issued = total(rows, "issuedTotal");
    const paid = total(rows, "paidTotal");
    const pending = total(rows, "pendingTotal");
    const rate = issued > 0 ? (paid / issued) * 100 : 0;
    return {
      kpis: [
        { label: "Total emitido", value: money(issued), hint: "Cuotas y derramas giradas" },
        { label: "Cobrado", value: money(paid), hint: `${rate.toFixed(1)}% del total emitido` },
        {
          label: "Pendiente de cobro",
          value: money(pending),
          hint: pending > 0 ? "Importe aún no cobrado" : "Sin deuda pendiente",
        },
        { label: "Tasa de cobro", value: `${rate.toFixed(1)}%`, hint: rateTone(rate) },
      ],
      chart: {
        title: "Cobrado y pendiente por comunidad",
        description:
          "Cada barra representa el total emitido: el verde es lo ya cobrado y el ámbar lo que queda pendiente.",
        legend: [
          { tone: "paid", label: "Cobrado" },
          { tone: "pending", label: "Pendiente" },
        ],
        bars: groups
          .sort((a, b) => b.issued - a.issued)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.issued,
            parts: [
              { tone: "paid", value: group.paid },
              { tone: "pending", value: group.pending },
            ],
            valueLabel: money(group.issued),
            metaLabel:
              group.issued > 0
                ? `${Math.round((group.paid / group.issued) * 100)}% cobrado`
                : "Sin emitir",
          })),
      },
    };
  }

  if (report.id === "report_arrears") {
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      debt: total(group.rows, "debtTotal"),
      count: group.rows.length,
    }));
    const debt = total(rows, "debtTotal");
    const pendingReceipts = total(rows, "pendingReceiptsCount");
    return {
      kpis: [
        { label: "Deuda total", value: money(debt), hint: "Recibos vencidos sin cobrar" },
        {
          label: "Inmuebles afectados",
          value: number(rows.length),
          hint: rows.length === 1 ? "Un inmueble con deuda" : "Inmuebles con deuda",
        },
        { label: "Recibos pendientes", value: number(pendingReceipts), hint: "Recibos vencidos" },
        {
          label: "Deuda media",
          value: money(rows.length ? debt / rows.length : 0),
          hint: "Por inmueble afectado",
        },
      ],
      chart: {
        title: "Deuda pendiente por comunidad",
        description: "Cuanto más larga es la barra, mayor es el importe vencido y sin cobrar.",
        legend: [{ tone: "debt", label: "Deuda vencida" }],
        bars: groups
          .sort((a, b) => b.debt - a.debt)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.debt,
            parts: [{ tone: "debt", value: group.debt }],
            valueLabel: money(group.debt),
            metaLabel: `${group.count} ${group.count === 1 ? "inmueble" : "inmuebles"}`,
          })),
      },
    };
  }

  if (report.id === "report_aging") {
    const debt = total(rows, "debtTotal");
    const buckets = [
      ["0–30 días", "aging0To30"],
      ["31–60 días", "aging31To60"],
      ["61–90 días", "aging61To90"],
      ["Más de 90 días", "agingOver90"],
    ].map(([name, key]) => ({ name, amount: total(rows, key) }));
    return {
      kpis: [
        { label: "Deuda vencida", value: money(debt), hint: "Saldo tras pagos parciales" },
        { label: "Titulares / inmuebles", value: number(rows.length), hint: "Con saldo vencido" },
        { label: "0–30 días", value: money(buckets[0].amount), hint: "Deuda más reciente" },
        { label: "Más de 90 días", value: money(buckets[3].amount), hint: "Deuda más antigua" },
      ],
      chart: {
        title: "Deuda vencida por antigüedad",
        description: "Los tramos se calculan desde el vencimiento del recibo.",
        legend: [{ tone: "debt", label: "Saldo vencido" }],
        bars: buckets.map((bucket) => ({
          name: bucket.name,
          total: bucket.amount,
          parts: [{ tone: "debt", value: bucket.amount }],
          valueLabel: money(bucket.amount),
        })),
      },
    };
  }

  if (report.id === "report_monthly_collections") {
    const issued = total(rows, "issuedTotal");
    const paid = total(rows, "paidTotal");
    const rate = issued ? (paid / issued) * 100 : 0;
    return {
      kpis: [
        { label: "Emitido", value: money(issued), hint: "Últimos 12 meses" },
        { label: "Cobrado", value: money(paid), hint: "Según fecha real de pago" },
        {
          label: "Tasa sobre emisión",
          value: `${rate.toFixed(1)}%`,
          hint: "El cobro puede corresponder a recibos de otro periodo",
        },
        { label: "Meses", value: number(rows.length), hint: "Con emisión o cobro" },
      ],
      chart: {
        title: "Importes emitidos por mes",
        description:
          "La tabla muestra emisión y cobro por separado; los cobros se agrupan por fecha real de pago.",
        legend: [{ tone: "info", label: "Emitido (€)" }],
        bars: rows.map((row) => ({
          name: row.period,
          total: Number(row.issuedTotal) || 0,
          parts: [{ tone: "info", value: Number(row.issuedTotal) || 0 }],
          valueLabel: money(row.issuedTotal),
          metaLabel: `${money(row.paidTotal)} cobrados`,
        })),
      },
    };
  }

  if (report.id === "report_credits") {
    const credit = total(rows, "credit");
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      amount: total(group.rows, "credit"),
    }));
    return {
      kpis: [
        { label: "Saldo a favor", value: money(credit), hint: "Pagos aún no asignados" },
        {
          label: "Pagos con saldo",
          value: number(rows.length),
          hint: "Cobros pendientes de asignación",
        },
        { label: "Comunidades", value: number(groups.length), hint: "Con saldo visible" },
        {
          label: "Propietarios",
          value: number(new Set(rows.map((row) => row.ownerId)).size),
          hint: "Con crédito disponible",
        },
      ],
      chart: {
        title: "Saldo a favor por comunidad",
        description: "Los créditos se muestran aparte y no reducen la deuda pendiente.",
        legend: [{ tone: "info", label: "Saldo a favor" }],
        bars: groups.map((group) => ({
          name: group.name,
          total: group.amount,
          parts: [{ tone: "info", value: group.amount }],
          valueLabel: money(group.amount),
        })),
      },
    };
  }

  if (report.id === "report_services") {
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      amount: total(group.rows, "billAmount"),
      // El número de facturas se usa al dibujar cada barra: sin este dato el
      // gráfico lanzaba «group.rows is undefined».
      count: group.rows.length,
    }));
    const amount = total(rows, "billAmount");
    const consumption = total(rows, "totalConsumption");
    const providers = new Set(
      rows.map((row) => row.provider).filter((value) => value && value !== "—"),
    );
    return {
      kpis: [
        { label: "Importe facturado", value: money(amount), hint: "Suministros del periodo" },
        { label: "Facturas registradas", value: number(rows.length), hint: "Una fila por factura" },
        {
          label: "Consumo total",
          value: number(consumption),
          hint: "Unidades registradas en los contadores",
        },
        {
          label: "Proveedores",
          value: number(providers.size),
          hint: "Compañías con facturas registradas",
        },
      ],
      chart: {
        title: "Importe facturado por comunidad",
        description:
          "Compara el gasto en suministros de cada comunidad. Pasa el cursor por una barra para ver su detalle.",
        legend: [{ tone: "info", label: "Importe facturado" }],
        bars: groups
          .sort((a, b) => b.amount - a.amount)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.amount,
            parts: [{ tone: "info", value: group.amount }],
            valueLabel: money(group.amount),
            metaLabel: `${group.count} ${group.count === 1 ? "factura" : "facturas"}`,
          })),
      },
    };
  }

  if (report.id === "report_members") {
    const socios = rows.filter((row) => row.member === "Asociado");
    const communityOf = (row) => row.communityName || row.community || "Sin comunidad";
    const communityNames = [...new Set(rows.map(communityOf))];
    const groups = communityNames.map((name) => {
      const list = rows.filter((row) => communityOf(row) === name);
      return {
        name,
        socios: list.filter((row) => row.member === "Asociado").length,
        total: list.length,
      };
    });
    return {
      kpis: [
        { label: "Socios", value: number(socios.length), hint: "Figuran como asociados" },
        { label: "Propietarios", value: number(rows.length), hint: "Personas en el censo" },
        {
          label: "Comunidades",
          value: number(communityNames.length),
          hint: "Con censo visible",
        },
        {
          label: "Inmuebles",
          value: number(total(rows, "propertiesCount")),
          hint: "Unidades vinculadas",
        },
      ],
      chart: {
        title: "Socios por comunidad",
        description:
          "Cada barra muestra cuántos socios figuran en el censo de la comunidad. Pasa el cursor para ver el total de propietarios.",
        legend: [{ tone: "info", label: "Socios" }],
        bars: groups
          .filter((group) => group.socios > 0)
          .sort((a, b) => b.socios - a.socios)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.socios,
            parts: [{ tone: "info", value: group.socios }],
            valueLabel: number(group.socios),
            metaLabel: number(group.total) + " propietarios",
          })),
      },
    };
  }

  if (report.id === "report_communications") {
    const recipients = total(rows, "recipientCount");
    const reads = total(rows, "readCount");
    const receipts = total(rows, "receiptCount");
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      reads: total(group.rows, "readCount"),
      recipients: total(group.rows, "recipientCount"),
    }));
    return {
      kpis: [
        { label: "Publicaciones", value: number(rows.length), hint: "Distribuidas" },
        { label: "Destinatarios", value: number(recipients), hint: "Sumados por publicación" },
        {
          label: "Lectura",
          value: `${recipients ? ((reads / recipients) * 100).toFixed(1) : "0.0"}%`,
          hint: `${number(reads)} lecturas`,
        },
        {
          label: "Recepción confirmada",
          value: `${recipients ? ((receipts / recipients) * 100).toFixed(1) : "0.0"}%`,
          hint: `${number(receipts)} confirmaciones`,
        },
      ],
      chart: {
        title: "Lecturas por comunidad",
        description: "Compara lecturas registradas con el total de destinatarios.",
        legend: [{ tone: "info", label: "Lecturas" }],
        bars: groups
          .sort((a, b) => b.reads - a.reads)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.reads,
            parts: [{ tone: "info", value: group.reads }],
            valueLabel: number(group.reads),
            metaLabel: `${number(group.recipients)} destinatarios`,
          })),
      },
    };
  }

  if (report.id === "report_population") {
    const owners = total(rows, "owners");
    const ownerAccounts = total(rows, "ownersWithoutAccount");
    const activeTenants = total(rows, "activeTenants");
    const properties = total(rows, "properties");
    const occupied = total(rows, "occupiedProperties");
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      active: total(group.rows, "activeTenants"),
    }));
    return {
      kpis: [
        { label: "Comunidades", value: number(rows.length), hint: "Visibles en el informe" },
        {
          label: "Ocupación",
          value: `${properties ? ((occupied / properties) * 100).toFixed(1) : "0.0"}%`,
          hint: `${number(occupied)} de ${number(properties)} inmuebles`,
        },
        {
          label: "Propietarios",
          value: number(owners),
          hint: `${number(ownerAccounts)} sin cuenta`,
        },
        { label: "Contratos activos", value: number(activeTenants), hint: "A fecha de hoy" },
      ],
      chart: {
        title: "Contratos activos por comunidad",
        description: "Contratos cuya fecha de inicio y finalización incluyen la fecha actual.",
        legend: [{ tone: "info", label: "Contratos activos" }],
        bars: groups
          .sort((a, b) => b.active - a.active)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.active,
            parts: [{ tone: "info", value: group.active }],
            valueLabel: number(group.active),
          })),
      },
    };
  }

  if (report.id === "report_incidents") {
    const incidents = total(rows, "incidents");
    const open = total(rows, "open");
    const overdue = total(rows, "overdue");
    const samples = total(rows, "resolutionSamples");
    const resolutionHours = samples
      ? rows.reduce(
          (sum, row) =>
            sum + (Number(row.resolutionHours) || 0) * (Number(row.resolutionSamples) || 0),
          0,
        ) / samples
      : null;
    const groups = byCommunity(rows).map((group) => ({
      name: group.name,
      open: total(group.rows, "open"),
      incidents: total(group.rows, "incidents"),
    }));
    return {
      kpis: [
        { label: "Incidencias", value: number(incidents), hint: "En el periodo visible" },
        { label: "Abiertas", value: number(open), hint: "En gestión" },
        { label: "Vencidas", value: number(overdue), hint: "Abiertas fuera de plazo" },
        {
          label: "Resolución media",
          value: resolutionHours === null ? "—" : `${number(resolutionHours)} h`,
          hint: `${number(samples)} incidencias resueltas medidas`,
        },
      ],
      chart: {
        title: "Incidencias abiertas por comunidad",
        description: "Solo incluye las comunidades donde tienes permiso de gestión.",
        legend: [{ tone: "info", label: "Abiertas" }],
        bars: groups
          .sort((a, b) => b.open - a.open)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.open,
            parts: [{ tone: "info", value: group.open }],
            valueLabel: number(group.open),
            metaLabel: `${number(group.incidents)} incidencias`,
          })),
      },
    };
  }

  if (report.id === "report_audit_activity") {
    const groups = [...new Set(rows.map((row) => row.action))].map((action) => ({
      name: action,
      events: total(
        rows.filter((row) => row.action === action),
        "events",
      ),
    }));
    return {
      kpis: [
        { label: "Eventos", value: number(total(rows, "events")), hint: "En los grupos visibles" },
        {
          label: "Actores distintos",
          value: number(total(rows, "actors")),
          hint: "Suma por grupo",
        },
        { label: "Acciones", value: number(groups.length), hint: "Tipos de actividad" },
        {
          label: "Periodos",
          value: number(new Set(rows.map((row) => row.period)).size),
          hint: "Meses incluidos",
        },
      ],
      chart: {
        title: "Eventos por acción",
        description: "Tendencia agregada; no muestra identificadores ni datos de los eventos.",
        legend: [{ tone: "info", label: "Eventos" }],
        bars: groups
          .sort((a, b) => b.events - a.events)
          .slice(0, 8)
          .map((group) => ({
            name: group.name,
            total: group.events,
            parts: [{ tone: "info", value: group.events }],
            valueLabel: number(group.events),
          })),
      },
    };
  }

  const averageRate = rows.length
    ? rows.reduce((sum, row) => sum + (Number(row.collectionRate) || 0), 0) / rows.length
    : 0;
  return {
    kpis: [
      { label: "Comunidades", value: number(rows.length), hint: "Con datos consolidados" },
      {
        label: "Inmuebles",
        value: number(total(rows, "propertiesCount")),
        hint: "Unidades en las comunidades",
      },
      { label: "Total emitido", value: money(total(rows, "totalIssued")), hint: "Cuotas giradas" },
      {
        label: "Tasa media de cobro",
        value: `${averageRate.toFixed(1)}%`,
        hint: rateTone(averageRate),
      },
    ],
    chart: {
      title: "Tasa de cobro por comunidad",
      description:
        "Cada barra muestra el porcentaje del importe emitido que ya está cobrado. El 100% significa que no queda deuda.",
      legend: [{ tone: "rate", label: "Tasa de cobro" }],
      max: 100,
      keepZero: true,
      bars: rows
        .slice()
        .sort((a, b) => (Number(b.collectionRate) || 0) - (Number(a.collectionRate) || 0))
        .slice(0, 8)
        .map((row) => ({
          name: row.communityName,
          total: Number(row.collectionRate) || 0,
          parts: [{ tone: "rate", value: Number(row.collectionRate) || 0 }],
          valueLabel: `${(Number(row.collectionRate) || 0).toFixed(1)}%`,
          metaLabel: `${money(row.totalIssued)} emitidos`,
        })),
    },
  };
}

function kpiCard({ label, value, hint }) {
  const card = document.createElement("article");
  card.className = "reports-kpi";
  const labelEl = document.createElement("span");
  labelEl.className = "reports-kpi-label";
  labelEl.textContent = label;
  const valueEl = document.createElement("strong");
  valueEl.className = "reports-kpi-value";
  valueEl.textContent = value;
  const hintEl = document.createElement("span");
  hintEl.className = "reports-kpi-hint";
  hintEl.textContent = hint;
  card.append(labelEl, valueEl, hintEl);
  return card;
}

function chartPanel(chart) {
  const panel = document.createElement("section");
  panel.className = "reports-chart";
  const head = document.createElement("div");
  head.className = "reports-chart-head";
  const titleWrap = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = chart.title;
  const description = document.createElement("p");
  description.textContent = chart.description;
  titleWrap.append(title, description);
  head.append(titleWrap);
  if (chart.legend?.length) {
    const legend = document.createElement("div");
    legend.className = "reports-chart-legend";
    chart.legend.forEach((item) => {
      const chip = document.createElement("span");
      const dot = document.createElement("span");
      dot.className = `reports-legend-dot reports-legend-dot--${item.tone}`;
      dot.setAttribute("aria-hidden", "true");
      chip.append(dot, document.createTextNode(item.label));
      legend.append(chip);
    });
    head.append(legend);
  }
  panel.append(head);

  const bars = chart.keepZero ? chart.bars : chart.bars.filter((bar) => bar.total > 0);
  if (!bars.length) {
    const empty = document.createElement("p");
    empty.className = "reports-chart-empty";
    empty.textContent =
      "Todavía no hay datos suficientes para dibujar la gráfica. Cuando existan registros aparecerán aquí.";
    panel.append(empty);
    return panel;
  }

  const max = chart.max || Math.max(...bars.map((bar) => bar.total), 1);
  const list = document.createElement("div");
  list.className = "reports-bars";
  bars.forEach((bar) => {
    const row = document.createElement("div");
    row.className = "reports-bar-row";
    row.title = `${bar.name}: ${bar.valueLabel}${bar.metaLabel ? ` · ${bar.metaLabel}` : ""}`;

    const name = document.createElement("span");
    name.className = "reports-bar-name";
    name.textContent = bar.name;

    const track = document.createElement("div");
    track.className = "reports-bar-track";
    const stack = document.createElement("div");
    stack.className = "reports-bar-stack";
    stack.style.width = bar.total > 0 ? `${Math.max((bar.total / max) * 100, 2)}%` : "0%";
    bar.parts.forEach((part) => {
      if (!(part.value > 0) || !(bar.total > 0)) return;
      const fill = document.createElement("span");
      fill.className = `reports-bar-fill reports-bar-fill--${part.tone}`;
      fill.style.width = `${(part.value / bar.total) * 100}%`;
      stack.append(fill);
    });
    track.append(stack);

    const value = document.createElement("span");
    value.className = "reports-bar-value";
    value.textContent = bar.valueLabel;
    if (bar.metaLabel) {
      const meta = document.createElement("small");
      meta.textContent = bar.metaLabel;
      value.append(meta);
    }

    row.append(name, track, value);
    list.append(row);
  });
  panel.append(list);
  return panel;
}

function paintInsights(container, report) {
  container.replaceChildren();
  if (loadingRows) {
    const loading = document.createElement("p");
    loading.className = "reports-insights-status";
    loading.textContent = "Cargando datos del informe…";
    container.append(loading);
    return;
  }
  if (reportError) {
    const error = document.createElement("div");
    error.className = "reports-insights-error";
    const message = document.createElement("p");
    message.textContent = `No se pudieron cargar los datos: ${reportError}`;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "secondary-button";
    retry.textContent = "Reintentar";
    retry.addEventListener("click", () =>
      fetchReportRows(report.id, selectedCommunityId, selectedPeriod),
    );
    error.append(message, retry);
    container.append(error);
    return;
  }
  const insights = buildInsights(report, cachedRows);
  const kpis = document.createElement("div");
  kpis.className = "reports-kpis";
  insights.kpis.forEach((kpi) => kpis.append(kpiCard(kpi)));
  container.append(kpis);
  if (insights.chart) container.append(chartPanel(insights.chart));
}

/**
 * Carga las filas del informe activo desde el endpoint de preview del servidor.
 * Actualiza la tabla y los indicadores al completar.
 */
async function fetchReportRows(reportId, communityId, period) {
  const requestId = ++reportRequest,
    userId = state.currentUserId;
  loadingRows = true;
  reportError = "";
  const loadingStatus = document.querySelector("#report-load-status");
  if (loadingStatus) loadingStatus.textContent = "";
  cachedRows = [];
  if (dataTableInstance) dataTableInstance.refresh();
  insightsPainter?.();

  try {
    const params = new URLSearchParams({ limit: "500" });
    if (communityId) params.set("communityId", communityId);
    if (period) params.set("period", period);
    const res = await fetch(`/api/export/${encodeURIComponent(reportId)}/preview?${params}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Error ${res.status}`);
    }
    const payload = await res.json();
    if (requestId !== reportRequest || state.currentUserId !== userId) return;
    cachedRows = Array.isArray(payload.rows) ? payload.rows : [];
  } catch (err) {
    if (requestId !== reportRequest || state.currentUserId !== userId) return;
    reportError = err.message;
    cachedRows = [];
    console.warn("[informes] No se pudieron cargar los datos del informe:", err.message);
  } finally {
    if (requestId !== reportRequest || state.currentUserId !== userId) return;
    loadingRows = false;
    if (dataTableInstance) dataTableInstance.refresh();
    insightsPainter?.();
  }
}

/** Imprime el informe activo completo: cabecera, KPIs, gráfica y todas las filas. */
async function downloadCompletePackage(button) {
  const user = getCurrentUser();
  const scope = selectedCommunityId ? "community" : "platform";
  if (!selectedCommunityId && user?.rol !== "super_admin") {
    toast("Elegí una comunidad para descargar su paquete completo.");
    return;
  }
  const communityName = selectedCommunityId
    ? state.communities?.find((community) => community.id === selectedCommunityId)?.name ||
      "la comunidad seleccionada"
    : "toda la plataforma";
  if (
    !window.confirm(
      `Se generará un ZIP con los datos autorizados de ${communityName}. Puede contener datos personales y financieros confidenciales. ¿Continuar?`,
    )
  )
    return;

  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Generando paquete…";
  try {
    const response = await fetch("/api/export/package", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, communityId: selectedCommunityId }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || "No se pudo generar el paquete completo.");
    }
    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || "paquete-completo.zip";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Paquete completo descargado.");
  } catch (error) {
    toast(error.message || "No se pudo generar el paquete completo.");
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function printActiveReport(report) {
  if (!report || !canExportReport(report)) return;
  const sheet = document.createElement("div");
  sheet.className = "reports-print-sheet";

  const header = document.createElement("header");
  header.className = "reports-print-header";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "INFORMES Y ANALÍTICA";
  const title = document.createElement("h1");
  title.textContent = report.title;
  const meta = document.createElement("p");
  meta.className = "reports-print-meta";
  const communityName = selectedCommunityId
    ? state.communities?.find((community) => community.id === selectedCommunityId)?.name ||
      "Comunidad seleccionada"
    : "Todas las comunidades";
  const user = getCurrentUser();
  meta.textContent =
    communityName +
    " · " +
    cachedRows.length +
    (cachedRows.length === 1 ? " registro" : " registros") +
    " · Generado el " +
    new Date().toLocaleString("es-ES") +
    (user ? " por " + (user.nombre || user.usuario || "usuario") : "");
  header.append(eyebrow, title, meta);
  sheet.append(header);

  if (insightsElement) {
    const snapshot = insightsElement.cloneNode(true);
    snapshot.classList.add("reports-print-insights");
    sheet.append(snapshot);
  }

  const visibleKeys = dataTableInstance?.getExportState()?.columns;
  const columns = (visibleKeys?.length ? visibleKeys : report.columns.map((col) => col.key))
    .map((key) => report.columns.find((col) => col.key === key))
    .filter(Boolean);
  if (cachedRows.length && columns.length) {
    const table = document.createElement("table");
    table.className = "reports-print-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    columns.forEach((column) => {
      const th = document.createElement("th");
      th.textContent = column.label;
      headRow.append(th);
    });
    thead.append(headRow);
    const tbody = document.createElement("tbody");
    cachedRows.forEach((row) => {
      const tr = document.createElement("tr");
      columns.forEach((column) => {
        const td = document.createElement("td");
        // Nombre y dirección se imprimen sin partirse en dos líneas.
        td.className = `reports-print-cell-${column.key}`;
        const value = column.value(row);
        td.textContent = value === null || value === undefined ? "" : String(value);
        tr.append(td);
      });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    sheet.append(table);
  } else if (!cachedRows.length) {
    const empty = document.createElement("p");
    empty.className = "reports-print-empty";
    empty.textContent = "Sin datos para este informe.";
    sheet.append(empty);
  }

  document.body.append(sheet);
  document.body.classList.add("printing-report");
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.body.classList.remove("printing-report");
    sheet.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup, { once: true });
  window.print();
  setTimeout(cleanup, 60000);
}

function canExportReport(report) {
  return hasPermission("export:read") && hasPermission(report.exportPermission || "reports:export");
}

export function renderInformesPage() {
  const root = document.querySelector("#informes-page");
  if (!root) return;

  const availableReports = REPORTS.filter((report) => {
    const permission = report.readPermission || "reports:read";
    return (
      hasPermission(permission) ||
      (state.communities || []).some((community) => hasPermission(permission, community.id))
    );
  });
  if (!availableReports.length) {
    root.innerHTML = `<div class="empty-state"><h2>Acceso restringido</h2><p>No tienes permiso para consultar informes.</p></div>`;
    return;
  }
  if (activeReportIndex >= availableReports.length) activeReportIndex = 0;

  root.replaceChildren();
  cachedRows = [];
  loadingRows = true;
  reportError = "";
  dataTableInstance = null;

  // 1. Cabecera
  const heading = document.createElement("div");
  heading.className = "page-heading";
  heading.innerHTML = `
    <div>
      <p class="eyebrow">INFORMES Y ANALÍTICA</p>
      <div class="page-title-row">
        <span class="page-title-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="20" x2="18" y2="10" />
            <line x1="12" y1="20" x2="12" y2="4" />
            <line x1="6" y1="20" x2="6" y2="14" />
          </svg>
        </span>
        <h1 class="page-title">Informes y Estadísticas</h1>
      </div>
      <p class="page-subtitle">Resúmenes claros de la situación financiera, la morosidad, los suministros y las diferencias entre comunidades.</p>
    </div>
  `;
  root.appendChild(heading);

  // 2. Tabs de selección de informe
  const tabWrap = document.createElement("div");
  tabWrap.className = "reports-tab-bar";
  tabWrap.setAttribute("role", "tablist");
  tabWrap.setAttribute("aria-label", "Informes disponibles");

  availableReports.forEach((rep, idx) => {
    const tabBtn = document.createElement("button");
    tabBtn.type = "button";
    tabBtn.className = `reports-tab-btn ${idx === activeReportIndex ? "active" : ""}`;
    tabBtn.setAttribute("role", "tab");
    tabBtn.setAttribute("aria-selected", String(idx === activeReportIndex));
    tabBtn.textContent = rep.title;
    tabBtn.addEventListener("click", () => {
      activeReportIndex = idx;
      selectedCommunityId = "";
      selectedPeriod = "";
      renderInformesPage();
    });
    tabWrap.appendChild(tabBtn);
  });
  root.appendChild(tabWrap);

  const report = availableReports[activeReportIndex];

  // 3. Barra de filtros y herramientas
  const toolbar = document.createElement("div");
  toolbar.className = "reports-toolbar";

  // Filtro de comunidad (no aplica al informe de comparativa, que siempre es global)
  if (!["report_comparison", "report_audit_activity"].includes(report.id)) {
    const commWrap = document.createElement("label");
    commWrap.className = "reports-filter-label";
    commWrap.innerHTML = `<span>Comunidad:</span>`;

    const commSelect = document.createElement("select");
    commSelect.className = "filter-select";
    commSelect.add(new Option("Todas las comunidades", ""));
    const permission = report.readPermission || "reports:read";
    (state.communities || [])
      .filter((community) => hasPermission(permission, community.id))
      .forEach((community) => {
        commSelect.add(new Option(community.name, community.id));
      });
    commSelect.value = selectedCommunityId;
    commSelect.addEventListener("change", () => {
      selectedCommunityId = commSelect.value;
      fetchReportRows(report.id, selectedCommunityId, selectedPeriod);
    });
    commWrap.appendChild(commSelect);
    toolbar.appendChild(commWrap);
  }

  if (
    [
      "report_communications",
      "report_population",
      "report_incidents",
      "report_audit_activity",
    ].includes(report.id)
  ) {
    const periodWrap = document.createElement("label");
    periodWrap.className = "reports-filter-label";
    periodWrap.innerHTML = `<span>Periodo:</span>`;
    const periodInput = document.createElement("input");
    periodInput.type = "month";
    periodInput.className = "filter-select";
    periodInput.value = selectedPeriod;
    periodInput.addEventListener("change", () => {
      selectedPeriod = periodInput.value;
      fetchReportRows(report.id, selectedCommunityId, selectedPeriod);
    });
    periodWrap.appendChild(periodInput);
    toolbar.appendChild(periodWrap);
  }

  // Buscador de texto
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "table-search-input";
  searchInput.placeholder = "Buscar en el informe…";
  toolbar.appendChild(searchInput);

  // Botón de exportación
  const exportPermission = report.exportPermission || "reports:export";
  const exportBtn = createExportDropdown({
    tableId: report.id,
    permission: exportPermission,
    getView: () => dataTableInstance?.getExportState(),
    getFilters: () =>
      Object.fromEntries(
        [
          ["communityId", selectedCommunityId],
          ["period", selectedPeriod],
          ["action", ""],
        ].filter(([key, value]) => REPORT_FILTERS[report.id]?.includes(key) && value),
      ),
  });

  const printBtn = document.createElement("button");
  printBtn.type = "button";
  printBtn.className = "secondary-button reports-print-btn";
  printBtn.title = "Imprimir el informe completo: encabezado, gráfica y todos los detalles.";
  printBtn.setAttribute("aria-label", "Imprimir informe completo");
  printBtn.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />' +
    '<rect x="6" y="14" width="12" height="8" /></svg>';
  printBtn.addEventListener("click", () => printActiveReport(report));
  if (canExportReport(report)) toolbar.appendChild(printBtn);

  if (hasPermission("export:read")) {
    const packageBtn = document.createElement("button");
    packageBtn.type = "button";
    packageBtn.className = "secondary-button reports-package-btn";
    packageBtn.textContent = "Paquete completo";
    packageBtn.title =
      "Descarga un ZIP con todos los datos autorizados de la comunidad o de la plataforma.";
    packageBtn.addEventListener("click", () => downloadCompletePackage(packageBtn));
    toolbar.appendChild(packageBtn);
  }

  if (hasPermission("reports:read") && hasPermission("export:read")) {
    const builderBtn = document.createElement("button");
    builderBtn.type = "button";
    builderBtn.className = "icon-action-btn btn-save btn-lg";
    builderBtn.setAttribute("aria-label", "Constructor de informes");
    builderBtn.setAttribute("title", "Constructor de informes");
    builderBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>';
    builderBtn.addEventListener("click", () => {
      void openCustomReportsBuilder(root).catch((error) =>
        toast(`No se pudo abrir el constructor: ${error.message}`),
      );
    });
    toolbar.appendChild(builderBtn);
  }

  root.appendChild(toolbar);

  // 4. Guía en lenguaje claro + detalle de cálculo
  const guide = document.createElement("section");
  guide.className = "reports-guide";
  guide.innerHTML = `
    <div class="reports-guide-copy">
      <h2>¿Qué muestra este informe?</h2>
      <p class="reports-guide-lead"></p>
      <ul class="reports-guide-tips"></ul>
      <details class="reports-guide-more">
        <summary>Cómo se calcula y de dónde salen los datos</summary>
        <p><strong>Fórmula:</strong> <span data-guide="formula"></span></p>
        <p><strong>Unidades:</strong> <span data-guide="units"></span></p>
        <p><strong>Fuente:</strong> <span data-guide="source"></span></p>
        <p><strong>Consulta realizada por:</strong> <span data-guide="user"></span></p>
      </details>
    </div>
  `;
  guide.querySelector(".reports-guide-lead").textContent = report.description;
  const tips = guide.querySelector(".reports-guide-tips");
  report.tips.forEach((tip) => {
    const item = document.createElement("li");
    item.textContent = tip;
    tips.append(item);
  });
  guide.querySelector('[data-guide="formula"]').textContent = report.formulas;
  guide.querySelector('[data-guide="units"]').textContent = report.units;
  guide.querySelector('[data-guide="source"]').textContent = report.source;
  const user = getCurrentUser();
  guide.querySelector('[data-guide="user"]').textContent =
    `${user?.nombre || user?.usuario || "Usuario"} (${user?.rol || "—"})`;
  root.appendChild(guide);

  const loadStatus = document.createElement("p");
  loadStatus.id = "report-load-status";
  loadStatus.className = "reports-status";
  loadStatus.setAttribute("role", "status");
  root.append(loadStatus);

  // 5. Indicadores y gráfica
  const insights = document.createElement("div");
  insights.className = "reports-insights";
  root.appendChild(insights);
  insightsElement = insights;
  insightsPainter = () => paintInsights(insights, report);

  // 6. Contenedor de la tabla (detalle completo)
  const tableHeading = document.createElement("div");
  tableHeading.className = "reports-table-heading";
  tableHeading.innerHTML = `
    <div>
      <h2>Detalle completo</h2>
      <p>Consulta, ordena, agrupa y exporta todas las filas del informe.</p>
    </div>
  `;
  root.appendChild(tableHeading);

  const tableContainer = document.createElement("div");
  tableContainer.className = "reports-table-mount";
  root.appendChild(tableContainer);

  dataTableInstance = createDataTable({
    mount: tableContainer,
    storageKey: `informe-${report.id}`,
    columns: report.columns,
    getRows: () => (loadingRows ? [] : cachedRows),
    searchInput,
    entitySingular: "registro",
    entityPlural: "registros",
    emptyTitle: "Sin datos para este informe",
    emptyText: "Ajusta los filtros o verifica que existan datos registrados.",
  });

  dataTableInstance.setExportControl(exportBtn);

  // Carga inicial de datos desde el servidor
  insightsPainter();
  fetchReportRows(report.id, selectedCommunityId, selectedPeriod);
}
