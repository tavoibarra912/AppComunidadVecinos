import {
  missingRequiredDocuments as missingSharedDocuments,
  REQUIRED_DOCUMENTS,
} from "../public/js/document-requirements.js";

export { REQUIRED_DOCUMENTS };

function explicitRolePermissions(user, roles) {
  if (!user?.activo) return [];
  const role = (roles || []).find(
    (item) => item.id === user.rol || item.nombre === user.rol,
  );
  return Array.isArray(role?.permisos) ? role.permisos : [];
}

/**
 * Requisitos de documentación por rol. El permiso debe estar concedido
 * explícitamente al rol del usuario que guarda: el bypass de super_admin no
 * activa estos requisitos por sí solo.
 */
export function missingRequiredDocuments(
  user,
  entityType,
  embeddedDocuments,
  libraryDocuments = [],
  folders = [],
  roles = [],
) {
  return missingSharedDocuments(entityType, explicitRolePermissions(user, roles), {
    embeddedDocuments,
    libraryDocuments,
    folders,
  });
}
