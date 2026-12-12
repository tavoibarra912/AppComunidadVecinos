import { Router } from "express";
import crypto from "node:crypto";
import path from "node:path";
import multer from "multer";
import { db } from "../db.js";
import { recordAudit } from "../audit.js";
import {
  readMeetingAttendance,
  saveMeetingAttendance,
  saveMeetingQuorum,
} from "../meeting-attendance.js";
import { documentLimits, allowedDocumentLabels, detectContentType } from "../document-policy.js";
import {
  editMinutesVersion,
  finalizeUploadedMinutes,
  generateMinutesVersion,
  listMinutesVersions,
  minutesFileInScope,
  publishMinutesVersion,
  readMinutesVersion,
} from "../meeting-minutes.js";
import { policyData, allowed } from "../security.js";
import { textosActuales, aplicarPlantilla, nombrePlataforma } from "../textos-envio.js";
import { explicitLegalRegime, legalConfigOf } from "../legal-config.js";
import {
  allPosts,
  postById,
  superAdmin,
  canPublish,
  canModerate,
  resolveAudience,
  canRead,
  phase,
  attendanceOpen,
  meetingDeletionBlock,
  audit,
  getPreferences,
  consentSnapshot,
  recordConsentChange,
  consentHistory,
  queue,
  materialize,
  mayVote,
  summary,
  detail,
  problem,
  transaction,
  safeRecipient,
} from "../communication-store.js";
import {
  castCommunicationBallot,
  grantMeetingProxy,
  managesMeetingVote,
  meetingVoteDetails,
  revokeMeetingProxy,
  updateProxyPolicy,
} from "../meeting-votes.js";
import { validatePost } from "../communication-validation.js";
import { registerMeetingNoticeRoutes } from "../meeting-notice-routes.js";
import meetingAgreementsRouter from "./meeting-agreements.js";
import meetingElectionsRouter from "./meeting-elections.js";
import {
  providers,
  saveProviders,
  emailAddress,
  phoneNumber,
  sendMessage,
} from "../delivery-providers.js";

const router = Router();
const route = (fn) => (req, res, next) =>
  Promise.resolve()
    .then(() => fn(req, res))
    .catch((error) =>
      error.status ? res.status(error.status).json({ error: error.message }) : next(error),
    );
const adminOnly = (req) => {
  if (!allowed(req.user, "admin:providers", "", policyData()))
    throw problem("No tienes permiso para configurar los proveedores de comunicación.", 403);
};
router.use(meetingElectionsRouter(route));

function find(req, manage = false) {
  materialize();
  const post = postById(req.params.id);
  if (!post || !(manage ? canPublish(req.user, post.communityId) : canRead(req.user, post)))
    throw problem("Publicación no encontrada o sin acceso.", 404);
  return post;
}
const mutable = (post) => {
  if (["draft", "scheduled", "cancelled", "archived"].includes(phase(post)))
    throw problem("Esta publicación no admite nuevas respuestas.", 409);
};

