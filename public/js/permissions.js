// Política compartida por el servidor y la interfaz. No depende del DOM.
export const PERMISSIONS = [
  "community:read",
  "community:create",
  "community:edit",
  "community:manage",
  "community:brand",
  "community:delete",
  "cascade-delete",
  "fee:read",
  "fee:manage",
  "fee:purge",
  "owner:read",
  "owner:create",
  "owner:manage",
  "owner:edit",
  "owner:delete",
  "owner:documents:submit",
  "owner:require-dni",
  "owner:require-bank-receipt",
  "owner:require-property-deed",
  "property:read",
  "property:create",
  "property:create:unassigned",
  "property:manage",
  "property:delete",
  "property:tax:ibi",
  "property:tax:plusvalia",
  "property:tax:basura",
  "property:tax:otros",
  "tenant:read",
  "tenant:create",
  "tenant:manage",
  "tenant:delete",
  "tenant:history:read",
  "tenant:require-dni",
  "tenant:require-contract",
  "document:read",
  "document:upload",
  "document:approve",
  "document:delete",
  "reports:read",
  "audit:read",
  "admin:users",
  "user:invite",
  "admin:roles",
  "comm:participacion",
  "comm:publicar",
  "comm:moderar",
  "comm:eliminar",
  "admin:settings",
  "admin:providers",
  "admin:branding",
  "admin_notification:read",
  "admin_notification:delete",
  "owner_notification:read",
  "owner_notification:send",
  "owner_notification:delete",
  "export:read",
  "community:export",
  "property:export",
  "owner:export",
  "tenant:export",
  "fee:export",
  "document:export",
  "comm:export",
  "audit:export",
  "reports:export",
  "admin:export",
];

