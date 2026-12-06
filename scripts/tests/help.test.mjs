import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import express from "express";

const directory = mkdtempSync(join(tmpdir(), "vecinos-help-"));
Object.assign(process.env, {
  APP_DATA_DIR: directory,
  APP_UPLOADS_DIR: join(directory, "uploads"),
  APP_REQUIRE_EXISTING_DB: "",
  APP_DEMO_DATA: "true",
  APP_DEMO_PROFILES: "true",
  NODE_ENV: "test",
});
let server;
const { db } = await import("../../src/db.js");
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(directory, { force: true, recursive: true });
});
const { createHelpReader } = await import("../../src/help.js");
const { helpArticles, helpCategories } = await import("../../src/help-catalog.js");
const { default: api } = await import("../../src/routes/index.js");
const { seedIfEmpty } = await import("../../src/seed.js");

const article = (id, visibility, extra = {}) => ({
  id,
  title: `Ayuda ${id}`,
  summary: `Resumen ${id}`,
  type: "guia",
  category: "residente",
  status: "published",
  body: [{ heading: "Consulta", paragraphs: ["Información de práctica con acentuación."] }],
  author: "Equipo QA",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  visibility,
  ...extra,
});
const categories = [
  { id: "residente", label: "Residentes" },
  { id: "privada", label: "Administración interna" },
];
const owner = { id: "vecino", rol: "user", activo: 1 };
const manager = { id: "manager", rol: "community_admin", activo: 1 };
const policy = {
  roles: [
    { nombre: "user", permisos: ["community:read", "property:read", "fee:read", "tenant:read"] },
    { nombre: "community_admin", permisos: ["community:read", "property:read", "fee:manage"] },
  ],
  communities: [{ id: "a", adminUserId: manager.id }, { id: "b" }],
  properties: [
    { id: "home", communityId: "a", ownerIds: ["own"] },
    { id: "next-door", communityId: "a", ownerIds: [] },
    { id: "rented", communityId: "b", ownerIds: [] },
  ],
  owners: [{ id: "own", userId: owner.id }],
  tenants: [{ id: "tenant", userId: owner.id, propertyId: "rented" }],
};

test("ayuda: scopes y permisos efectivos antes de buscar, generar categorías o abrir un enlace", () => {
  const reader = createHelpReader(categories, [
    article("general", { general: true }),
    article("propia", { roles: ["user"], permissions: ["fee:read"], propertyId: "home" }),
    article("vecino-ajeno", { propertyId: "next-door" }),
    article("alquiler", { permissions: ["property:read"], communityId: "b", propertyId: "rented" }),
    article("cobros-ajenos", { permissions: ["fee:read"], communityId: "b" }),
    article("gestor", { permissions: ["fee:manage"], communityId: "a" }, { category: "privada" }),
    article("scope-incoherente", { communityId: "a", propertyId: "rented" }),
    article("no-existe", { propertyId: "inexistente" }),
    article("borrador", { general: true }, { status: "draft" }),
    article("archivo", { general: true }, { status: "archived" }),
  ]);
  assert.deepEqual(reader.list(null, policy), { categories: [], articles: [] });
  const result = reader.list(owner, policy, { q: "consulta acentuacion" });
  assert.deepEqual(result.categories, [categories[0]]);
  assert.deepEqual(
    result.articles.map(({ id }) => id),
    ["general", "propia", "alquiler"],
  );
  assert.equal(Object.hasOwn(result.articles[0], "body"), false);
  assert.deepEqual(reader.list(owner, policy, { category: "privada", q: "gestor" }).articles, []);
  for (const id of [
    "gestor",
    "cobros-ajenos",
    "vecino-ajeno",
    "scope-incoherente",
    "no-existe",
    "borrador",
    "archivo",
  ])
    assert.equal(reader.get(owner, policy, id), null, id);
  assert.match(reader.get(owner, policy, "alquiler").body[0].paragraphs[0], /acentuación/);
  assert.deepEqual(
    reader.list(manager, policy).articles.map(({ id }) => id),
    ["general", "vecino-ajeno", "gestor"],
  );
  const revoked = {
    ...policy,
    roles: policy.roles.map((role) => ({
      ...role,
      permisos: role.permisos.filter((permission) => permission !== "fee:manage"),
    })),
  };
  assert.equal(reader.get(manager, revoked, "gestor"), null);
});

