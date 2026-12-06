import { allowed } from "./security.js";
import { audit, canModerate, postById, problem } from "./communication-store.js";
import { meetingNoticeDistribution, meetingNoticeSnapshot } from "./meeting-notice.js";
import { meetingNoticePdf } from "./meeting-notice-pdf.js";

export function registerMeetingNoticeRoutes(router, { route, find }) {
  function publishedNotice(post) {
    const snapshot = post.distributed && meetingNoticeSnapshot(post);
    if (!snapshot) throw problem("Convocatoria formal publicada no encontrada.", 404);
    return snapshot;
  }
  router.get(
    "/posts/:id/meeting-notice.pdf",
    route(async (req, res) => {
      const post = find(req);
      const pdf = await meetingNoticePdf(publishedNotice(post));
      res
        .set({
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="convocatoria-junta.pdf"',
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        })
        .send(pdf);
    }),
  );
  router.get(
    "/posts/:id/meeting-notice/distribution",
    route((req, res) => {
      const post = find(req, true);
      if (!allowed(req.user, "comm:publicar", post.communityId))
        throw problem("Publicación no encontrada o sin acceso.", 404);
      res
        .set("Cache-Control", "private, no-store")
        .json(meetingNoticeDistribution(post, publishedNotice(post)));
    }),
  );
  // Se da de baja una convocatoria distribuida cancelándola, no eliminando
  // su histórico. Las demás publicaciones siguen en su manejador habitual.
  router.delete("/posts/:id", (req, res, next) => {
    try {
      if (!postById(req.params.id)?.meeting?.notice) return next();
      const post = find(req);
      if (
        post.distributed &&
        post.meeting?.notice &&
        (post.createdBy === req.user.id ||
          canModerate(req.user, post.communityId) ||
          allowed(req.user, "comm:eliminar", post.communityId))
      ) {
        audit(post.id, req.user.id, "meeting-notice-delete-blocked");
        return res
          .status(409)
          .json({ error: "Cancela la convocatoria publicada para conservar su historial." });
      }
      return next();
    } catch (error) {
      return error.status ? res.status(error.status).json({ error: error.message }) : next(error);
    }
  });
}
