import { PERMISSIONS } from "../public/js/permissions.js";
import { allowed } from "./security.js";

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const types = ["faq", "guia", "tutorial", "documentacion"];
const statuses = ["draft", "published", "archived"];
const permissionNames = new Set(PERMISSIONS);
const string = (value) => typeof value === "string" && value.trim().length > 0;
const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const distinct = (rows) => new Set(rows.map(({ id }) => id)).size === rows.length;

function validVisibility(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (value.general === true) return keys.length === 1;
  if (
    !keys.length ||
    keys.some(
      (key) => !["roles", "permissions", "communityId", "propertyId", "profile"].includes(key),
    )
  )
    return false;
  return keys.every((key) => {
    const entry = value[key];
    if (key === "profile") return entry === "tenant";
    if (key === "roles" || key === "permissions")
      return (
        Array.isArray(entry) &&
        entry.length > 0 &&
        entry.every((part) => (key === "roles" ? string(part) : permissionNames.has(part)))
      );
    return string(entry);
  });
}

function validateCatalog(categories, articles) {
  const categoryIds = new Set(categories.map(({ id }) => id));
  if (
    !distinct(categories) ||
    categories.some(({ id, label }) => !string(id) || !slug.test(id) || !string(label))
  )
    throw new Error("Categorías de ayuda no válidas.");
  if (
    !distinct(articles) ||
    articles.some(
      ({
        id,
        title,
        summary,
        category,
        type,
        status,
        visibility,
        body,
        author,
        createdAt,
        updatedAt,
      }) =>
        !string(id) ||
        !slug.test(id) ||
        !string(title) ||
        !string(summary) ||
        !categoryIds.has(category) ||
        !types.includes(type) ||
        !statuses.includes(status) ||
        !validVisibility(visibility) ||
        !string(author) ||
        !date(createdAt) ||
        !date(updatedAt) ||
        !Array.isArray(body) ||
        !body.length ||
        body.some(
          (section) =>
            !section ||
            !string(section.heading) ||
            !Array.isArray(section.paragraphs) ||
            !section.paragraphs.length ||
            !section.paragraphs.every(string),
        ),
    )
  )
    throw new Error("Artículos de ayuda no válidos: revisa contenido y metadatos de visibilidad.");
}

const normalize = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es-ES");
const summaryOf = ({ id, title, summary, category, type }) => ({
  id,
  title,
  summary,
  category,
  type,
});

function canRead(article, user, policy) {
  if (!user?.activo || article.status !== "published") return false;
  const { general, roles, permissions, communityId, propertyId, profile } = article.visibility;
  if (general) return true;
  if (roles) {
    const role = policy.roles.find(({ id, nombre }) => id === user.rol || nombre === user.rol);
    if (!role || !roles.some((entry) => entry === role.id || entry === role.nombre)) return false;
  }
  const property = propertyId && policy.properties.find(({ id }) => id === propertyId);
  if (propertyId && (!property || !allowed(user, "property:read", propertyId, policy)))
    return false;
  if (property && communityId && property.communityId !== communityId) return false;
  const scope = communityId || property?.communityId || "";
  if (
    scope &&
    (!policy.communities.some(({ id }) => id === scope) ||
      !allowed(user, "community:read", scope, policy))
  )
    return false;
  if (profile === "tenant") {
    const units = new Set(
      policy.properties
        .filter(
          (entry) =>
            (!propertyId || entry.id === propertyId) && (!scope || entry.communityId === scope),
        )
        .map(({ id }) => id),
    );
    if (
      !policy.tenants.some(
        (tenant) =>
          tenant.userId === user.id &&
          ((!propertyId && !scope) || units.has(tenant.propertyId)) &&
          allowed(user, "tenant:read", tenant.id, policy),
      )
    )
      return false;
  }
  return (
    !permissions ||
    permissions.every((permission) => {
      // Cuotas, comunicaciones e informes se autorizan por comunidad aun al
      // documentar una unidad concreta. El acceso a la unidad ya se verificó.
      const communityPermission = /^(community|comm|fee|reports):/.test(permission);
      return allowed(
        user,
        permission,
        (communityPermission ? scope : propertyId || scope) || "",
        policy,
      );
    })
  );
}

export function createHelpReader(categories, articles) {
  validateCatalog(categories, articles);
  return {
    list(user, policy, { q = "", category = "" } = {}) {
      const visible = articles.filter((article) => canRead(article, user, policy));
      const visibleCategories = new Set(visible.map((article) => article.category));
      const terms = normalize(q).trim().split(/\s+/).filter(Boolean);
      return {
        categories: categories.filter(({ id }) => visibleCategories.has(id)),
        articles: visible
          .filter((article) => {
            if (category && article.category !== category) return false;
            if (!terms.length) return true;
            const text = normalize(
              [
                article.title,
                article.summary,
                ...article.body.flatMap(({ heading, paragraphs }) => [heading, ...paragraphs]),
              ].join(" "),
            );
            return terms.every((term) => text.includes(term));
          })
          .map(summaryOf),
      };
    },
    get(user, policy, id) {
      const article = articles.find((entry) => entry.id === id);
      if (!article || !canRead(article, user, policy)) return null;
      return { ...summaryOf(article), body: article.body };
    },
  };
}
