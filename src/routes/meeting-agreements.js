import { Router } from "express";
import {
  addMinuteCorrection,
  createAgreement,
  listAgreements,
  listMeetingAgreements,
  readAgreement,
  updateAgreement,
} from "../meeting-agreements.js";

const router = Router();
const route =
  (handler, status = 200) =>
  (req, res, next) => {
    try {
      res.status(status).json(handler(req));
    } catch (error) {
      if (error.status) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  };

router.get(
  "/agreements",
  route((req) => listAgreements(req.user, req.query)),
);
router.get(
  "/agreements/:agreementId",
  route((req) => readAgreement(req.user, req.params.agreementId)),
);
router.patch("/agreements/:agreementId", route(updateAgreement));
router.post("/agreements/:agreementId/minute-corrections", route(addMinuteCorrection, 201));
router.get(
  "/posts/:postId/agreements",
  route((req) => listMeetingAgreements(req.user, req.params.postId, req.query)),
);
router.post("/posts/:postId/agreements", route(createAgreement, 201));

export default router;
