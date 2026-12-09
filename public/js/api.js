/**
 * Cliente HTTP contra el backend (API REST en /api).
 * Todos los métodos devuelven el JSON de la respuesta o lanzan un Error con el mensaje del servidor.
 */
const API_BASE = "/api";

async function request(path, options = {}, isCurrent = () => true) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers:
        options.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(30000),
      credentials: "same-origin",
      ...options,
    });
  } catch (error) {
    throw new Error(
      `No se pudo conectar con el servidor: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let result = null;
  try {
    result = await response.json();
  } catch {
    if (response.ok) {
      throw new Error("El servidor devolvió una respuesta no válida.");
    }
  }
  if (!response.ok) {
    const error = new Error(result?.error || `Error del servidor (${response.status}).`);
    error.status = response.status;
    error.code = result?.code;
    if (
      response.status === 401 &&
      path !== "/auth/me" &&
      path !== "/auth/change-password" &&
      path !== "/auth/deletion-request" &&
      !path.startsWith("/auth/sign") &&
      isCurrent()
    )
      window.dispatchEvent(new Event("auth:expired"));
    throw error;
  }
  return result;
}

function requestHelp(path, { signal, isCurrent } = {}) {
  const timeout = AbortSignal.timeout(30000);
  return request(
    path,
    { cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
    isCurrent,
  );
}

export const api = {
  debtCertificate: async (communityId, scope, id) => {
    if (!["ownerId", "propertyId"].includes(scope) || !id)
      throw new Error("Selecciona el ámbito del certificado.");
    const response = await fetch(
      `${API_BASE}/fees/communities/${encodeURIComponent(communityId)}/debt-certificate?${new URLSearchParams({ [scope]: id })}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      },
    );
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      if (response.status === 401) window.dispatchEvent(new Event("auth:expired"));
      throw new Error(result?.error || "No se pudo generar el certificado.");
    }
    if (!response.headers.get("content-type")?.includes("application/pdf"))
      throw new Error("El servidor no devolvió un certificado PDF válido.");
    return response.blob();
  },
  cascadeArchives: (offset = 0) => request(`/cascade-archives?offset=${offset}`),
  cascadeReview: (collection, id, payload) =>
    request(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}/cascade-preview`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cascadePreview: (collection, id) =>
    request(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}/cascade-preview`),
  cascadeDelete: (collection, id, payload) =>
    request(`/${encodeURIComponent(collection)}/${encodeURIComponent(id)}?cascade=true`, {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  cascadeArchive: (id) => request(`/cascade-archives/${encodeURIComponent(id)}`),
  fees: (path, method = "GET", payload) =>
    request(`/fees${path}`, {
      method,
      ...(payload === undefined
        ? {}
        : { body: payload instanceof FormData ? payload : JSON.stringify(payload) }),
    }),
  communication: (path, method = "GET", payload) =>
    request(`/communications${path}`, {
      method,
      ...(payload === undefined
        ? {}
        : { body: payload instanceof FormData ? payload : JSON.stringify(payload) }),
    }),
  incidents: (path, method = "GET", payload) =>
    request(`/incidents${path}`, {
      method,
      ...(payload === undefined
        ? {}
        : { body: payload instanceof FormData ? payload : JSON.stringify(payload) }),
    }),
  personConsent: (params) => request(`/communications/consent?${new URLSearchParams(params)}`),
  getCurrentUser: () => request("/auth/me"),
  auth: (path, body) =>
    request(`/auth/${path}`, { method: "POST", body: JSON.stringify(body || {}) }),

  // --- Invitaciones de activación (sin contraseñas) ---
  invitations: (path = "", method = "GET", payload) =>
    request(`/invitations${path}`, {
      method,
      ...(payload === undefined
        ? {}
        : { body: payload instanceof FormData ? payload : JSON.stringify(payload) }),
    }),
  invitationInfo: (token) =>
    request("/auth/activation/inspect", { method: "POST", body: JSON.stringify({ token }) }),
  invitationOtp: (token, payload) =>
    request("/auth/activation/otp/send", {
      method: "POST",
      body: JSON.stringify({ token, ...(payload || {}) }),
    }),
  invitationConfirm: (token, payload) =>
    request("/auth/activation/otp/confirm", {
      method: "POST",
      body: JSON.stringify({ token, ...(payload || {}) }),
    }),
  activateInvitation: (token, payload) =>
    request("/auth/activation/complete", {
      method: "POST",
      body: JSON.stringify({ token, ...(payload || {}) }),
    }),

  // --- Baja de cuenta (RGPD) ---
  getMyData: () => request("/auth/my-data"),
  getDeletionRequest: () => request("/auth/deletion-request"),

  // --- Aviso de privacidad versionado (RGPD) ---
  privacyNotices: () => request("/privacy/notices"),
  privacyNoticeVersion: (version) => request(`/privacy/notices/${version}`),
  privacyStatus: () => request("/privacy/status"),
  acceptPrivacy: (version) =>
    request("/privacy/accept", { method: "POST", body: JSON.stringify({ version }) }),
  requestDeletion: (payload) =>
    request("/auth/deletion-request", { method: "POST", body: JSON.stringify(payload || {}) }),
  cancelDeletion: () => request("/auth/deletion-request", { method: "DELETE" }),
  getRightsRequests: () => request("/auth/rights-requests"),
  createRightsRequest: (payload) =>
    request("/auth/rights-requests", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  cancelRightsRequest: (id) =>
    request(`/auth/rights-requests/${encodeURIComponent(id)}`, { method: "DELETE" }),
  updateAccountContact: (payload) =>
    request("/auth/account-contact", {
      method: "PUT",
      body: JSON.stringify(payload || {}),
    }),
  getBootstrap: () => request("/bootstrap"),

  // --- Centro de ayuda: cada consulta se valida con la sesión vigente ---
  helpArticles: ({ q = "", category = "" }, options) =>
    requestHelp(`/help?${new URLSearchParams({ q, category })}`, options),
  helpArticle: (id, options) => requestHelp(`/help/${encodeURIComponent(id)}`, options),

  // --- Reportes de errores enviados a GitHub ---
  getIssueReporterConfig: () => request("/issues"),
  reportIssue: (formData) => request("/issues", { method: "POST", body: formData }),

  // --- Comunidades ---
  createCommunity: (payload) =>
    request("/communities", { method: "POST", body: JSON.stringify(payload) }),
  updateCommunity: (id, payload) =>
    request(`/communities/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteCommunity: (id) => request(`/communities/${id}`, { method: "DELETE" }),

  // --- Propietarios ---
  createOwner: (payload) => request("/owners", { method: "POST", body: JSON.stringify(payload) }),
  updateOwner: (id, payload) =>
    request(`/owners/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteOwner: (id) => request(`/owners/${id}`, { method: "DELETE" }),

  // --- Inmuebles ---
  createProperty: (payload) =>
    request("/properties", { method: "POST", body: JSON.stringify(payload) }),
  updateProperty: (id, payload) =>
    request(`/properties/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteProperty: (id) => request(`/properties/${id}`, { method: "DELETE" }),

  // --- Inquilinos ---
  createTenant: (payload) => request("/tenants", { method: "POST", body: JSON.stringify(payload) }),
  updateTenant: (id, payload) =>
    request(`/tenants/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteTenant: (id) => request(`/tenants/${id}`, { method: "DELETE" }),

  // --- Documentos genéricos (comunidades, inmuebles, propietarios e inquilinos) ---
  uploadDocuments: (files, entityType, entityId, options = {}) => {
    const formData = new FormData();
    formData.append("entityType", entityType);
    formData.append("entityId", entityId);
    if (options.folderId) formData.append("folderId", options.folderId);
    if (options.category) formData.append("category", options.category);
    [...files].forEach((file) => formData.append("files", file));
    return request("/documents", { method: "POST", body: formData });
  },
  listDocuments: (entityType, entityId, category = "document") =>
    request(`/documents?${new URLSearchParams({ entityType, entityId, category })}`),
  updateDocument: (id, payload) =>
    request(`/documents/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  replaceDocument: (id, file) => {
    const formData = new FormData();
    formData.append("file", file);
    return request(`/documents/${id}/replace`, { method: "POST", body: formData });
  },
  deleteDocument: (id) => request(`/documents/${id}`, { method: "DELETE" }),
  createDocumentFolder: (payload) =>
    request("/documents/folders", { method: "POST", body: JSON.stringify(payload) }),
  updateDocumentFolder: (id, payload) =>
    request(`/documents/folders/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteDocumentFolder: (id, confirm = false) =>
    request(`/documents/folders/${id}${confirm ? "?confirm=1" : ""}`, { method: "DELETE" }),

  // --- Administración: usuarios, roles y configuración ---
  listUsers: () => request("/admin/users"),
  createUser: (payload) =>
    request("/admin/users", { method: "POST", body: JSON.stringify(payload) }),
  updateUser: (id, payload) =>
    request(`/admin/users/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteUser: (id) => request(`/admin/users/${id}`, { method: "DELETE" }),
  deletionRequests: () => request("/admin/users/deletion-requests"),
  privacyRightsRequests: () => request("/admin/users/privacy-rights-requests"),
  extendPrivacyRightsRequest: (id, payload) =>
    request(`/admin/users/privacy-rights-requests/${encodeURIComponent(id)}/extend`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  resolvePrivacyRightsRequest: (id, payload) =>
    request(`/admin/users/privacy-rights-requests/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  privacyAcceptances: () => request("/admin/users/privacy-acceptances"),
  publishPrivacyNotice: (payload) =>
    request("/admin/users/privacy-notices", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  approveDeletionRequest: (id, resolutionNote) =>
    request(`/admin/users/deletion-requests/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({ resolutionNote }),
    }),
  rejectDeletionRequest: (id, note) =>
    request(`/admin/users/deletion-requests/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ note: note || "" }),
    }),
  linkOwner: (userId, ownerId) =>
    request(`/admin/users/${userId}/link-owner`, {
      method: "PUT",
      body: JSON.stringify({ ownerId }),
    }),
  linkTenant: (userId, tenantId) =>
    request(`/admin/users/${userId}/link-tenant`, {
      method: "PUT",
      body: JSON.stringify({ tenantId }),
    }),
  listAudit: (params) => request(`/audit?${new URLSearchParams(params)}`),
  listRoles: () => request("/admin/roles"),
  createRole: (payload) =>
    request("/admin/roles", { method: "POST", body: JSON.stringify(payload) }),
  updateRole: (id, payload) =>
    request(`/admin/roles/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteRole: (id) => request(`/admin/roles/${id}`, { method: "DELETE" }),
  getSettings: () => request("/admin/settings"),
  updateSettings: (payload) =>
    request("/admin/settings", { method: "PUT", body: JSON.stringify(payload) }),

  // --- Notificaciones y buzones ---
  adminEmails: () => request("/notifications/admin-emails"),
  ownerNotifications: () => request("/notifications/owner-notifications"),
  createAdminEmail: (payload) =>
    request("/notifications/admin-emails", { method: "POST", body: JSON.stringify(payload) }),
  markAdminEmailRead: (id, read = true) =>
    request(`/notifications/admin-emails/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ read }),
    }),
  markAllAdminEmailsRead: (read = true) =>
    request("/notifications/admin-emails", {
      method: "PATCH",
      body: JSON.stringify({ read }),
    }),
  deleteAdminEmail: (id) => request(`/notifications/admin-emails/${id}`, { method: "DELETE" }),
  createOwnerNotification: (payload) =>
    request("/notifications/owner-notifications", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  markOwnerNotificationRead: (id, read = true) =>
    request(`/notifications/owner-notifications/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ read }),
    }),
  deleteOwnerNotification: (id) =>
    request(`/notifications/owner-notifications/${id}`, { method: "DELETE" }),
  markAllOwnerNotificationsRead: (ownerId) =>
    request("/notifications/owner-notifications", {
      method: "PATCH",
      body: JSON.stringify({ ownerId, read: true }),
    }),

  // --- Verificación de contacto (OTP) ---
  contact: {
    sendPhoneCode: (phone) =>
      request("/owners/contact/phone/send", { method: "POST", body: JSON.stringify({ phone }) }),
    confirmPhone: (challengeId, code) =>
      request("/owners/contact/phone/confirm", {
        method: "POST",
        body: JSON.stringify({ challengeId, code }),
      }),
    sendEmailCode: (email) =>
      request("/owners/contact/email/send", { method: "POST", body: JSON.stringify({ email }) }),
    confirmEmail: (challengeId, code) =>
      request("/owners/contact/email/confirm", {
        method: "POST",
        body: JSON.stringify({ challengeId, code }),
      }),
  },
};
