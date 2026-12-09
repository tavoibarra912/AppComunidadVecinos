import { Router } from "express";
import multer from "multer";
import {
  canInvite,
  createInvitation,
  deleteInvitation,
  listInvitations,
  resendInvitation,
  revokeInvitation,
  suggestUsername,
} from "../invitations.js";
import { createImportPreview, confirmImport, importReport } from "../invitation-import.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

const TEMPLATE_HEADERS = [
  ["perfil", 16],
  ["nombre", 18],
  ["apellido", 22],
  ["tipo_documento", 16],
  ["documento", 16],
  ["email", 30],
  ["telefono", 16],
  ["direccion", 30],
  ["localidad", 18],
  ["provincia", 18],
  ["codigo_postal", 14],
  ["comunidad", 26],
  ["inmueble", 20],
  ["canal", 18],
  ["contrato_inicio", 16],
  ["contrato_fin", 16],
];

function requireInvite(req, res, next) {
  if (!canInvite(req.user))
    return res.status(403).json({ error: "No tienes permiso para invitar propietarios o inquilinos." });
  next();
}

function sendError(next, res, error) {
  if (error?.status) return res.status(error.status).json({ error: error.message });
  if (error?.code === "LIMIT_FILE_SIZE")
    return res.status(400).json({ error: "El archivo no puede superar los 5 MB." });
  if (error instanceof multer.MulterError)
    return res.status(400).json({ error: "No se pudo leer el archivo adjunto." });
  return next(error);
}

function receiveFile(req, res, next) {
  upload.single("archivo")(req, res, (error) => {
    if (error) return sendError(next, res, error);
    next();
  });
}

router.use(requireInvite);

router.get("/username", (req, res) => {
  res.json({
    usuario: suggestUsername({
      email: req.query.email,
      nombre: req.query.nombre,
      apellido: req.query.apellido,
    }),
  });
});

router.get("/import/template", async (_req, res, next) => {
  try {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "App Comunidad Vecinos";
    const sheet = workbook.addWorksheet("Invitaciones");
    sheet.addRow(TEMPLATE_HEADERS.map(([header]) => header));
    sheet.addRow([
      "propietario",
      "Ana",
      "García López",
      "DNI",
      "12345678Z",
      "ana@example.com",
      "600123456",
      "Calle Mayor 1",
      "Madrid",
      "Madrid",
      "28001",
      "Comunidad Ejemplo",
      "Piso 1A",
      "email",
      "",
      "",
    ]);
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = "A1:P1";
    sheet.eachRow((row) => row.alignment = { vertical: "top" });
    TEMPLATE_HEADERS.forEach(([, width], index) => {
      sheet.getColumn(index + 1).width = width;
    });
    // La columna del tipo de documento ofrece las tres opciones válidas.
    sheet.dataValidations.add("D2:D501", {
      type: "list",
      allowBlank: false,
      formulae: ['"DNI,NIE,CIF"'],
      showErrorMessage: true,
      errorTitle: "Tipo de documento",
      error: "Elegí DNI, NIE o CIF.",
    });
    const help = workbook.addWorksheet("Instrucciones");
    for (const line of [
      ["Plantilla de invitaciones"],
      [""],
      ["Una fila por persona. Máximo 500 filas y 5 MB por archivo."],
      [""],
      ["Obligatorios: nombre, apellido, tipo_documento, documento, email, teléfono, dirección, inmueble y canal."],
      ["tipo_documento: DNI, NIE o CIF. El documento debe superar el dígito de control oficial."],
      ["Localidad, provincia y código postal son opcionales."],
      ["Propietario: el documento (DNI/NIE/CIF) es obligatorio y agrupa la ficha aunque tenga inmuebles en varias comunidades."],
      ["Inquilino: documento e inmueble son obligatorios. Un inquilino no puede figurar en dos inmuebles."],
      ["La comunidad es opcional si el inmueble no se repite; sirve para desambiguar."],
      ["canal: email, sms o whatsapp. Solo se aceptan los canales habilitados en el proveedor; el email es obligatorio."],
      ["Un mismo documento puede aparecer como propietario e inquilino: se vincula a una sola cuenta."],
      ["No incluyas contraseñas: la persona define la suya al activar la cuenta."],
      ["Descarga la plantilla, reemplaza el ejemplo y verifica la vista previa antes de confirmar."],
      [""],
      ["Los datos personales de este archivo se usan solo para crear las invitaciones."],
    ])
      help.addRow(line);
    help.getColumn(1).width = 100;
    help.getRow(1).font = { bold: true };
    res.set(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.set("Content-Disposition", 'attachment; filename="plantilla-invitaciones.xlsx"');
    res.send(Buffer.from(await workbook.xlsx.writeBuffer()));
  } catch (error) {
    next(error);
  }
});

router.post("/bulk/preview", receiveFile, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Adjuntá un archivo CSV o XLSX." });
    res.json(
      await createImportPreview({
        actor: req.user,
        buffer: req.file.buffer,
        filename: req.file.originalname,
        req,
      }),
    );
  } catch (error) {
    sendError(next, res, error);
  }
});

router.post("/bulk/commit", async (req, res, next) => {
  try {
    res.json(
      await confirmImport({
        actor: req.user,
        batchId: req.body?.batchId,
        req,
      }),
    );
  } catch (error) {
    sendError(next, res, error);
  }
});

router.get("/bulk/:id/report", (req, res, next) => {
  try {
    const report = importReport({ actor: req.user, batchId: req.params.id });
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${report.filename}"`);
    res.send(report.csv);
  } catch (error) {
    sendError(next, res, error);
  }
});

router.get("/", (req, res, next) => {
  try {
    res.json(listInvitations({ actor: req.user, query: req.query }));
  } catch (error) {
    sendError(next, res, error);
  }
});

router.post("/", (req, res, next) => {
  try {
    res.status(201).json(createInvitation({ actor: req.user, data: req.body || {}, req }));
  } catch (error) {
    sendError(next, res, error);
  }
});

router.post("/:id/resend", (req, res, next) => {
  try {
    res.json(resendInvitation({ actor: req.user, id: req.params.id, data: req.body || {}, req }));
  } catch (error) {
    sendError(next, res, error);
  }
});

router.post("/:id/revoke", (req, res, next) => {
  try {
    res.json(revokeInvitation({ actor: req.user, id: req.params.id, req }));
  } catch (error) {
    sendError(next, res, error);
  }
});

router.delete("/:id", (req, res, next) => {
  try {
    res.json(deleteInvitation({ actor: req.user, id: req.params.id, req }));
  } catch (error) {
    sendError(next, res, error);
  }
});

export default router;