router.get(
  "/providers",
  route((req, res) => {
    adminOnly(req);
    res.json(providers());
  }),
);
router.put(
  "/providers",
  route((req, res) => {
    adminOnly(req);
    const result = saveProviders(req.body);
    audit("providers", req.user.id, "providers-updated");
    res.json(result);
  }),
);
const testTimes = new Map();
router.post(
  "/providers/test",
  route(async (req, res) => {
    adminOnly(req);
    const { channel, to } = req.body || {};
    if (!["email", "sms", "whatsapp"].includes(channel)) throw problem("Canal no válido.");
    if (Date.now() - (testTimes.get(req.user.id) || 0) < 10000)
      throw problem("Espera 10 segundos antes de enviar otra prueba.", 429);
    testTimes.set(req.user.id, Date.now());
    try {
      await sendMessage(
        channel,
        to,
        aplicarPlantilla(textosActuales().pruebaTexto, { plataforma: nombrePlataforma() }),
      );
      audit("providers", req.user.id, `test-${channel}-accepted`);
      res.json({
        message:
          "El proveedor aceptó el mensaje de prueba. Revisa el destino; no implica confirmación de entrega.",
      });
    } catch (error) {
      throw problem(
        error.status
          ? error.message
          : "No se pudo enviar la prueba. Revisa el proveedor, las credenciales y la conexión.",
        502,
      );
    }
  }),
);
router.get(
  "/preferences",
  route((req, res) =>
    res.json({ ...getPreferences(req.user), history: consentHistory(req.user.id) }),
  ),
);
router.put(
  "/preferences",
  route((req, res) => {
    const b = req.body || {};
    const previous = getPreferences(req.user);
    const p = {
      email: typeof b.email === "string" ? b.email.trim() : "",
      phone: typeof b.phone === "string" ? b.phone.trim() : "",
      emailEnabled: b.emailEnabled === true,
      smsEnabled: b.smsEnabled === true,
      whatsappEnabled: b.whatsappEnabled === true,
      // Un cliente que aún no envía el campo no debe levantar la oposición.
      noContact: b.noContact === undefined ? previous.noContact === true : b.noContact === true,
    };
    if ((p.email || p.emailEnabled) && !emailAddress(p.email))
      throw problem("Indica un email válido para recibir avisos.");
    if ((p.phone || p.smsEnabled || p.whatsappEnabled) && !phoneNumber(p.phone))
      throw problem("Indica un teléfono internacional, por ejemplo +34600111222.");
    db.prepare(
      "INSERT INTO communication_preferences(userId,data) VALUES (?,?) ON CONFLICT(userId) DO UPDATE SET data=excluded.data",
    ).run(req.user.id, JSON.stringify(p));
    // Solo se registra lo que cambió: el historial es la prueba del consentimiento.
    for (const channel of ["email", "sms", "whatsapp", "noContact"])
      if (!!previous[channel] !== !!p[channel])
        recordConsentChange(req.user.id, channel, p[channel]);
    res.json({ ...p, history: consentHistory(req.user.id) });
  }),
);
router.get(
  "/consent",
  route((req, res) => {
    const data = policyData();
    const ownerId = String(req.query.ownerId || "");
    const tenantId = String(req.query.tenantId || "");
    if (!!ownerId === !!tenantId)
      throw problem("Indica un propietario o un inquilino, pero no ambos.");
    const id = ownerId || tenantId;
    const permission = ownerId ? "owner:read" : "tenant:read";
    if (!allowed(req.user, permission, id, data))
      throw problem("No tienes acceso a la ficha de esta persona.", 403);
    const row = db
      .prepare(`SELECT userId FROM ${ownerId ? "owners" : "tenants"} WHERE id=?`)
      .get(id);
    if (!row) throw problem("Ficha no encontrada.", 404);
    if (!row.userId) return res.json({ linked: false, consents: null });
    res.json({ linked: true, consents: consentSnapshot(row.userId) });
  }),
);
router.get(
  "/metadata",
  route((req, res) => {
    const data = policyData();
    const communities = data.communities.filter(
      (c) => canPublish(req.user, c.id, data) || canAccessCommunity(req.user, c.id, data),
    );
    const canManageAny = communities.some((c) => canPublish(req.user, c.id, data));
    const providerConfig = canManageAny ? providers(false) : null;
    const enabledChannels = providerConfig
      ? Object.fromEntries(
          Object.entries(providerConfig).map(([key, cfg]) => [
            key === "smtp" ? "email" : key,
            cfg.enabled === true,
          ]),
        )
      : { email: false, sms: false, whatsapp: false };
    res.json({
      superAdmin: superAdmin(req.user, data),
      enabledChannels,
      communities: communities.map((c) => {
        const { regimen, convocatorias } = legalConfigOf(c);
        const canManage = canPublish(req.user, c.id, data);
        return {
          id: c.id,
          name: c.name,
          regimen,
          canManage,
          ...(canManage && convocatorias ? { convocatorias } : {}),
        };
      }),
      selectors: communities
        .filter((c) => canPublish(req.user, c.id, data))
        .map((c) => {
          const { members } = resolveAudience(c.id, { mode: "all" }, data);
          return {
            communityId: c.id,
            owners: members.owners.map((o) => ({
              id: o.id,
              name: `${o.name} ${o.surname}`,
              linked: !!o.userId,
            })),
            tenants: members.tenants.map((t) => ({
              id: t.id,
              name: `${t.name} ${t.surname}`,
              linked: !!t.userId,
            })),
            properties: members.properties.map((p) => ({
              id: p.id,
              name: [p.plot, p.floor, p.door, p.address].filter(Boolean).join(" · ") || p.id,
            })),
          };
        }),
    });
  }),
);
function requireExplicitLegalRegime(communityId, action) {
  const community = db
    .prepare("SELECT id, legalConfig FROM communities WHERE id=?")
    .get(communityId);
  if (!explicitLegalRegime(community))
    throw problem(
      `Configura el régimen jurídico de la comunidad (LPH o asociación) antes de ${action}.`,
      409,
    );
}

