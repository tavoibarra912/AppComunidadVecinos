import { Router } from "express";
import { canRead, manages, phase, postById, problem, transaction } from "../communication-store.js";
import { allowed, policyData } from "../security.js";
import {
  ELECTION_NOTICE,
  acceptCandidacy,
  castElectionBallot,
  closeElectionRound,
  createElection,
  electionDetails,
  electionRoles,
  findElection,
  mandateHistory,
  meetingElectionCensus,
  openElectionRound,
  saveElectionRole,
  withdrawCandidacy,
} from "../meeting-elections.js";

const notFound = () => problem("Reunión no encontrada o sin acceso.", 404);
const noManagement = () =>
  problem("No tienes permiso para gestionar los cargos de esta comunidad.", 403);
const meetingPath = "/posts/:id/elections";
const catalogPath = "/communities/:communityId/election-roles";

export default function meetingElectionsRouter(route) {
  const router = Router();

  function forMeeting(req) {
    const data = policyData();
    const post = postById(req.params.id);
    if (post?.type !== "meeting" || !canRead(req.user, post, data)) throw notFound();
    const stage = phase(post);
    return {
      user: req.user,
      post,
      canManage: manages(req.user, post.communityId, data),
      canParticipate: allowed(req.user, "comm:participacion", post.communityId, data),
      available: post.distributed && ["upcoming", "active", "finished"].includes(stage),
      started: ["active", "finished"].includes(stage),
    };
  }

  function managerCommunity(req) {
    const data = policyData();
    const id = req.params.communityId;
    if (!manages(req.user, id, data)) throw noManagement();
    if (!data.communities.some((c) => c.id === id)) throw problem("Comunidad no encontrada.", 404);
    return id;
  }

  router.get(
    catalogPath,
    route((req, res) => res.json(electionRoles(managerCommunity(req)))),
  );
  router.post(
    catalogPath,
    route((req, res) =>
      res
        .status(201)
        .json(transaction(() => saveElectionRole(managerCommunity(req), req.user, req.body))),
    ),
  );
  router.put(
    `${catalogPath}/:roleId`,
    route((req, res) =>
      res.json(
        transaction(() =>
          saveElectionRole(managerCommunity(req), req.user, req.body, req.params.roleId),
        ),
      ),
    ),
  );

  router.get(
    "/communities/:communityId/election-mandates",
    route((req, res) => {
      const { communityId } = req.params;
      const data = policyData();
      const canManage = manages(req.user, communityId, data);
      if (
        !data.communities.some((c) => c.id === communityId) ||
        !(canManage || allowed(req.user, "community:read", communityId, data))
      )
        throw problem("Comunidad no encontrada o sin acceso.", 404);
      res.json(mandateHistory(communityId, req.user, canManage));
    }),
  );

  router.get(
    meetingPath,
    route((req, res) => {
      const { post, user, canManage, canParticipate, available, started } = forMeeting(req);
      const census = canManage && available ? meetingElectionCensus(post) : null;
      res.json({
        notice: ELECTION_NOTICE,
        canManage,
        available,
        started,
        censusAvailable: !!census,
        weightUnits: census?.regime === "lph" ? ["account", "coefficient"] : ["account"],
        elections: electionDetails(post.id, user, canParticipate, canManage),
        mandates: mandateHistory(post.communityId, user, canManage),
        ...(canManage ? { roles: electionRoles(post.communityId) } : {}),
      });
    }),
  );

  function mutate({ manager = false, started = false, election = true } = {}, operation) {
    return route((req, res) => {
      const result = transaction(() => {
        const access = forMeeting(req);
        if (manager && !access.canManage) throw noManagement();
        if (!manager && !access.canParticipate)
          throw problem("No tienes permiso para participar en la elección.", 403);
        if (!access.available || (started && !access.started))
          throw problem("La reunión no admite esta operación electoral en su fase actual.", 409);
        const current = election ? findElection(access.post.id, req.params.electionId) : null;
        return operation(access, current, req.body);
      });
      if (!election) res.status(201).json({ id: result });
      else res.json({ ok: true });
    });
  }
  router.post(
    meetingPath,
    mutate({ manager: true, election: false }, ({ post, user }, _, body) =>
      createElection(post, user, body),
    ),
  );
  router.post(
    `${meetingPath}/:electionId/candidacy`,
    mutate({}, ({ post, user }, election, body) => acceptCandidacy(post, election, user, body)),
  );
  router.delete(
    `${meetingPath}/:electionId/candidacy`,
    mutate({}, ({ post, user }, election) => withdrawCandidacy(post, election, user)),
  );
  router.post(
    `${meetingPath}/:electionId/open`,
    mutate({ manager: true, started: true }, ({ post, user }, election, body) =>
      openElectionRound(post, election, user, body?.round),
    ),
  );
  router.post(
    `${meetingPath}/:electionId/ballot`,
    mutate({ started: true }, ({ post, user }, election, body) =>
      castElectionBallot(post, election, user, body),
    ),
  );
  router.post(
    `${meetingPath}/:electionId/close`,
    mutate({ manager: true, started: true }, ({ post, user }, election, body) =>
      closeElectionRound(post, election, user, body?.round),
    ),
  );
  return router;
}
