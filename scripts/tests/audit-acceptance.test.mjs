import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

import { PERMISSIONS } from "../../public/js/permissions.js";
import { PERMISOS_CATALOGO } from "../../public/js/permissions-catalog.js";
import {
  ownerPropertyEditingLocked,
  ownershipChanged,
  ownerSavedMessage,
} from "../../public/js/owner-self-service.js";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-audit-acceptance-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";

const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { default: router } = await import("../../src/routes/index.js");
const { materialize } = await import("../../src/communication-store.js");

let server;
let base;
let admin;
let owner;

const AUDITED_PERMISSIONS = [
  "fee:purge",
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

function client() {
  let cookie = "";
  return async (route, method = "GET", body) => {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const response = await fetch(base + route, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined || isForm ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    if (response.headers.get("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data, headers: response.headers };
  };
}

const now = () => new Date().toISOString();
const later = (hours = 48) => new Date(Date.now() + hours * 3600000).toISOString();

function pollPayload(extra = {}) {
  return {
    communityId: "com-seed-1",
    type: "notice",
    title: "Votación de aceptación",
    body: "Consulta de prueba de la auditoría.",
    priority: "normal",
    status: "published",
    publishAt: now(),
    startsAt: "",
    endsAt: "",
    archiveAt: "",
    audience: { mode: "all", ownerIds: [], tenantIds: [], propertyIds: [] },
    channels: [],
    commentsEnabled: false,
    receiptRequired: false,
    reminderMinutes: 0,
    pinned: false,
    meeting: null,
    poll: {
      type: "vote",
      electorate: "owners",
      question: "¿Apruebas la propuesta?",
      options: ["Sí", "No"],
      multiple: false,
      resultsLive: true,
      closesAt: later(),
      closed: false,
    },
    ...extra,
  };
}

function setCoefficients(values) {
  const update = db.prepare("UPDATE properties SET participationCoef=? WHERE id=?");
  for (const [id, value] of values) update.run(value, id);
}

function balancedCoefficients(properties) {
  const unit = Math.floor(1000000 / properties.length);
  let remaining = 1000000;
  return properties.map((property, index) => {
    const weight =
      index === properties.length - 1
        ? remaining
        : Math.min(unit, remaining - (properties.length - index - 1));
    remaining -= weight;
    return [property.id, (weight / 10000).toFixed(4)];
  });
}

before(async () => {
  const app = express();
  app.use(express.json({ limit: "60mb" }));
  app.use("/api", router);
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  admin = client();
  owner = client();
  assert.equal(
    (await admin("/auth/signin", "POST", { usuario: "super_admin", password: "super_admin" }))
      .status,
    200,
  );
  assert.equal(
    (await owner("/auth/signin", "POST", { usuario: "urucp1", password: "urucp1" })).status,
    200,
  );
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  assert.ok(path.basename(directory).startsWith("penarrubia-audit-acceptance-"));
  rmSync(directory, { recursive: true, force: true });
});

test("H-01: el catálogo de roles cubre todos los permisos del sistema sin duplicados", () => {
  const keys = PERMISOS_CATALOGO.map((permission) => permission.key);
  assert.equal(new Set(keys).size, keys.length, "el catálogo no debe repetir permisos");
  assert.equal(keys.length, PERMISSIONS.length, "el catálogo debe cubrir la política completa");
  for (const permission of PERMISSIONS)
    assert.ok(keys.includes(permission), `falta en el catálogo: ${permission}`);
});

test("H-01: guardar un rol conserva los 12 permisos antes invisibles", async () => {
  const created = await admin("/admin/roles", "POST", {
    nombre: "Aceptación exportaciones",
    descripcion: "Rol temporal de la prueba de aceptación",
    permisos: AUDITED_PERMISSIONS,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.deepEqual([...created.data.permisos].sort(), [...AUDITED_PERMISSIONS].sort());

  const saved = await admin(`/admin/roles/${created.data.id}`, "PUT", {
    ...created.data,
    permisos: [...AUDITED_PERMISSIONS, "owner:read"],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  for (const permission of AUDITED_PERMISSIONS)
    assert.ok(saved.data.permisos.includes(permission), `se perdió ${permission}`);

  // El guardado de la interfaz envía exactamente las casillas del catálogo.
  const fromUi = await admin(`/admin/roles/${created.data.id}`, "PUT", {
    ...saved.data,
    permisos: PERMISOS_CATALOGO.map((permission) => permission.key),
  });
  assert.equal(fromUi.status, 200, JSON.stringify(fromUi.data));
  assert.equal(fromUi.data.permisos.length, PERMISSIONS.length);
  for (const permission of PERMISSIONS)
    assert.ok(fromUi.data.permisos.includes(permission), `el guardado perdió ${permission}`);

  assert.equal((await admin(`/admin/roles/${created.data.id}`, "DELETE")).status, 200);
});

test("NEW-002: solo el superadministrador gestiona roles y cuentas de superadministrador", async () => {
  const role = await admin("/admin/roles", "POST", {
    nombre: "Gestión de cuentas",
    descripcion: "Rol temporal de la prueba de jerarquía",
    permisos: ["admin:users", "admin:roles", "community:read"],
  });
  assert.equal(role.status, 201, JSON.stringify(role.data));
  const usuario = `gestor_${Date.now().toString(36)}`;
  const created = await admin("/admin/users", "POST", {
    nombre: "Gestor",
    apellido: "Prueba",
    usuario,
    email: `${usuario}@example.com`,
    password: "clave-segura-123",
    rol: "Gestión de cuentas",
    activo: true,
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const gestor = client();
  assert.equal(
    (await gestor("/auth/signin", "POST", { usuario, password: "clave-segura-123" })).status,
    200,
  );

  // Administrar definiciones de roles queda fuera de su alcance aunque el rol
  // personalizado incluya admin:roles en el futuro.
  assert.equal((await gestor("/admin/roles", "POST", { nombre: "Otro", permisos: [] })).status, 403);
  const superRole = db.prepare("SELECT id FROM roles WHERE nombre='super_admin'").get();
  assert.equal(
    (await gestor(`/admin/roles/${superRole.id}`, "PUT", { nombre: "super_admin", permisos: [] }))
      .status,
    403,
  );

  // Puede crear cuentas normales, pero no elevar a superadministrador ni tocar
  // la cuenta existente de superadministrador.
  const normal = await gestor("/admin/users", "POST", {
    usuario: `normal_${Date.now().toString(36)}`,
    email: `normal_${Date.now().toString(36)}@example.com`,
    password: "clave-segura-123",
    rol: "user",
    activo: true,
  });
  assert.equal(normal.status, 201, JSON.stringify(normal.data));
  assert.equal(
    (
      await gestor("/admin/users", "POST", {
        usuario: `intruso_${Date.now().toString(36)}`,
        email: `intruso_${Date.now().toString(36)}@example.com`,
        password: "clave-segura-123",
        rol: "super_admin",
        activo: true,
      })
    ).status,
    403,
  );
  const superUser = db.prepare("SELECT id FROM users WHERE usuario='super_admin'").get();
  assert.equal(
    (
      await gestor(`/admin/users/${superUser.id}`, "PUT", {
        usuario: "super_admin",
        rol: "user",
        activo: true,
      })
    ).status,
    403,
  );
  assert.equal((await gestor(`/admin/users/${superUser.id}`, "DELETE")).status, 403);

  assert.equal((await admin(`/admin/users/${created.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/users/${normal.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/roles/${role.data.id}`, "DELETE")).status, 200);
});

test("H-01: los permisos de impuestos del inmueble se asignan por rol", async () => {
  const role = await admin("/admin/roles", "POST", {
    nombre: "Impuestos limitados",
    descripcion: "Rol temporal de la prueba de aceptación",
    permisos: ["property:read", "property:tax:ibi"],
  });
  assert.equal(role.status, 201, JSON.stringify(role.data));
  assert.deepEqual([...role.data.permisos].sort(), ["property:read", "property:tax:ibi"]);

  const saved = await admin(`/admin/roles/${role.data.id}`, "PUT", {
    ...role.data,
    permisos: ["property:read", "property:tax:ibi", "property:tax:basura"],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.ok(saved.data.permisos.includes("property:tax:ibi"));
  assert.ok(saved.data.permisos.includes("property:tax:basura"));
  assert.ok(!saved.data.permisos.includes("property:tax:plusvalia"));
  assert.equal((await admin(`/admin/roles/${role.data.id}`, "DELETE")).status, 200);
});

test("H-01: un rol con owner:require-dni no guarda el propietario sin DNI", async () => {
  const role = await admin("/admin/roles", "POST", {
    nombre: "Altas con DNI obligatorio",
    descripcion: "Rol temporal de la prueba de aceptación",
    permisos: ["owner:read", "owner:create", "owner:require-dni"],
  });
  assert.equal(role.status, 201, JSON.stringify(role.data));
  const user = await admin("/admin/users", "POST", {
    usuario: "altas-con-dni",
    rol: role.data.id,
    password: "temporary-password",
  });
  assert.equal(user.status, 201, JSON.stringify(user.data));
  const request = client();
  assert.equal(
    (
      await request("/auth/signin", "POST", {
        usuario: "altas-con-dni",
        password: "temporary-password",
      })
    ).status,
    200,
  );
  const payload = {
    name: "Requisito",
    surname: "Documental",
    dni: "87654321X",
    phone: "612345679",
    email: "requisito.documental@example.test",
    address: "Calle de prueba 1",
    city: "Madrid",
  };
  const denied = await request("/owners", "POST", payload);
  assert.equal(denied.status, 400, JSON.stringify(denied.data));
  assert.match(denied.data.error, /Faltan documentos obligatorios/);
  assert.match(denied.data.error, /Copia de DNI/);

  const allowed = await request("/owners", "POST", {
    ...payload,
    documents: {
      dni: { fileName: "dni.pdf", dataUrl: "data:application/pdf;base64,JVBERi0xLjQKJSVFT0Y=" },
    },
  });
  assert.equal(allowed.status, 201, JSON.stringify(allowed.data));
  assert.equal((await admin(`/owners/${allowed.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/users/${user.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/roles/${role.data.id}`, "DELETE")).status, 200);
});

test("H-01b: un DNI en la biblioteca también satisface el requisito", async () => {
  const created = await admin("/owners", "POST", {
    name: "Biblioteca",
    surname: "Documental",
    dni: "87654322B",
    phone: "612345680",
    email: "biblioteca.documental@example.test",
    address: "Calle de prueba 2",
    city: "Madrid",
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));

  const form = new FormData();
  form.append("entityType", "owner");
  form.append("entityId", created.data.id);
  form.append("category", "document");
  form.append(
    "files",
    new Blob(["%PDF-1.4\n%%EOF\n"], { type: "application/pdf" }),
    "DNI_anverso.pdf",
  );
  const uploaded = await admin("/documents", "POST", form);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));

  const role = await admin("/admin/roles", "POST", {
    nombre: "Biblioteca con DNI obligatorio",
    descripcion: "Rol temporal de la prueba de aceptación",
    permisos: ["owner:read", "owner:create", "owner:manage", "owner:require-dni"],
  });
  assert.equal(role.status, 201, JSON.stringify(role.data));
  const user = await admin("/admin/users", "POST", {
    usuario: "biblioteca-con-dni",
    rol: role.data.id,
    password: "temporary-password",
  });
  assert.equal(user.status, 201, JSON.stringify(user.data));
  const request = client();
  assert.equal(
    (
      await request("/auth/signin", "POST", {
        usuario: "biblioteca-con-dni",
        password: "temporary-password",
      })
    ).status,
    200,
  );

  const current = await request(`/owners/${created.data.id}`);
  assert.equal(current.status, 200, JSON.stringify(current.data));
  const saved = await request(`/owners/${created.data.id}`, "PUT", {
    ...current.data,
    documents: {},
    version: current.data.version,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  assert.equal((await admin(`/owners/${created.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/users/${user.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/roles/${role.data.id}`, "DELETE")).status, 200);
});

test("H-02: property:tax:ibi alcanza para gestionar el recibo de IBI", async () => {
  const property = db
    .prepare("SELECT id FROM properties WHERE communityId = ? ORDER BY id")
    .get("com-seed-1");
  assert.ok(property);
  const role = await admin("/admin/roles", "POST", {
    nombre: "Impuestos IBI",
    descripcion: "Rol temporal de la prueba de aceptación",
    permisos: ["property:read", "property:tax:ibi"],
  });
  assert.equal(role.status, 201, JSON.stringify(role.data));
  const user = await admin("/admin/users", "POST", {
    usuario: "impuestos-ibi",
    rol: role.data.id,
    password: "temporary-password",
  });
  assert.equal(user.status, 201, JSON.stringify(user.data));
  const request = client();
  assert.equal(
    (
      await request("/auth/signin", "POST", {
        usuario: "impuestos-ibi",
        password: "temporary-password",
      })
    ).status,
    200,
  );

  const yearFolder = await request("/documents/folders", "POST", {
    entityType: "property",
    entityId: property.id,
    category: "tax",
    name: "2099",
  });
  assert.equal(yearFolder.status, 201, JSON.stringify(yearFolder.data));
  const otherType = await request("/documents/folders", "POST", {
    entityType: "property",
    entityId: property.id,
    category: "tax",
    name: "Plusvalía",
    parentId: yearFolder.data.id,
  });
  assert.equal(otherType.status, 403, JSON.stringify(otherType.data));
  const typeFolder = await request("/documents/folders", "POST", {
    entityType: "property",
    entityId: property.id,
    category: "tax",
    name: "IBI",
    parentId: yearFolder.data.id,
  });
  assert.equal(typeFolder.status, 201, JSON.stringify(typeFolder.data));

  const form = new FormData();
  form.append("entityType", "property");
  form.append("entityId", property.id);
  form.append("category", "tax");
  form.append("folderId", typeFolder.data.id);
  form.append(
    "files",
    new Blob(["%PDF-1.4\n%%EOF\n"], { type: "application/pdf" }),
    "IBI_2099.pdf",
  );
  const uploaded = await request("/documents", "POST", form);
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data));
  const deleted = await request(`/documents/${uploaded.data[0].id}`, "DELETE");
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));

  assert.equal(
    (await admin(`/documents/folders/${yearFolder.data.id}?confirm=1`, "DELETE")).status,
    200,
  );
  assert.equal((await admin(`/admin/users/${user.data.id}`, "DELETE")).status, 200);
  assert.equal((await admin(`/admin/roles/${role.data.id}`, "DELETE")).status, 200);
});

test("R-01: una votación por coeficiente no se crea con el censo incompleto", async () => {
  const properties = db
    .prepare("SELECT id, participationCoef FROM properties WHERE communityId=? ORDER BY id")
    .all("com-seed-1");
  assert.ok(properties.length >= 2);
  const original = properties.map((property) => [property.id, property.participationCoef]);
  const balanced = balancedCoefficients(properties);
  setCoefficients(balanced);

  try {
    setCoefficients([[properties[0].id, "0.0000"]]);
    const incomplete = await admin("/communications/posts", "POST", pollPayload());
    assert.equal(incomplete.status, 400, JSON.stringify(incomplete.data));
    assert.match(incomplete.data.error, /coeficiente válido|coeficientes suman/i);

    setCoefficients(balanced);
    const complete = await admin(
      "/communications/posts",
      "POST",
      pollPayload({ title: "Votación con censo completo" }),
    );
    assert.equal(complete.status, 201, JSON.stringify(complete.data));
    assert.equal(complete.data.poll.type, "vote");
    assert.match(complete.data.pollRule, /coeficiente/i);

    const ballot = await owner(`/communications/posts/${complete.data.id}/ballot`, "POST", {
      choices: [0],
    });
    assert.equal(ballot.status, 201, JSON.stringify(ballot.data));
  } finally {
    setCoefficients(original);
  }
});

test("H-02: el autoservicio bloquea la titularidad y no confirma un cambio inexistente", async () => {
  assert.equal(ownerPropertyEditingLocked({ activeRole: "owner" }), true);
  assert.equal(ownerPropertyEditingLocked({ activeRole: "admin" }), false);
  assert.equal(ownerPropertyEditingLocked({ readOnly: true, activeRole: "admin" }), true);
  assert.equal(
    ownershipChanged({
      originalIds: ["prop-seed-1"],
      currentIds: ["prop-seed-1"],
      originalPercentages: { "prop-seed-1": 100 },
      currentPercentages: { "prop-seed-1": 50 },
    }),
    true,
  );
  assert.equal(
    ownershipChanged({
      originalIds: ["prop-seed-1"],
      currentIds: ["prop-seed-1"],
      originalPercentages: { "prop-seed-1": 100 },
      currentPercentages: { "prop-seed-1": 100 },
    }),
    false,
  );
  assert.equal(
    ownerSavedMessage({ isEditing: true, isOwner: true }),
    "Datos personales actualizados.",
  );
  assert.equal(ownerSavedMessage({ isEditing: true, isOwner: false }), "Propietario actualizado.");

  const property = (await admin("/properties/prop-seed-1")).data;
  const before = (await owner("/owners/own-seed-1")).data;
  const changed = await owner("/owners/own-seed-1", "PUT", {
    ...before,
    propertyIds: ["prop-seed-2"],
    propertyShares: [{ propertyId: "prop-seed-2", percentage: 50 }],
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const after = (await admin("/properties/prop-seed-1")).data;
  assert.deepEqual(after.ownerPercentages, property.ownerPercentages);
});