function canAccessCommunity(user, id, data) {
  const { members } = resolveAudience(id, { mode: "all" }, data);
  return [...members.owners, ...members.tenants].some((p) => p.userId === user.id);
}
router.post(
  "/preview",
  route((req, res) => {
    const data = policyData();
    materialize();
    const existing = req.body?.id ? postById(req.body.id) : null;
    if (req.body?.id && (!existing || !canPublish(req.user, existing.communityId, data)))
      throw problem("Publicación no encontrada o sin acceso.", 404);
    const p = validatePost(req.body, existing, data);
    if (!canPublish(req.user, p.communityId, data))
      throw problem("No puedes publicar en esta comunidad.", 403);
    let { recipients, unlinked } = resolveAudience(p.communityId, p.audience, data);
    if (existing?.distributed) {
      recipients = db
        .prepare(
          "SELECT users.* FROM users JOIN communication_recipients r ON r.userId=users.id WHERE r.postId=? AND users.activo=1",
        )
        .all(existing.id)
        .filter((u) => canRead(u, existing, data));
      unlinked = [];
    }
    const config = providers();
    // Quien se ha opuesto a la comunicación externa sigue recibiendo los avisos
    // dentro de la app, pero no cuenta como destinatario de ningún canal.
    const excluded = recipients.filter((u) => getPreferences(u).noContact).length;
    res.json({
      recipients: recipients.map(safeRecipient),
      excluded,
      unlinked: unlinked.map((p) => ({ name: `${p.name} ${p.surname}` })),
      channels: Object.fromEntries(
        p.channels.map((c) => [
          c,
          {
            enabled: config[c === "email" ? "smtp" : c].enabled,
            optedIn: recipients.filter(
              (u) => !getPreferences(u).noContact && getPreferences(u)[`${c}Enabled`],
            ).length,
          },
        ]),
      ),
    });
  }),
);
router.post(
  "/inbox/read-all",
  route((req, res) => {
    const policy = policyData(),
      now = new Date().toISOString();
    const visible = allPosts().filter(
      (p) => canRead(req.user, p, policy) && !["draft", "scheduled"].includes(phase(p)),
    );
    let updated = 0;
    const postIds = [];
    transaction(() => {
      const mark = db.prepare(
        "UPDATE communication_recipients SET readAt=? WHERE postId=? AND userId=? AND readAt=''",
      );
      for (const post of visible) {
        const changes = mark.run(now, post.id, req.user.id).changes;
        updated += changes;
        if (changes) postIds.push(post.id);
      }
    });
    res.json({ ok: true, updated, postIds, readAt: now });
  }),
);
router.get(
  "/posts",
  route((req, res) => {
    materialize();
    const data = policyData();
    res.json(
      allPosts()
        .filter((p) => canRead(req.user, p, data))
        .map((p) => summary(p, req.user, data)),
    );
  }),
);
router.post(
  "/posts",
  route((req, res) => {
    const data = policyData(),
      p = validatePost(req.body, null, data);
    if (!canPublish(req.user, p.communityId, data))
      throw problem("No puedes publicar en esta comunidad.", 403);
    if (p.poll) requireExplicitLegalRegime(p.communityId, "convocar votaciones");
    if (p.meeting?.notice && !allowed(req.user, "comm:publicar", p.communityId, data))
      throw problem("No puedes publicar convocatorias en esta comunidad.", 403);
    const id = crypto.randomUUID(),
      now = new Date().toISOString();
    transaction(() => {
      db.prepare(
        "INSERT INTO communication_posts(id,communityId,data,createdBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
      ).run(id, p.communityId, JSON.stringify(p), req.user.id, now, now);
      audit(id, req.user.id, "created");
    });
    materialize();
    res.status(201).json(detail(postById(id), req.user));
  }),
);
router.get(
  "/posts/:id",
  route((req, res) => {
    const post = find(req);
    const d = detail(post, req.user);
    const participates = allowed(req.user, "comm:participacion", d.communityId, policyData());
    d.meetingVote = meetingVoteDetails(post, req.user, participates);
    if (!participates) {
      // Sin participación: no expone comentarios ni consultas (no red social).
      d.comments = [];
      d.canVote = false;
      d.ballot = [];
      if (!d.meetingVote || !managesMeetingVote(req.user, post)) {
        d.poll = null;
        d.pollResults = null;
      }
    }
    res.json(d);
  }),
);
router.put(
  "/posts/:id",
  route((req, res) => {
    const old = find(req, true);
    const data = policyData();
    const formalNotice = old.meeting?.notice || req.body?.meeting?.notice;
    if (formalNotice && !allowed(req.user, "comm:publicar", old.communityId, data))
      throw problem("No puedes editar convocatorias en esta comunidad.", 403);
    let p;
    try {
      p = validatePost(req.body, old, data);
    } catch (error) {
      if (error.code === "meeting-notice-locked")
        audit(old.id, req.user.id, "meeting-notice-edit-blocked");
      throw error;
    }
    if (req.body.version !== old.version)
      throw problem("La publicación cambió. Recárgala antes de guardar.", 409);
    // La regla de voto se congela al convocar; una consulta ya existente
    // conserva la suya aunque la comunidad cambie después de régimen.
    if (p.poll && !old.poll) requireExplicitLegalRegime(p.communityId, "convocar votaciones");
    const issuedNotice = old.distributed && !!old.meeting?.notice;
    const noticeCancelled = issuedNotice && old.status !== "cancelled" && p.status === "cancelled";
    transaction(() => {
      const comparable = (post) => {
        const { poll, ...content } = post;
        const { closed, ...pollContent } = poll || {};
        return JSON.stringify({ ...content, poll: poll ? pollContent : null });
      };
      // Compara únicamente los campos normalizados del payload, sin metadatos.
      const previous = Object.fromEntries(Object.keys(p).map((key) => [key, old[key]]));
      const contentChanged = comparable(previous) !== comparable(p);
      const onlyPollState =
        !!old.poll && !!p.poll && old.poll.closed !== p.poll.closed && !contentChanged;
      const saved = db.prepare(
        "UPDATE communication_posts SET data=?,updatedAt=?,version=version+1 WHERE id=? AND version=?",
      ).run(JSON.stringify(p), new Date().toISOString(), old.id, old.version);
      if (!saved.changes) throw problem("La publicación cambió. Recárgala antes de guardar.", 409);
      if (!contentChanged || (issuedNotice && !noticeCancelled))
        db.prepare(
          "UPDATE communication_outbox SET version=? WHERE postId=? AND version=? AND state IN ('pending','failed','skipped','uncertain')",
        ).run(old.version + 1, old.id, old.version);
      audit(
        old.id,
        req.user.id,
        onlyPollState
          ? p.poll.closed
            ? "poll-closed"
            : "poll-reopened"
          : !contentChanged
            ? "unchanged"
            : p.status === "cancelled"
              ? "cancelled"
              : "updated",
      );
      if (issuedNotice) {
        // El mantenimiento no cambia lo convocado, ni borra las lecturas
        // ni provoca una segunda distribución de la convocatoria.
        if (noticeCancelled) queue(postById(old.id), "cancelled");
      } else if (
        contentChanged &&
        db
          .prepare("SELECT 1 FROM communication_audit WHERE postId=? AND action='published'")
          .get(old.id)
      ) {
        db.prepare("UPDATE communication_recipients SET readAt='',receiptAt='' WHERE postId=?").run(
          old.id,
        );
        queue(postById(old.id), p.status === "cancelled" ? "cancelled" : "updated");
      }
    });
    materialize();
    res.json(detail(postById(old.id), req.user));
  }),
);
registerMeetingNoticeRoutes(router, { route, find });
router.delete(
  "/posts/:id",
  route((req, res) => {
    const { id } = find(req);
    transaction(() => {
      const p = postById(id);
      const data = policyData();
      if (!p || !canRead(req.user, p, data))
        throw problem("Publicación no encontrada o sin acceso.", 404);
      const canErase =
        p.createdBy === req.user.id ||
        canModerate(req.user, p.communityId, data) ||
        allowed(req.user, "comm:eliminar", p.communityId, data);
      if (!canErase) throw problem("No puedes eliminar esta publicación.", 403);
      const blocked = meetingDeletionBlock(p);
      if (blocked) throw problem(blocked, 409);
      // Si falla el borrado tampoco se registra como ejecutado.
      recordAudit({
        actor: req.user,
        action: "communications.post-deleted",
        resourceType: "post",
        resourceId: p.id,
        outcome: "success",
        req,
        details: { createdBy: p.createdBy, communityId: p.communityId },
      });
      db.prepare("DELETE FROM communication_recipients WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_comments WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_ballots WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_voting_census WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_files WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_outbox WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_audit WHERE postId=?").run(p.id);
      db.prepare("DELETE FROM communication_posts WHERE id=?").run(p.id);
    });
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/read",
  route((req, res) => {
    const p = find(req);
    db.prepare(
      "UPDATE communication_recipients SET readAt=CASE WHEN readAt='' THEN ? ELSE readAt END WHERE postId=? AND userId=?",
    ).run(new Date().toISOString(), p.id, req.user.id);
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/receipt",
  route((req, res) => {
    const p = find(req);
    mutable(p);
    if (!p.receiptRequired) throw problem("Esta publicación no solicita confirmación.");
    const now = new Date().toISOString();
    const result = db
      .prepare(
        "UPDATE communication_recipients SET readAt=CASE WHEN readAt='' THEN ? ELSE readAt END,receiptAt=CASE WHEN receiptAt='' THEN ? ELSE receiptAt END WHERE postId=? AND userId=?",
      )
      .run(now, now, p.id, req.user.id);
    if (!result.changes) throw problem("No eres destinatario de esta publicación.", 403);
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/comments",
  route((req, res) => {
    const p = find(req);
    mutable(p);
    if (!allowed(req.user, "comm:participacion", p.communityId, policyData()))
      throw problem("No tienes permiso para participar en Comunicación (comentar).", 403);
    if (!p.commentsEnabled) throw problem("Los comentarios están desactivados.", 409);
    const body = req.body?.body;
    if (typeof body !== "string" || !body.trim() || body.trim().length > 3000)
      throw problem("El comentario debe tener entre 1 y 3000 caracteres.");
    const last = db
      .prepare(
        "SELECT createdAt FROM communication_comments WHERE postId=? AND userId=? ORDER BY createdAt DESC LIMIT 1",
      )
      .get(p.id, req.user.id);
    if (last && Date.now() - Date.parse(last.createdAt) < 2000)
      throw problem("Espera un momento antes de volver a comentar.", 429);
    db.prepare(
      "INSERT INTO communication_comments(id,postId,userId,body,createdAt) VALUES (?,?,?,?,?)",
    ).run(crypto.randomUUID(), p.id, req.user.id, body.trim(), new Date().toISOString());
    res.status(201).json({ ok: true });
  }),
);
router.delete(
  "/posts/:id/comments/:commentId",
  route((req, res) => {
    const p = find(req),
      comment = db
        .prepare("SELECT * FROM communication_comments WHERE id=? AND postId=?")
        .get(req.params.commentId, p.id);
    if (!comment || (comment.userId !== req.user.id && !canModerate(req.user, p.communityId)))
      throw problem("No puedes eliminar este comentario.", 403);
    transaction(() => {
      db.prepare("UPDATE communication_comments SET deleted=1,body='' WHERE id=?").run(comment.id);
      audit(p.id, req.user.id, "comment-deleted");
    });
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/ballot",
  route((req, res) => {
    const p = find(req);
    if (!allowed(req.user, "comm:participacion", p.communityId, policyData()))
      throw problem("No tienes permiso para participar en Comunicación (votar).", 403);
    if (!mayVote(req.user, p))
      throw problem(
        "No tienes derecho a voto en esta consulta: tu perfil no pertenece al electorado o el voto está suspendido.",
        403,
      );
    castCommunicationBallot(p, req.user, req.body?.choices);
    res.status(201).json({ ok: true });
  }),
);
router.post(
  "/posts/:id/room-ballot",
  route((req, res) => {
    const p = find(req);
    castCommunicationBallot(p, req.user, req.body?.choices, {
      channel: "room",
      voterId: req.body?.voterId,
    });
    res.status(201).json({ ok: true });
  }),
);
router.put(
  "/posts/:id/proxy-policy",
  route((req, res) => {
    const p = find(req);
    updateProxyPolicy(p, req.user, req.body);
    res.json({ ok: true });
  }),
);
function findForParticipation(req) {
  const p = find(req);
  if (!allowed(req.user, "comm:participacion", p.communityId, policyData()))
    throw problem("No tienes permiso para participar en la votación.", 403);
  return p;
}
router.post(
  "/posts/:id/proxies",
  route((req, res) => {
    const p = findForParticipation(req);
    res.status(201).json(grantMeetingProxy(p, req.user, req.body));
  }),
);
router.delete(
  "/posts/:id/proxies/:proxyId",
  route((req, res) => {
    const p = findForParticipation(req);
    revokeMeetingProxy(p, req.user, req.params.proxyId);
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/proxy-ballot",
  route((req, res) => {
    const p = findForParticipation(req);
    castCommunicationBallot(p, req.user, req.body?.choices, {
      channel: "proxy",
      voterId: req.body?.voterId,
    });
    res.status(201).json({ ok: true });
  }),
);
router.post(
  "/posts/:id/rsvp",
  route((req, res) => {
    const p = find(req);
    if (!allowed(req.user, "comm:participacion", p.communityId, policyData()))
      throw problem(
        "No tienes permiso para participar en Comunicación (confirmar asistencia).",
        403,
      );
    mutable(p);
    if (p.type !== "meeting" || Date.now() >= Date.parse(p.endsAt))
      throw problem("La reunión no admite confirmaciones.", 409);
    if (!["accepted", "declined", "pending"].includes(req.body?.rsvp))
      throw problem("Respuesta no válida.");
    if (
      !db
        .prepare("UPDATE communication_recipients SET rsvp=? WHERE postId=? AND userId=?")
        .run(req.body.rsvp, p.id, req.user.id).changes
    )
      throw problem("No estás invitado a esta reunión.", 403);
    res.json({ ok: true });
  }),
);
function findAttendanceMeeting(req) {
  const post = find(req);
  if (!canModerate(req.user, post.communityId))
    throw problem("Reunión no encontrada o sin acceso.", 404);
  if (post.type !== "meeting") throw problem("La publicación no es una reunión.");
  return post;
}
function assertAttendanceOpen(post, userId, blockedAction) {
  if (attendanceOpen(post)) return;
  audit(post.id, userId, blockedAction);
  throw problem(
    "Solo se puede registrar asistencia y quórum cuando la reunión publicada ya ha comenzado y no está cancelada ni trasladada.",
    409,
  );
}
router.post(
  "/posts/:id/attendance",
  route((req, res) => {
    const p = findAttendanceMeeting(req);
    assertAttendanceOpen(p, req.user.id, "attendance-blocked");
    transaction(() => {
      saveMeetingAttendance(p, req.body, req.user.id);
      audit(p.id, req.user.id, "attendance-updated");
    });
    res.json({ ok: true });
  }),
);
router.get(
  "/posts/:id/quorum",
  route((req, res) => {
    const p = findAttendanceMeeting(req);
    const report = readMeetingAttendance(p, req.user);
    if (!report) throw problem("Registro de la reunión no encontrado o sin acceso.", 404);
    res.json(report);
  }),
);
router.post(
  "/posts/:id/quorum",
  route((req, res) => {
    const p = findAttendanceMeeting(req);
    assertAttendanceOpen(p, req.user.id, "quorum-blocked");
    try {
      transaction(() => {
        saveMeetingQuorum(p, req.body, req.user.id);
        audit(p.id, req.user.id, "quorum-recorded");
      });
    } catch (error) {
      if (error.code === "meeting-second-call-not-started") audit(p.id, req.user.id, "quorum-blocked");
      throw error;
    }
    res.json({ ok: true });
  }),
);
router.post(
  "/posts/:id/retry",
  route((req, res) => {
    const p = find(req, true);
    const result = db
      .prepare(
        "UPDATE communication_outbox SET state='pending',error='',updatedAt=? WHERE postId=? AND state IN ('failed','skipped','uncertain')",
      )
      .run(new Date().toISOString(), p.id);
    audit(p.id, req.user.id, "delivery-retry-requested");
    res.json({ retried: result.changes });
  }),
);

// Los adjuntos de comunicación usan los mismos límites que la biblioteca
// documental: formatos y tamaño salen de Configuración general → Documentos.
// El tope absoluto del cargador evita retener archivos mayores al máximo
// configurable; el límite efectivo se comprueba después con documentLimits().
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 50 * 1024 * 1024, fields: 2, fieldSize: 100 },
}).single("file");
const uploadMessage = (limits) =>
  `Adjunta un único archivo (${allowedDocumentLabels(limits)}) de hasta ${limits.maxBytes / 1024 / 1024} MB.`;
function fileType(file, limits) {
  const extension = path.extname(file.originalname).toLowerCase();
  if (!limits.allowed.has(extension)) return "";
  return detectContentType(file.buffer, extension);
}
router.post(
  "/posts/:id/files",
  (req, res, next) => {
    try {
      find(req, true);
      next();
    } catch (error) {
      res.status(error.status || 500).json({
        error: error.status ? error.message : "No se pudo comprobar el acceso.",
      });
    }
  },
  (req, res, next) =>
    upload(req, res, (error) =>
      error ? res.status(400).json({ error: uploadMessage(documentLimits()) }) : next(),
    ),
  route((req, res) => {
    const p = find(req, true),
      f = req.file,
      kind = req.body.kind || "attachment",
      limits = documentLimits();
    if (
      !f ||
      !["attachment", "minutes"].includes(kind) ||
      (kind === "minutes" && p.type !== "meeting")
    )
      throw problem("Archivo o tipo de documento no válido.");
    if (f.size > limits.maxBytes)
      throw problem(`El archivo supera el límite de ${limits.maxBytes / 1024 / 1024} MB.`);
    const mime = fileType(f, limits);
    if (!mime) throw problem(`Formato no permitido. Usa ${allowedDocumentLabels(limits)}.`);
    if (db.prepare("SELECT COUNT(*) n FROM communication_files WHERE postId=?").get(p.id).n >= 30)
      throw problem("Se admiten hasta 30 documentos por publicación.");
    const id = crypto.randomUUID(),
      name = f.originalname.replace(/[\x00-\x1f/\\]/g, "_").slice(0, 180);
    transaction(() => {
      db.prepare("INSERT INTO communication_files VALUES (?,?,?,?,?,?,?,?,?)").run(
        id,
        p.id,
        name,
        mime,
        f.buffer,
        kind,
        0,
        new Date().toISOString(),
        req.user.id,
      );
      audit(p.id, req.user.id, kind === "minutes" ? "minutes-uploaded" : "attachment-uploaded");
    });
    res.status(201).json({ id });
  }),
);
router.get(
  "/posts/:id/files/:fileId",
  route((req, res) => {
    const p = find(req),
      f = db
        .prepare("SELECT * FROM communication_files WHERE id=? AND postId=?")
        .get(req.params.fileId, p.id);
    if (
      !f ||
      (f.kind === "minutes" &&
        (!minutesFileInScope(p, f.id) || (!f.final && !canPublish(req.user, p.communityId))))
    )
      throw problem("Documento no encontrado.", 404);
    res
      .set({
        "Content-Type": f.mime,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/'/g, "%27")}`,
        "X-Content-Type-Options": "nosniff",
      })
      .send(Buffer.from(f.content));
  }),
);
router.post(
  "/posts/:id/files/:fileId/final",
  route((req, res) => {
    finalizeUploadedMinutes(find(req, true), req.params.fileId, req.user);
    res.json({ ok: true });
  }),
);
router.delete(
  "/posts/:id/files/:fileId",
  route((req, res) => {
    const p = find(req, true),
      f = db
        .prepare("SELECT final FROM communication_files WHERE id=? AND postId=?")
        .get(req.params.fileId, p.id);
    if (!f) throw problem("Documento no encontrado.", 404);
    if (f.final)
      throw problem("El acta publicada se conserva. Sube una nueva versión para corregirla.", 409);
    db.prepare("DELETE FROM communication_files WHERE id=?").run(req.params.fileId);
    audit(p.id, req.user.id, "attachment-deleted");
    res.json({ ok: true });
  }),
);

router.get(
  "/posts/:id/minutes",
  route((req, res) => res.json(listMinutesVersions(req.params.id, req.user))),
);
router.post(
  "/posts/:id/minutes",
  route((req, res) =>
    res.status(201).json(generateMinutesVersion(req.params.id, req.user, req.body?.baseVersion)),
  ),
);
router.get(
  "/posts/:id/minutes/:version",
  route((req, res) => res.json(readMinutesVersion(req.params.id, req.user, req.params.version))),
);
router.put(
  "/posts/:id/minutes/:version",
  route((req, res) =>
    res
      .status(201)
      .json(editMinutesVersion(req.params.id, req.user, req.params.version, req.body?.body)),
  ),
);
router.post(
  "/posts/:id/minutes/:version/publish",
  route(async (req, res) =>
    res.status(201).json(await publishMinutesVersion(req.params.id, req.user, req.params.version)),
  ),
);

router.use(meetingAgreementsRouter);

export default router;