/** Fecha local en formato ISO (YYYY-MM-DD), sin conversiones UTC. */
export function localDateISO(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Pertenencia vigente por contrato: ni antes del inicio ni después del fin. */
export function isTenantContractActive(tenant, today = localDateISO()) {
  return (
    !!tenant &&
    (!tenant.contractStart || tenant.contractStart <= today) &&
    (!tenant.contractEnd || tenant.contractEnd >= today)
  );
}

/** Contrato ya finalizado (conserva historial propio, no pertenencia). */
export function isTenantContractEnded(tenant, today = localDateISO()) {
  return !!tenant?.contractEnd && tenant.contractEnd < today;
}

export function can(user, permission, resourceId = "", data) {
  if (!user?.activo || !PERMISSIONS.includes(permission)) return false;
  return createPermissionChecker(user, data)(permission, resourceId);
}

// Una instantánea se usa durante una petición. No se guarda estado global:
// el siguiente bootstrap reconstruye los permisos y ve todos los cambios.
export function createPermissionChecker(user, data) {
  if (!user?.activo) return () => false;
  const { owners = [], tenants = [], properties = [], communities = [], roles = [] } = data;
  const role = roles.find((r) => r.id === user.rol || r.nombre === user.rol);
  if (!role) return () => false;
  if (role.nombre === "super_admin") return (permission) => PERMISSIONS.includes(permission);
  const permissions = new Set(role.permisos || []);
  if (!["user", "community_admin"].includes(role.nombre))
    return (permission) => PERMISSIONS.includes(permission) && permissions.has(permission);
  const today = localDateISO();
  const ownersById = new Map(owners.map((o) => [o.id, o]));
  const tenantsById = new Map(tenants.map((t) => [t.id, t]));
  const propertiesById = new Map(properties.map((p) => [p.id, p]));
  const communityIds = new Set(communities.map((c) => c.id));
  const ownOwners = new Set(owners.filter((o) => o.userId === user.id).map((o) => o.id));
  const ownTenantProfiles = tenants.filter((t) => t.userId === user.id);
  const ownTenants = ownTenantProfiles.filter((t) => isTenantContractActive(t, today));
  const tenantHistory = permissions.has("tenant:history:read");
  const formerOwnTenants = tenantHistory
    ? ownTenantProfiles.filter((t) => isTenantContractEnded(t, today))
    : [];
  const activeTenantIds = new Set(ownTenants.map((t) => t.id));
  const formerTenantIds = new Set(formerOwnTenants.map((t) => t.id));
  const ownedProperties = properties.filter((p) => p.ownerIds?.some((id) => ownOwners.has(id)));
  const ownedPropertyIds = new Set(ownedProperties.map((p) => p.id));
  const ownedCommunityIds = new Set(ownedProperties.map((p) => p.communityId));
  // En una asociación el censo son los socios: un socio sin inmueble también
  // accede a su comunidad y puede votar si sus derechos están activos.
  const associationCommunities = new Set(
    communities.filter((c) => c.legalConfig?.regimen === "asociacion").map((c) => c.id),
  );
  const memberCommunityIds = new Set(
    owners
      .filter(
        (o) =>
          o.userId === user.id && o.isMember && associationCommunities.has(o.communityId),
      )
      .map((o) => o.communityId),
  );
  const assigned = new Set(communities.filter((c) => c.adminUserId === user.id).map((c) => c.id));
  const ownCommunities = new Set([
    ...ownedCommunityIds,
    ...memberCommunityIds,
    ...ownTenants.map((t) => propertiesById.get(t.propertyId)?.communityId),
  ]);
  const readablePropertyIds = new Set([
    ...ownedPropertyIds,
    ...ownTenants.map((t) => t.propertyId),
  ]);
  const readableTenantIds = new Set([
    ...activeTenantIds,
    ...formerTenantIds,
    ...tenants.filter((t) => readablePropertyIds.has(t.propertyId)).map((t) => t.id),
  ]);
  const ownerCommunities = new Map();
  for (const property of properties)
    for (const ownerId of property.ownerIds || []) {
      if (!ownerCommunities.has(ownerId)) ownerCommunities.set(ownerId, new Set());
      ownerCommunities.get(ownerId).add(property.communityId);
    }
  // La comunidad de censo de un socio también vincula su ficha, aunque no
  // tenga inmueble o lo tenga en otra comunidad. Sin este vínculo, un
  // community_admin asignado no podría revisar ni borrar su ficha en cascada.
  for (const owner of owners)
    if (owner.isMember && owner.communityId) {
      if (!ownerCommunities.has(owner.id)) ownerCommunities.set(owner.id, new Set());
      ownerCommunities.get(owner.id).add(owner.communityId);
    }
  return (permission, resourceId = "") => {
    if (!PERMISSIONS.includes(permission) || !permissions.has(permission)) return false;
    if (
      permission === "audit:read" ||
      permission === "audit:export" ||
      permission === "admin:providers" ||
      permission === "admin:export"
    )
      return !["user", "community_admin"].includes(role.nombre);
    const owner = ownersById.get(resourceId);
    const tenant = tenantsById.get(resourceId);
    const property = propertiesById.get(resourceId);
    if (role.nombre === "user") {
      switch (permission) {
        case "fee:read":
          return resourceId
            ? ownOwners.has(resourceId) || ownedCommunityIds.has(resourceId)
            : ownOwners.size > 0;
        case "community:read":
        case "comm:participacion":
        case "comm:publicar":
        case "comm:moderar":
          return resourceId ? ownCommunities.has(resourceId) : ownCommunities.size > 0;
        case "owner:read":
        case "owner:edit":
        case "owner:documents:submit":
        case "owner_notification:read":
        case "owner_notification:delete":
          return resourceId ? ownOwners.has(resourceId) : ownOwners.size > 0;
        case "property:read":
          return resourceId ? readablePropertyIds.has(resourceId) : readablePropertyIds.size > 0;
        case "tenant:read":
          if (!resourceId)
            return ownOwners.size > 0 || activeTenantIds.size > 0 || formerTenantIds.size > 0;
          return (
            ownOwners.has(resourceId) ||
            (!!tenant &&
              (ownOwners.has(tenant.ownerId) ||
                activeTenantIds.has(tenant.id) ||
                formerTenantIds.has(tenant.id)))
          );
        case "tenant:manage":
        case "tenant:delete":
          return resourceId
            ? ownOwners.has(resourceId) || (!!tenant && ownOwners.has(tenant.ownerId))
            : ownOwners.size > 0;
        case "document:read":
          return resourceId
            ? ownOwners.has(resourceId) ||
                ownCommunities.has(resourceId) ||
                readablePropertyIds.has(resourceId) ||
                readableTenantIds.has(resourceId)
            : ownOwners.size > 0 || activeTenantIds.size > 0 || formerTenantIds.size > 0;
        case "document:upload":
          return ownOwners.size > 0 || activeTenantIds.size > 0;
        case "export:read":
          return permissions.has("export:read");
        case "reports:read":
          return resourceId ? ownedCommunityIds.has(resourceId) : ownedCommunityIds.size > 0;
        case "reports:export":
          return resourceId ? ownedCommunityIds.has(resourceId) : ownedCommunityIds.size > 0;
        case "community:export":
          return resourceId ? ownCommunities.has(resourceId) : ownCommunities.size > 0;
        case "property:export":
          return resourceId ? readablePropertyIds.has(resourceId) : readablePropertyIds.size > 0;
        case "owner:export":
          return resourceId ? ownOwners.has(resourceId) : ownOwners.size > 0;
        case "tenant:export":
          return resourceId
            ? !!tenant &&
                (ownOwners.has(tenant.ownerId) ||
                  activeTenantIds.has(tenant.id) ||
                  formerTenantIds.has(tenant.id))
            : ownOwners.size > 0 || activeTenantIds.size > 0 || formerTenantIds.size > 0;
        case "fee:export":
          return resourceId
            ? ownOwners.has(resourceId) || ownedCommunityIds.has(resourceId)
            : ownOwners.size > 0;
        case "document:export":
          return resourceId
            ? ownOwners.has(resourceId) ||
                ownCommunities.has(resourceId) ||
                readablePropertyIds.has(resourceId) ||
                readableTenantIds.has(resourceId)
            : ownOwners.size > 0 || activeTenantIds.size > 0 || formerTenantIds.size > 0;
        case "comm:export":
          return resourceId ? ownCommunities.has(resourceId) : ownCommunities.size > 0;
        default:
          return false;
      }
    }
    if (role.nombre !== "community_admin") return true;
    if (permission.startsWith("admin:")) return false;
    if (!resourceId) return assigned.size > 0;
    if (communityIds.has(resourceId)) return assigned.has(resourceId);
    if (owner) return [...(ownerCommunities.get(owner.id) || [])].some((id) => assigned.has(id));
    if (property) return assigned.has(property.communityId);
    if (tenant) return assigned.has(propertiesById.get(tenant.propertyId)?.communityId);
    return false;
  };
}

// Etiquetas legibles para los mensajes de «permiso insuficiente».
const ETIQUETAS_PERMISO = {
  "fee:read": "consultar cuotas propias o de comunidades asignadas",
  "fee:manage": "gestionar cuotas de comunidades asignadas",
  "fee:purge": "purgar recibos anulados permanentemente (borrado físico GDPR)",
  "community:read": "ver comunidades",
  "community:create": "crear comunidades",
  "community:edit": "editar comunidades",
  "community:manage": "administrar comunidades",
  "community:brand": "personalizar el estilo de las comunidades",
  "community:delete": "eliminar comunidades",
  "cascade-delete": "borrado en cascada de entidades con dependencias",
  "owner:read": "ver propietarios",
  "owner:create": "crear propietarios",
  "owner:manage": "administrar propietarios",
  "owner:edit": "editar propietarios",
  "owner:delete": "eliminar propietarios",
  "owner:documents:submit": "subir documentación propia",
  "owner:require-dni": "exigir DNI en la documentación de propietarios",
  "owner:require-bank-receipt": "exigir recibo bancario o certificado de titularidad en la documentación de propietarios",
  "owner:require-property-deed": "exigir copia de escritura del inmueble en la documentación de propietarios",
  "property:read": "ver inmuebles",
  "property:create": "crear inmuebles",
  "property:create:unassigned": "crear inmuebles sin propietarios",
  "property:manage": "administrar inmuebles",
  "property:delete": "eliminar inmuebles",
  "property:tax:ibi": "cargar recibos de IBI del inmueble",
  "property:tax:plusvalia": "cargar recibos de plusvalía del inmueble",
  "property:tax:basura": "cargar recibos de tasa de basura del inmueble",
  "property:tax:otros": "cargar otros impuestos y tasas del inmueble",
  "tenant:read": "ver inquilinos",
  "tenant:create": "crear inquilinos",
  "tenant:manage": "administrar inquilinos",
  "tenant:delete": "eliminar inquilinos",
  "tenant:history:read": "conservar el historial propio como antiguo inquilino",
  "tenant:require-dni": "exigir copia de DNI / NIE / CIF en la documentación de inquilinos",
  "tenant:require-contract": "exigir contrato de arrendamiento en la documentación de inquilinos",
  "document:read": "ver documentos",
  "document:upload": "subir documentos",
  "document:approve": "aprobar documentos",
  "document:delete": "eliminar documentos",
  "reports:read": "ver reportes",
  "audit:read": "ver la auditoría",
  "admin:users": "administrar usuarios",
  "user:invite": "invitar propietarios e inquilinos",
  "admin:roles": "administrar roles",
  "admin:settings": "administrar la configuración",
  "admin:providers": "configurar proveedores de comunicación",
  "admin:branding": "personalizar el estilo de la plataforma",
  "comm:participacion": "participar en Comunicación (comentar, votar y confirmar)",
  "comm:publicar": "publicar en Comunicación",
  "comm:moderar": "moderar Comunicación",
  "comm:eliminar": "eliminar publicaciones de Comunicación",
  "admin_notification:read": "ver el buzón del administrador",
  "admin_notification:delete": "eliminar notificaciones del buzón del administrador",
  "owner_notification:read": "ver el buzón de avisos",
  "owner_notification:send": "enviar avisos a propietarios",
  "owner_notification:delete": "eliminar avisos del buzón",
  "export:read": "exportar tablas e informes",
  "community:export": "exportar comunidades",
  "property:export": "exportar inmuebles",
  "owner:export": "exportar propietarios",
  "tenant:export": "exportar inquilinos",
  "fee:export": "exportar cuotas y recibos",
  "document:export": "exportar documentación",
  "comm:export": "exportar avisos de comunicación",
  "audit:export": "exportar el registro de auditoría",
  "reports:export": "exportar informes",
  "admin:export": "exportar usuarios y roles de administración",
};

export function etiquetaPermiso(permission) {
  return ETIQUETAS_PERMISO[permission] || permission;
}
