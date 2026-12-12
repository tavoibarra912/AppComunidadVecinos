// Definiciones DDL de todos los módulos (tablas e índices) centralizadas:
// se ejecutan al importar src/db.js para que existan siempre, incluso en
// scripts o tests que cargan un único módulo de la aplicación.
export const DDL_APP = `CREATE TABLE IF NOT EXISTS access_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, createdAt TEXT NOT NULL,
    actorId TEXT NOT NULL, actorName TEXT NOT NULL, action TEXT NOT NULL,
    resourceType TEXT NOT NULL, resourceId TEXT NOT NULL, outcome TEXT NOT NULL,
    method TEXT NOT NULL, route TEXT NOT NULL, ip TEXT NOT NULL, details TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS access_audit_action ON access_audit(action, id);

CREATE TABLE IF NOT EXISTS custom_reports (
  id TEXT PRIMARY KEY, ownerId TEXT NOT NULL, name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', config TEXT NOT NULL,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_reports_owner_name
  ON custom_reports(ownerId, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS custom_reports_owner_updated
  ON custom_reports(ownerId, updatedAt DESC);

CREATE TABLE IF NOT EXISTS cascade_archives (
  id TEXT PRIMARY KEY, createdAt TEXT NOT NULL, actorId TEXT NOT NULL,
  communityIds TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cascade_archives_created ON cascade_archives(createdAt,id);

CREATE TABLE IF NOT EXISTS communication_posts (
 id TEXT PRIMARY KEY, communityId TEXT NOT NULL, data TEXT NOT NULL,
 createdBy TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_communication_community ON communication_posts(communityId);
CREATE TABLE IF NOT EXISTS communication_recipients (
 postId TEXT NOT NULL, userId TEXT NOT NULL, readAt TEXT NOT NULL DEFAULT '', receiptAt TEXT NOT NULL DEFAULT '',
 rsvp TEXT NOT NULL DEFAULT 'pending', attended INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(postId,userId)
);
CREATE TABLE IF NOT EXISTS communication_comments (
 id TEXT PRIMARY KEY, postId TEXT NOT NULL, userId TEXT NOT NULL, body TEXT NOT NULL,
 createdAt TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS communication_ballots (
 postId TEXT NOT NULL, userId TEXT NOT NULL, choices TEXT NOT NULL, createdAt TEXT NOT NULL,
 weight REAL NOT NULL DEFAULT 0, weightFrozen INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(postId,userId)
);
CREATE TABLE IF NOT EXISTS communication_voting_census (
 postId TEXT PRIMARY KEY, data TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_ballot_channel (
 postId TEXT NOT NULL REFERENCES communication_posts(id) ON DELETE CASCADE,
 voterId TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('online','room','proxy')),
 actorId TEXT NOT NULL, PRIMARY KEY(postId,voterId)
);
CREATE TABLE IF NOT EXISTS meeting_vote_policy (
 postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE,
 warningLimit INTEGER NOT NULL, allowOtherInvitees INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS meeting_vote_proxies (
 id TEXT PRIMARY KEY, postId TEXT NOT NULL REFERENCES communication_posts(id) ON DELETE CASCADE,
 principalId TEXT NOT NULL, proxyId TEXT NOT NULL, reference TEXT NOT NULL,
 grantedAt TEXT NOT NULL, revokedAt TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS meeting_vote_proxies_active
 ON meeting_vote_proxies(postId,principalId) WHERE revokedAt='';
CREATE INDEX IF NOT EXISTS meeting_vote_proxies_proxy ON meeting_vote_proxies(postId,proxyId);
CREATE TABLE IF NOT EXISTS communication_files (
 id TEXT PRIMARY KEY, postId TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
 kind TEXT NOT NULL, final INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, createdBy TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_communication_files_final_minutes
 ON communication_files(postId) WHERE kind='minutes' AND final=1;
CREATE TABLE IF NOT EXISTS communication_audit (
 id TEXT PRIMARY KEY, postId TEXT NOT NULL, userId TEXT NOT NULL, action TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS communication_preferences (userId TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS communication_consent_log (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, channel TEXT NOT NULL,
  enabled INTEGER NOT NULL, at TEXT NOT NULL, origin TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS communication_consent_log_user ON communication_consent_log(userId, at);
CREATE TABLE IF NOT EXISTS communication_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS communication_outbox (
 id TEXT PRIMARY KEY, postId TEXT NOT NULL, userId TEXT NOT NULL, channel TEXT NOT NULL, kind TEXT NOT NULL,
 version INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', error TEXT NOT NULL DEFAULT '',
 providerId TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
 UNIQUE(postId,userId,channel,kind,version)
);

CREATE TABLE IF NOT EXISTS community_incidents (
  id TEXT PRIMARY KEY, communityId TEXT NOT NULL, propertyId TEXT NOT NULL DEFAULT '',
  reporterId TEXT NOT NULL, category TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  proposedPriority TEXT NOT NULL, priority TEXT NOT NULL, state TEXT NOT NULL,
  assignedTo TEXT NOT NULL DEFAULT '', dueAt TEXT NOT NULL DEFAULT '', rejectionReason TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, firstResponseAt TEXT NOT NULL DEFAULT '',
  assignedAt TEXT NOT NULL DEFAULT '', resolvedAt TEXT NOT NULL DEFAULT '', closedAt TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS community_incidents_scope ON community_incidents(communityId,state,createdAt);
CREATE INDEX IF NOT EXISTS community_incidents_reporter ON community_incidents(reporterId,createdAt);
CREATE TABLE IF NOT EXISTS community_incident_events (
  id TEXT PRIMARY KEY, incidentId TEXT NOT NULL, actorId TEXT NOT NULL,
  action TEXT NOT NULL, details TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS community_incident_events_incident ON community_incident_events(incidentId,createdAt);
CREATE TABLE IF NOT EXISTS community_incident_comments (
  id TEXT PRIMARY KEY, incidentId TEXT NOT NULL, authorId TEXT NOT NULL,
  body TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS community_incident_comments_incident ON community_incident_comments(incidentId,createdAt);
CREATE TABLE IF NOT EXISTS community_incident_attachments (
  id TEXT PRIMARY KEY, incidentId TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
  content BLOB NOT NULL, createdAt TEXT NOT NULL, createdBy TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS community_incident_attachments_incident ON community_incident_attachments(incidentId,createdAt);
CREATE TABLE IF NOT EXISTS community_incident_notifications (
  id TEXT PRIMARY KEY, incidentId TEXT NOT NULL, userId TEXT NOT NULL,
  message TEXT NOT NULL, createdAt TEXT NOT NULL, readAt TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS community_incident_notifications_user ON community_incident_notifications(userId,readAt,createdAt);

CREATE TABLE IF NOT EXISTS fee_plans (
    id TEXT PRIMARY KEY, communityId TEXT NOT NULL, effectiveFrom TEXT NOT NULL,
    data TEXT NOT NULL, createdAt TEXT NOT NULL, actorId TEXT NOT NULL,
    UNIQUE(communityId,effectiveFrom)
  );
  CREATE TABLE IF NOT EXISTS fee_receipts (
    id TEXT PRIMARY KEY, communityId TEXT NOT NULL, propertyId TEXT NOT NULL,
    planId TEXT NOT NULL, period TEXT NOT NULL, periodEnd TEXT NOT NULL,
    dueDate TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
    snapshot TEXT NOT NULL, createdAt TEXT NOT NULL, actorId TEXT NOT NULL,
    cancelledAt TEXT NOT NULL DEFAULT '', cancellationReason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS fee_receipts_community ON fee_receipts(communityId,period);
  CREATE TABLE IF NOT EXISTS fee_payments (
    id TEXT PRIMARY KEY, communityId TEXT NOT NULL, ownerId TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK(amount>0), paidOn TEXT NOT NULL, method TEXT NOT NULL,
    reference TEXT NOT NULL, requestId TEXT NOT NULL UNIQUE,
    createdAt TEXT NOT NULL, actorId TEXT NOT NULL, reversedAt TEXT NOT NULL DEFAULT '',
    reversalReason TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS fee_allocations (
    paymentId TEXT NOT NULL, receiptId TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
    PRIMARY KEY(paymentId,receiptId)
  );
  CREATE TABLE IF NOT EXISTS fee_proofs (
    id TEXT PRIMARY KEY, receiptId TEXT NOT NULL, ownerId TEXT NOT NULL,
    fileName TEXT NOT NULL, diskName TEXT NOT NULL, mime TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL, reviewedAt TEXT NOT NULL DEFAULT '', actorId TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS fee_events (
    id TEXT PRIMARY KEY, receiptId TEXT NOT NULL, ownerId TEXT NOT NULL,
    kind TEXT NOT NULL, eventKey TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL,
    createdAt TEXT NOT NULL, UNIQUE(receiptId,ownerId,kind,eventKey)
  );
  CREATE TABLE IF NOT EXISTS fee_mail (
    eventId TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'pending',
    error TEXT NOT NULL DEFAULT '', updatedAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fee_allocations_receipt ON fee_allocations(receiptId);
  CREATE INDEX IF NOT EXISTS fee_proofs_receipt ON fee_proofs(receiptId);
  CREATE INDEX IF NOT EXISTS fee_proofs_disk ON fee_proofs(diskName);
  CREATE TABLE IF NOT EXISTS fee_proof_cleanup (
    diskName TEXT PRIMARY KEY, createdAt TEXT NOT NULL, relativePath TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0, nextAttemptAt INTEGER NOT NULL DEFAULT 0,
    lastAttemptAt TEXT NOT NULL DEFAULT '', lastError TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS fee_proof_cleanup_due ON fee_proof_cleanup(nextAttemptAt);
  CREATE INDEX IF NOT EXISTS fee_payments_owner ON fee_payments(communityId,ownerId);
  CREATE TABLE IF NOT EXISTS fee_assessments (
    id TEXT PRIMARY KEY, communityId TEXT NOT NULL, name TEXT NOT NULL,
    totalAmount INTEGER NOT NULL CHECK(totalAmount>0), data TEXT NOT NULL,
    createdAt TEXT NOT NULL, actorId TEXT NOT NULL, issuedAt TEXT NOT NULL DEFAULT '',
    cancelledAt TEXT NOT NULL DEFAULT '', cancellationReason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS fee_assessments_community ON fee_assessments(communityId,createdAt);

CREATE TABLE IF NOT EXISTS password_recovery_requests (emailHash TEXT PRIMARY KEY, requestedAt INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS account_deletion_requests (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending', requestedAt TEXT NOT NULL,
  resolvedAt TEXT NOT NULL DEFAULT '', resolvedBy TEXT NOT NULL DEFAULT '',
  resolutionNote TEXT NOT NULL DEFAULT '', extensionMonths INTEGER NOT NULL DEFAULT 0,
  extensionBasis TEXT NOT NULL DEFAULT '', extensionReason TEXT NOT NULL DEFAULT '',
  extendedAt TEXT NOT NULL DEFAULT '', extendedBy TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS account_deletion_requests_user ON account_deletion_requests(userId, requestedAt);
CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_pending ON account_deletion_requests(userId) WHERE state = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_active ON account_deletion_requests(userId)
  WHERE state IN ('pending','processing');

CREATE TABLE IF NOT EXISTS privacy_rights_requests (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'pending',
  requestedAt TEXT NOT NULL, resolvedAt TEXT NOT NULL DEFAULT '',
  resolvedBy TEXT NOT NULL DEFAULT '', resolutionNote TEXT NOT NULL DEFAULT '',
  extensionMonths INTEGER NOT NULL DEFAULT 0, extensionBasis TEXT NOT NULL DEFAULT '',
  extensionReason TEXT NOT NULL DEFAULT '', extendedAt TEXT NOT NULL DEFAULT '',
  extendedBy TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS privacy_rights_requests_user ON privacy_rights_requests(userId, requestedAt);
CREATE UNIQUE INDEX IF NOT EXISTS privacy_rights_requests_active ON privacy_rights_requests(userId,type)
  WHERE state IN ('pending','processing');

CREATE TABLE IF NOT EXISTS privacy_notice_versions (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL UNIQUE, publishedAt TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS privacy_notice_acceptances (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, version INTEGER NOT NULL,
  acceptedAt TEXT NOT NULL, origin TEXT NOT NULL, UNIQUE(userId, version)
);
CREATE INDEX IF NOT EXISTS privacy_notice_acceptances_version
  ON privacy_notice_acceptances(version, userId);
  CREATE TABLE IF NOT EXISTS password_recovery_mail (
    id TEXT PRIMARY KEY, userId TEXT NOT NULL, tokenHash TEXT NOT NULL, payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', createdAt INTEGER NOT NULL
  );

  -- Registro abierto: la cuenta nace inactiva y solo se activa al confirmar el
  -- email. El token se guarda hasheado y la cola evita esperar al SMTP en la
  -- petición pública.
  CREATE TABLE IF NOT EXISTS signup_verifications (
    id TEXT PRIMARY KEY, userId TEXT NOT NULL, tokenHash TEXT NOT NULL,
    email TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending'
      CHECK(state IN ('pending','used','expired')),
    mailState TEXT NOT NULL DEFAULT 'pending'
      CHECK(mailState IN ('pending','sending','sent','failed')),
    payload TEXT NOT NULL DEFAULT '', expiresAt INTEGER NOT NULL,
    createdAt INTEGER NOT NULL, sentAt TEXT NOT NULL DEFAULT '',
    usedAt TEXT NOT NULL DEFAULT ''
  );
  CREATE UNIQUE INDEX IF NOT EXISTS signup_verifications_token
    ON signup_verifications(tokenHash);
  CREATE INDEX IF NOT EXISTS signup_verifications_user
    ON signup_verifications(userId, createdAt);

  -- Invitaciones de activación: el token solo se guarda hasheado (SHA-256).
  -- No hay contraseñas: la persona define la suya al activar la cuenta.
  CREATE TABLE IF NOT EXISTS user_invitations (
    id TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    ownerId TEXT NOT NULL DEFAULT '',
    tenantId TEXT NOT NULL DEFAULT '',
    tokenHash TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    channels TEXT NOT NULL DEFAULT '[]',
    phoneRequired INTEGER NOT NULL DEFAULT 0,
    -- Requisitos elegidos al invitar: dirección, localidad y aviso de privacidad.
    requirements TEXT NOT NULL DEFAULT '{}',
    communityId TEXT NOT NULL DEFAULT '',
    batchId TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'pending'
      CHECK(state IN ('pending','sending','sent','used','expired','revoked','failed')),
    expiresAt INTEGER NOT NULL,
    createdAt TEXT NOT NULL,
    createdBy TEXT NOT NULL DEFAULT '',
    sentAt TEXT NOT NULL DEFAULT '',
    usedAt TEXT NOT NULL DEFAULT '',
    revokedAt TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT ''
  );
  CREATE UNIQUE INDEX IF NOT EXISTS user_invitations_token ON user_invitations(tokenHash);
  CREATE INDEX IF NOT EXISTS user_invitations_user ON user_invitations(userId, createdAt);
  CREATE INDEX IF NOT EXISTS user_invitations_owner ON user_invitations(ownerId);
  CREATE INDEX IF NOT EXISTS user_invitations_tenant ON user_invitations(tenantId);
  -- Un solo token vigente por cuenta. Los estados finales conservan su hash,
  -- que sigue siendo único, pero dejan de bloquear un reenvío.
  CREATE UNIQUE INDEX IF NOT EXISTS user_invitations_active_user ON user_invitations(userId)
    WHERE state IN ('pending','sending','sent');
  CREATE TABLE IF NOT EXISTS user_invitation_mail (
    id TEXT PRIMARY KEY,
    invitationId TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending',
    createdAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS user_invitation_mail_state ON user_invitation_mail(state, createdAt);

  -- Vista previa de importaciones masivas. El contenido se borra al confirmar
  -- o al caducar la vista previa; nunca guarda tokens ni contraseñas.
  CREATE TABLE IF NOT EXISTS user_import_batches (
    id TEXT PRIMARY KEY,
    createdBy TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'preview',
    data TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS user_import_batches_owner ON user_import_batches(createdBy, createdAt);

CREATE TABLE IF NOT EXISTS service_bills (
    id TEXT PRIMARY KEY, communityId TEXT NOT NULL, service TEXT NOT NULL,
    supplier TEXT NOT NULL DEFAULT '', invoiceNumber TEXT NOT NULL DEFAULT '',
    period TEXT NOT NULL, issueDate TEXT NOT NULL, dueDate TEXT NOT NULL,
    totalAmount INTEGER NOT NULL CHECK(totalAmount>0), data TEXT NOT NULL,
    createdAt TEXT NOT NULL, actorId TEXT NOT NULL,
    issuedAt TEXT NOT NULL DEFAULT '',
    cancelledAt TEXT NOT NULL DEFAULT '', cancellationReason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS service_bills_community ON service_bills(communityId,issueDate);
  CREATE TABLE IF NOT EXISTS service_attachments (
    id TEXT PRIMARY KEY, serviceBillId TEXT NOT NULL,
    fileName TEXT NOT NULL, diskName TEXT NOT NULL, mime TEXT NOT NULL,
    createdAt TEXT NOT NULL, actorId TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS service_attachments_bill ON service_attachments(serviceBillId);

CREATE TABLE IF NOT EXISTS contact_verification_challenges (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  destino TEXT NOT NULL,
  codigo TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  userId TEXT NOT NULL DEFAULT '',
  confirmedAt INTEGER NOT NULL DEFAULT 0,
  consumedAt INTEGER NOT NULL DEFAULT 0,
  invitationId TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS meeting_notice_snapshots (
  postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_notice_accounts (
  postId TEXT NOT NULL REFERENCES meeting_notice_snapshots(postId) ON DELETE CASCADE,
  userId TEXT NOT NULL,
  readAt TEXT NOT NULL DEFAULT '',
  receiptAt TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(postId,userId)
);
CREATE TRIGGER IF NOT EXISTS meeting_notice_record_reading
AFTER UPDATE OF readAt, receiptAt ON communication_recipients
WHEN (OLD.readAt = '' AND NEW.readAt <> '') OR (OLD.receiptAt = '' AND NEW.receiptAt <> '')
BEGIN
  UPDATE meeting_notice_accounts
  SET readAt = CASE WHEN readAt = '' THEN NEW.readAt ELSE readAt END,
      receiptAt = CASE WHEN receiptAt = '' THEN NEW.receiptAt ELSE receiptAt END
  WHERE postId = NEW.postId AND userId = NEW.userId;
END;

CREATE TABLE IF NOT EXISTS meeting_attendance_census (
  postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE,
  data TEXT NOT NULL, capturedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_attendance_entries (
  postId TEXT NOT NULL REFERENCES communication_posts(id) ON DELETE CASCADE,
  participantId TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('in_person','remote','represented','absent','unspecified')),
  representativeId TEXT, reference TEXT NOT NULL DEFAULT '',
  recordedAt TEXT NOT NULL, recordedBy TEXT NOT NULL,
  PRIMARY KEY(postId,participantId),
  CHECK((representativeId IS NOT NULL) = (mode = 'represented'))
);
CREATE TABLE IF NOT EXISTS meeting_quorum_records (
  postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE,
  data TEXT NOT NULL, recordedAt TEXT NOT NULL, recordedBy TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_attendance_transfers (
  postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE
);
-- Un traslado de comunidad no transfiere el censo ni la constancia de asistencia.
CREATE TRIGGER IF NOT EXISTS meeting_attendance_block_transfer
AFTER UPDATE OF communityId ON communication_posts
WHEN OLD.communityId <> NEW.communityId AND json_extract(OLD.data, '$.type') = 'meeting'
  AND (EXISTS (SELECT 1 FROM communication_audit WHERE postId=OLD.id AND action='published')
    OR EXISTS (SELECT 1 FROM meeting_attendance_census WHERE postId=OLD.id)
    OR EXISTS (SELECT 1 FROM meeting_attendance_entries WHERE postId=OLD.id)
    OR EXISTS (SELECT 1 FROM meeting_quorum_records WHERE postId=OLD.id))
BEGIN
  INSERT OR IGNORE INTO meeting_attendance_transfers(postId) VALUES (OLD.id);
END;

CREATE TABLE IF NOT EXISTS meeting_minutes_versions (
  postId TEXT NOT NULL REFERENCES communication_posts(id) ON DELETE CASCADE,
  communityId TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  origin TEXT NOT NULL CHECK(origin IN ('generated','edited')),
  body TEXT NOT NULL,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  fileId TEXT UNIQUE REFERENCES communication_files(id) DEFERRABLE INITIALLY DEFERRED,
  publishedBy TEXT,
  publishedAt TEXT,
  format TEXT NOT NULL DEFAULT 'plain' CHECK(format IN ('plain','html')),
  PRIMARY KEY (postId, communityId, version),
  CHECK ((fileId IS NULL AND publishedBy IS NULL AND publishedAt IS NULL)
      OR (fileId IS NOT NULL AND publishedBy IS NOT NULL AND publishedAt IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS meeting_minutes_vote_drafts (
 postId TEXT NOT NULL, communityId TEXT NOT NULL, version INTEGER NOT NULL, fingerprint TEXT NOT NULL,
 PRIMARY KEY(postId,communityId,version),
 FOREIGN KEY(postId,communityId,version)
   REFERENCES meeting_minutes_versions(postId,communityId,version) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS meeting_minutes_vote_final (
 postId TEXT NOT NULL REFERENCES communication_posts(id) ON DELETE CASCADE,
 fileId TEXT PRIMARY KEY REFERENCES communication_files(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meeting_minutes_vote_final_post ON meeting_minutes_vote_final(postId);

CREATE TABLE IF NOT EXISTS meeting_election_roles (
  id TEXT PRIMARY KEY, communityId TEXT NOT NULL, name TEXT NOT NULL, nameKey TEXT NOT NULL,
  seats INTEGER NOT NULL CHECK(seats BETWEEN 1 AND 20),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(communityId, nameKey)
);
-- El histórico conserva la comunidad, cargo y persona originales; no
-- referencia la publicación o ficha viva, que pueden trasladarse/eliminarse.
CREATE TABLE IF NOT EXISTS meeting_election_elections (
  id TEXT PRIMARY KEY, postId TEXT NOT NULL, communityId TEXT NOT NULL,
  roleId TEXT NOT NULL REFERENCES meeting_election_roles(id),
  roleName TEXT NOT NULL, seats INTEGER NOT NULL CHECK(seats BETWEEN 1 AND 20),
  method TEXT NOT NULL CHECK(method IN ('plurality','absolute')),
  tieRule TEXT NOT NULL CHECK(tieRule IN ('pending','runoff')),
  termStart TEXT NOT NULL, termEnd TEXT NOT NULL,
  censusAt TEXT NOT NULL, weightUnit TEXT NOT NULL CHECK(weightUnit IN ('account','coefficient')),
  status TEXT NOT NULL CHECK(status IN ('nominations','voting','runoff_pending','closed')),
  round INTEGER NOT NULL CHECK(round BETWEEN 1 AND 2),
  manualClose INTEGER NOT NULL DEFAULT 0,
  result TEXT, createdAt TEXT NOT NULL, closedAt TEXT,
  UNIQUE(postId, roleId),
  CHECK(termStart < termEnd AND (method <> 'absolute' OR seats = 1))
);
CREATE TABLE IF NOT EXISTS meeting_election_electors (
  electionId TEXT NOT NULL REFERENCES meeting_election_elections(id),
  userId TEXT NOT NULL, profiles TEXT NOT NULL, weight INTEGER NOT NULL CHECK(weight > 0),
  PRIMARY KEY(electionId, userId)
);
CREATE TABLE IF NOT EXISTS meeting_election_candidates (
  electionId TEXT NOT NULL, id TEXT NOT NULL, userId TEXT NOT NULL, ownerId TEXT NOT NULL,
  name TEXT NOT NULL, acceptedAt TEXT NOT NULL,
  PRIMARY KEY(electionId, id), UNIQUE(electionId, userId), UNIQUE(electionId, ownerId),
  FOREIGN KEY(electionId, userId) REFERENCES meeting_election_electors(electionId, userId)
);
CREATE TABLE IF NOT EXISTS meeting_election_ballots (
  electionId TEXT NOT NULL, round INTEGER NOT NULL CHECK(round BETWEEN 1 AND 2),
  userId TEXT NOT NULL, candidateId TEXT, weight INTEGER NOT NULL CHECK(weight > 0),
  castAt TEXT NOT NULL,
  PRIMARY KEY(electionId, round, userId),
  FOREIGN KEY(electionId, userId) REFERENCES meeting_election_electors(electionId, userId),
  FOREIGN KEY(electionId, candidateId) REFERENCES meeting_election_candidates(electionId, id)
);
CREATE TABLE IF NOT EXISTS meeting_election_mandates (
  electionId TEXT NOT NULL, candidateId TEXT NOT NULL, communityId TEXT NOT NULL,
  postId TEXT NOT NULL, roleId TEXT NOT NULL, roleName TEXT NOT NULL,
  ownerId TEXT NOT NULL, userId TEXT NOT NULL, name TEXT NOT NULL,
  startsOn TEXT NOT NULL, endsOn TEXT NOT NULL, recordedAt TEXT NOT NULL,
  PRIMARY KEY(electionId, candidateId),
  FOREIGN KEY(electionId, candidateId) REFERENCES meeting_election_candidates(electionId, id)
);
CREATE INDEX IF NOT EXISTS meeting_election_mandates_scope
  ON meeting_election_mandates(communityId, userId, startsOn);
CREATE TABLE IF NOT EXISTS meeting_election_audit (
  id TEXT PRIMARY KEY, communityId TEXT NOT NULL, postId TEXT, electionId TEXT,
  actorId TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meeting_election_audit_scope
  ON meeting_election_audit(communityId, electionId, createdAt);

CREATE TABLE IF NOT EXISTS meeting_agreements (
  id TEXT PRIMARY KEY, communityId TEXT NOT NULL,
  originPostId TEXT NOT NULL, postId TEXT REFERENCES communication_posts(id) ON DELETE SET NULL,
  minuteId TEXT NOT NULL, text TEXT NOT NULL, type TEXT NOT NULL, date TEXT NOT NULL,
  result TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','in_progress','completed','archived')),
  responsible TEXT NOT NULL DEFAULT '', targetDate TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_meeting_agreements_community ON meeting_agreements(communityId,date,id);
CREATE INDEX IF NOT EXISTS idx_meeting_agreements_post ON meeting_agreements(postId,date,id);

CREATE TABLE IF NOT EXISTS meeting_agreement_corrections (
  id TEXT PRIMARY KEY, agreementId TEXT NOT NULL REFERENCES meeting_agreements(id),
  minuteId TEXT NOT NULL, note TEXT NOT NULL, createdAt TEXT NOT NULL,
  UNIQUE(agreementId,minuteId)
);

CREATE TABLE IF NOT EXISTS meeting_agreement_transfers (
  postId TEXT PRIMARY KEY REFERENCES communication_posts(id) ON DELETE CASCADE
);

-- El acuerdo pertenece a la comunidad que lo adoptó. Un traslado en cascada
-- no traspasa el acuerdo ni reutiliza en otro ámbito el acta o los votos previos.
CREATE TRIGGER IF NOT EXISTS meeting_agreements_detach_on_transfer
AFTER UPDATE OF communityId ON communication_posts
WHEN OLD.communityId <> NEW.communityId
BEGIN
  INSERT OR IGNORE INTO meeting_agreement_transfers(postId) VALUES (OLD.id);
  UPDATE meeting_agreements SET postId=NULL WHERE postId=OLD.id;
END;
`;