test("ayuda: no admite artículos sin visibilidad explícita o con permisos desconocidos", () => {
  for (const invalid of [
    undefined,
    {},
    { general: false },
    { general: true, roles: ["user"] },
    { permissions: [] },
    { permissions: ["not:a:permission"] },
  ])
    assert.throws(
      () => createHelpReader(categories, [article("invalido", invalid)]),
      /visibilidad/,
    );
});

test("ayuda API: sesión, contenido publicado, búsqueda privada y revocación en la próxima consulta", async () => {
  seedIfEmpty();
  // El censo extendido no se carga en NODE_ENV=test. Vincular aquí una ficha
  // de alquiler adicional a la cuenta demo que ya tiene perfil de propietario.
  db.prepare(
    `INSERT INTO tenants(id, name, surname, propertyId, userId)
     VALUES ('qa-help-tenant', 'Perfil', 'Auxiliar', 'prop-seed-1',
       (SELECT id FROM users WHERE usuario='urucpci1'))`,
  ).run();
  const app = express();
  app.use(express.json(), api);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  async function get(path, cookie = "") {
    const response = await fetch(`${base}${path}`, { headers: { Cookie: cookie } });
    return {
      status: response.status,
      cache: response.headers.get("cache-control"),
      data: await response.json(),
    };
  }
  async function signin(usuario) {
    const response = await fetch(`${base}/auth/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usuario, password: usuario }),
    });
    assert.equal(response.status, 200);
    await response.json();
    return response.headers.get("set-cookie").split(";")[0];
  }
  const restricted = helpArticles.find(
    ({ visibility, status }) =>
      status === "published" && visibility.permissions?.includes("fee:manage") && !visibility.roles,
  );
  assert.ok(restricted, "El catálogo debe tener una guía de gestión de cuotas");
  assert.equal((await get("/help")).status, 401);
  assert.equal((await get(`/help/${restricted.id}`)).status, 401);
  const [staff, resident, tenant, noProfile, dual] = await Promise.all(
    ["ca1", "urucp1", "uruci1", "urusp1", "urucpci1"].map(signin),
  );
  const detail = await get(`/help/${restricted.id}`, staff);
  assert.equal(detail.status, 200);
  assert.equal(detail.cache, "no-store");
  assert.ok(detail.data.body.length);
  assert.equal(Object.hasOwn(detail.data, "visibility"), false);
  for (const cookie of [resident, tenant, noProfile, dual]) {
    const hidden = await get(`/help/${restricted.id}`, cookie);
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden, await get("/help/no-existe", cookie));
    const list = await get("/help", cookie);
    assert.equal(list.status, 200);
    assert.equal(list.cache, "no-store");
    assert.ok(list.data.articles.length);
    assert.ok(!list.data.articles.some(({ id }) => id === restricted.id));
    const search = await get(`/help?${new URLSearchParams({ q: restricted.title })}`, cookie);
    assert.deepEqual(search.data.articles, []);
  }
  assert.ok((await get("/help", staff)).data.articles.some(({ id }) => id === restricted.id));
  const rental = "/help/consultar-mi-contrato-de-alquiler";
  const fees = "/help/consultar-mis-cuotas";
  assert.equal((await get(rental, resident)).status, 404);
  assert.equal((await get(rental, tenant)).status, 200);
  assert.equal((await get(fees, tenant)).status, 404);
  assert.equal((await get(rental, dual)).status, 200);
  assert.equal((await get(fees, dual)).status, 200);
  assert.ok(
    (await get("/help", resident)).data.articles.length >
      (await get("/help", noProfile)).data.articles.length,
  );
  assert.equal((await get("/help?q[]=invalid", staff)).status, 400);
  const empty = await get("/help?q=sin-coincidencias-qa", staff);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.articles, []);
  // La cookie no cambia; la política se reconstruye con la nueva asignación.
  db.prepare(
    "UPDATE communities SET adminUserId='' WHERE adminUserId=(SELECT id FROM users WHERE usuario='ca1')",
  ).run();
  assert.equal((await get(`/help/${restricted.id}`, staff)).status, 404);
  assert.ok(!(await get("/help", staff)).data.articles.some(({ id }) => id === restricted.id));
  assert.ok(helpCategories.length);
});
