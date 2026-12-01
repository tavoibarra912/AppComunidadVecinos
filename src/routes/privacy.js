import { Router } from "express";
import { requireSession } from "../security.js";
import {
  acceptanceStatus,
  acceptNotice,
  currentNotice,
  listNoticeVersions,
  noticeVersion,
} from "../privacy-notice.js";

const router = Router();
const fail = (res, error, next) => {
  if (error.status) return res.status(error.status).json({ error: error.message });
  next(error);
};

// El aviso debe poder leerse antes de crear la cuenta: estas dos rutas son
// públicas y solo devuelven textos ya publicados, sin datos de nadie.
router.get("/notices", (_req, res) => {
  const current = currentNotice();
  res.json({
    current: current?.version || null,
    currentPublishedAt: current?.publishedAt || "",
    notices: listNoticeVersions(),
  });
});
router.get("/notices/:version", (req, res) => {
  const notice = noticeVersion(req.params.version);
  if (!notice) return res.status(404).json({ error: "Versión del aviso no encontrada." });
  res.json({ notice });
});

// Aceptación y estado exigen sesión: se vinculan a la cuenta, no al navegador.
router.get("/status", requireSession, (req, res, next) => {
  try {
    res.json(acceptanceStatus(req.user));
  } catch (error) {
    fail(res, error, next);
  }
});
router.post("/accept", requireSession, (req, res, next) => {
  try {
    res.json({
      acceptance: acceptNotice({ user: req.user, version: req.body?.version, req }),
      status: acceptanceStatus(req.user),
    });
  } catch (error) {
    fail(res, error, next);
  }
});

export default router;
