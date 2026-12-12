import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-deletion-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
process.env.APP_PUBLIC_URL = "http://localhost:3000";
// Las pruebas no hablan con Postgres: la purga del historial se inyecta.
delete process.env.DATABASE_URL;
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { default: router } = await import("../../src/routes/index.js");
const { deleteAccount, approveDeletionRequest } = await import("../../src/account-deletion.js");

const app = express();
app.use("/api", router);
app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));

// Express real sobre objetos HTTP en memoria: misma tubería que producción sin red.
function request(url, method = "GET", body, cookie = "", headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, done) {
        done();
      },
    });
    const req = new IncomingMessage(socket);
    req.url = `/api${url}`;
    req.method = method;
    req.headers = { host: "localhost:3000", cookie, ...headers };
    req.body = body;
    const res = new ServerResponse(req);
    res.end = (chunk) => {
      try {
        res.emit("finish");
        resolve({
          status: res.statusCode,
          data: chunk ? JSON.parse(String(chunk)) : null,
          cookie: String(res.getHeader("set-cookie") || "").split(";")[0],
        });
      } catch (error) {
        reject(error);
      }
      socket.destroy();
      return res;
    };
    app.handle(req, res, (error) => reject(error || new Error("Ruta sin respuesta")));
  });
}

const signin = (usuario) =>
  request("/auth/signin", "POST", { usuario, password: usuario }).then((res) => {
    assert.equal(res.status, 200, `No se pudo iniciar sesión como ${usuario}`);
    return res.cookie;
  });
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const userId = (usuario) => db.prepare("SELECT id FROM users WHERE usuario=?").get(usuario)?.id;
const userRow = (id) => db.prepare("SELECT * FROM users WHERE id=?").get(id);
const requestRow = (id) => db.prepare("SELECT * FROM account_deletion_requests WHERE id=?").get(id);
const createUser = async (admin, usuario) => {
  const created = await request(
    "/admin/users",
    "POST",
    {
      nombre: "Cuenta",
      apellido: usuario,
      usuario,
      email: `${usuario}@example.test`,
      rol: "user",
      password: "clave-de-prueba-123",
    },
    admin,
  );
  assert.equal(created.status, 201, `No se pudo crear ${usuario}`);
  return created.data.id;
};

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("la baja exige la contraseña actual y no registra solicitudes con credenciales erróneas", async () => {
  const cookie = await signin("urusp1");
  const empty = await request("/auth/deletion-request", "POST", {}, cookie);
  assert.equal(empty.status, 401);
  const wrong = await request("/auth/deletion-request", "POST", { password: "otra-cosa" }, cookie);
  assert.equal(wrong.status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM account_deletion_requests").get().n, 0);
});

test("un titular solicita la baja, la ve pendiente y la administración la recibe", async () => {
  const cookie = await signin("urusp1");
  const created = await request(
    "/auth/deletion-request",
    "POST",
    { password: "urusp1", reason: "Ya no uso la plataforma" },
    cookie,
  );
  assert.equal(created.status, 201);
  assert.equal(created.data.request.state, "pending");
  assert.equal(created.data.request.reason, "Ya no uso la plataforma");

  const own = await request("/auth/deletion-request", undefined, undefined, cookie);
  assert.equal(own.status, 200);
  assert.equal(own.data.request.state, "pending");

  const duplicate = await request("/auth/deletion-request", "POST", { password: "urusp1" }, cookie);
  assert.equal(duplicate.status, 409);

  // Gestión de usuarios: por defecto solo el superadministrador tiene admin:users.
  const admin = await signin("super_admin");
  const queue = await request("/admin/users/deletion-requests", undefined, undefined, admin);
  assert.equal(queue.status, 200);
  assert.equal(queue.data.requests.length, 1);
  const item = queue.data.requests[0];
  assert.equal(item.state, "pending");
  assert.equal(item.usuario, "urusp1");
  assert.equal(item.reason, "Ya no uso la plataforma");
  assert.equal(item.userId, userId("urusp1"));
});

test("el titular puede cancelar su solicitud y volver a enviarla", async () => {
  const cookie = await signin("urusp1");
  const cancelled = await request("/auth/deletion-request", "DELETE", undefined, cookie);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.request.state, "cancelled");

  const again = await request("/auth/deletion-request", "POST", { password: "urusp1" }, cookie);
  assert.equal(again.status, 201);
  assert.equal(again.data.request.state, "pending");
});

test("la administración rechaza con una nota que el titular puede leer", async () => {
  const admin = await signin("super_admin");
  const cookie = await signin("urusp1");
  const pending = await request("/auth/deletion-request", undefined, undefined, cookie);
  const missingNote = await request(
    `/admin/users/deletion-requests/${pending.data.request.id}/reject`,
    "POST",
    { note: " " },
    admin,
  );
  assert.equal(missingNote.status, 400);
  const rejected = await request(
    `/admin/users/deletion-requests/${pending.data.request.id}/reject`,
    "POST",
    { note: "Falta desvincular la ficha de propietario" },
    admin,
  );
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.request.state, "rejected");

  const own = await request("/auth/deletion-request", undefined, undefined, cookie);
  assert.equal(own.data.request.state, "rejected");
  assert.equal(own.data.request.resolutionNote, "Falta desvincular la ficha de propietario");
  // La cuenta sigue activa y puede seguir iniciando sesión.
  assert.ok(userRow("user-urusp1").activo);
  await signin("urusp1");
});

test("no se puede aprobar la baja de una cuenta con perfil de propietario", async () => {
  const admin = await signin("super_admin");
  const cookie = await signin("urucp1");
  const created = await request("/auth/deletion-request", "POST", { password: "urucp1" }, cookie);
  assert.equal(created.status, 201);
  const blocked = await request(
    `/admin/users/deletion-requests/${created.data.request.id}/approve`,
    "POST",
    { resolutionNote: "La baja no puede aprobarse mientras haya un perfil asociado." },
    admin,
  );
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /perfil de propietario/);
  assert.ok(userRow("user-urucp1"));
  assert.equal(requestRow(created.data.request.id).state, "pending");
});

test("no se puede aprobar la baja del último superadministrador", async () => {
  const cookie = await signin("super_admin");
  const created = await request(
    "/auth/deletion-request",
    "POST",
    { password: "super_admin" },
    cookie,
  );
  assert.equal(created.status, 201);
  const blocked = await request(
    `/admin/users/deletion-requests/${created.data.request.id}/approve`,
    "POST",
    { resolutionNote: "La baja no puede aprobarse si es el último superadministrador." },
    cookie,
  );
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /al menos un superadministrador activo/);
  assert.ok(userRow(userId("super_admin")));
});

test("la cola de bajas exige el permiso de usuarios", async () => {
  const cookie = await signin("urucp1");
  const list = await request("/admin/users/deletion-requests", undefined, undefined, cookie);
  assert.equal(list.status, 403);
  // El administrador general tampoco gestiona cuentas: solo admin:users puede.
  const general = await signin("admin");
  const denied = await request("/admin/users/deletion-requests", undefined, undefined, general);
  assert.equal(denied.status, 403);
  const pending = db
    .prepare("SELECT id FROM account_deletion_requests WHERE state='pending' LIMIT 1")
    .get();
  const approve = await request(
    `/admin/users/deletion-requests/${pending.id}/approve`,
    "POST",
    undefined,
    cookie,
  );
  assert.equal(approve.status, 403);
});

test("aprobar la baja elimina la cuenta, sus sesiones y sus datos de recuperación", async () => {
  const cookie = await signin("urusp1");
  const email = userRow("user-urusp1").email;
  // Restos de otras funciones que también contienen datos de la cuenta.
  db.prepare(
    "INSERT INTO password_recovery_mail (id,userId,tokenHash,payload,state,createdAt) VALUES ('mail-1',?,?,'{}','pending',?)",
  ).run("user-urusp1", sha256("token"), Date.now());
  db.prepare(
    "INSERT INTO password_recovery_requests (emailHash,requestedAt) VALUES (?,?) ON CONFLICT(emailHash) DO UPDATE SET requestedAt=excluded.requestedAt",
  ).run(sha256(email.trim().toLowerCase()), Date.now());

  const created = await request(
    "/auth/deletion-request",
    "POST",
    { password: "urusp1", reason: "Baja definitiva" },
    cookie,
  );
  assert.equal(created.status, 201);
  const rights = await request(
    "/auth/rights-requests",
    "POST",
    { type: "access", password: "urusp1", details: "Detalle personal que no debe sobrevivir" },
    cookie,
  );
  assert.equal(rights.status, 201, JSON.stringify(rights.data));

  const admin = await signin("super_admin");
  const missingNote = await request(
    `/admin/users/deletion-requests/${created.data.request.id}/approve`,
    "POST",
    undefined,
    admin,
  );
  assert.equal(missingNote.status, 400);
  const approved = await request(
    `/admin/users/deletion-requests/${created.data.request.id}/approve`,
    "POST",
    {
      resolutionNote:
        "La solicitud de baja ha sido aprobada y los datos personales se suprimirán conforme a la normativa aplicable.",
    },
    admin,
  );
  assert.equal(approved.status, 200);
  assert.deepEqual(approved.data, { ok: true });
  assert.equal(
    requestRow(created.data.request.id).resolutionNote,
    "La solicitud de baja ha sido aprobada y los datos personales se suprimirán conforme a la normativa aplicable.",
  );

  assert.equal(userRow("user-urusp1"), undefined);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sessions WHERE userId='user-urusp1'").get().n, 0);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM password_recovery_mail WHERE userId='user-urusp1'").get().n,
    0,
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) n FROM password_recovery_requests WHERE emailHash=?")
      .get(sha256(email.trim().toLowerCase())).n,
    0,
  );
  const resolved = requestRow(created.data.request.id);
  assert.equal(resolved.state, "approved");
  assert.equal(resolved.reason, "");
  assert.equal(
    db.prepare("SELECT details FROM privacy_rights_requests WHERE id=?").get(rights.data.request.id)
      .details,
    "",
  );

  const expired = await request("/auth/me", undefined, undefined, cookie);
  assert.equal(expired.status, 401);
  // El borrado queda en la auditoría de seguridad.
  const audit = db
    .prepare("SELECT * FROM access_audit WHERE action='users.deleted' AND resourceId=?")
    .all("user-urusp1");
  assert.ok(audit.length >= 1);
});

test("el borrado directo desde Administración → Usuarios sigue funcionando", async () => {
  const admin = await signin("super_admin");
  const created = await request(
    "/admin/users",
    "POST",
    {
      nombre: "Cuenta",
      apellido: "Temporal",
      usuario: "temporal",
      email: "temporal@example.test",
      rol: "user",
      password: "clave-temporal-123",
    },
    admin,
  );
  assert.equal(created.status, 201);
  const removed = await request(`/admin/users/${created.data.id}`, "DELETE", undefined, admin);
  assert.equal(removed.status, 200);
  assert.equal(userRow(created.data.id), undefined);

  // La cuenta inicial de superadministrador no puede quedar huérfana: sigue
  // protegida por la regla del último administrador activo.
  const protectedAdmin = await request(
    `/admin/users/${userId("super_admin")}`,
    "DELETE",
    undefined,
    admin,
  );
  assert.equal(protectedAdmin.status, 409);
});

test("la solicitud de baja entra en el limitador de intentos por cuenta", async () => {
  const cookie = await signin("urucp1");
  for (let attempt = 0; attempt < 15; attempt++) {
    const wrong = await request(
      "/auth/deletion-request",
      "POST",
      { password: "incorrecta" },
      cookie,
    );
    assert.equal(wrong.status, 401);
  }
  // Ni siquiera con la contraseña correcta se puede seguir probando.
  const blocked = await request("/auth/deletion-request", "POST", { password: "urucp1" }, cookie);
  assert.equal(blocked.status, 429);
  // El límite es de la cuenta, no del origen: otra cuenta todavía puede intentar.
  const other = await signin("admin");
  const allowed = await request(
    "/auth/deletion-request",
    "POST",
    { password: "incorrecta" },
    other,
  );
  assert.equal(allowed.status, 401);
});

test("la baja anonimiza la autoría de documentos, carpetas y comentarios", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "anonimizado");
  db.prepare(
    "INSERT INTO documents (id,entityType,entityId,folderId,category,fileName,fileType,fileSize,uploadedAt,uploadedBy,uploadedByName,storedName) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    "doc-anon",
    "community",
    "com-1",
    "",
    "document",
    "acta.pdf",
    "application/pdf",
    10,
    "2026-01-01T00:00:00.000Z",
    id,
    "Cuenta anonimizado",
    "guardado.pdf",
  );
  db.prepare(
    "INSERT INTO document_folders (id,entityType,entityId,parentId,name,nameKey,icon,category,createdAt,createdBy,createdByName) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    "folder-anon",
    "community",
    "com-1",
    "",
    "Carpeta",
    "carpeta",
    "folder",
    "document",
    "2026-01-01T00:00:00.000Z",
    id,
    "Cuenta anonimizado",
  );
  db.prepare(
    "INSERT INTO communication_comments (id,postId,userId,body,createdAt,deleted) VALUES (?,?,?,?,?,0)",
  ).run("comment-anon", "post-1", id, "Comentario con datos", "2026-01-01T00:00:00.000Z");

  const removed = await request(`/admin/users/${id}`, "DELETE", undefined, admin);
  assert.equal(removed.status, 200);

  // El contenido queda, la identidad de quien lo aportó no.
  assert.deepEqual(
    { ...db.prepare("SELECT uploadedBy,uploadedByName FROM documents WHERE id='doc-anon'").get() },
    { uploadedBy: "", uploadedByName: "" },
  );
  assert.deepEqual(
    {
      ...db
        .prepare("SELECT createdBy,createdByName FROM document_folders WHERE id='folder-anon'")
        .get(),
    },
    { createdBy: "", createdByName: "" },
  );
  const comment = db
    .prepare("SELECT userId,body FROM communication_comments WHERE id='comment-anon'")
    .get();
  assert.equal(comment.userId, "");
  assert.equal(comment.body, "Comentario con datos");
  assert.equal(userRow(id), undefined);
});

test("la baja purga el historial de reportes y no borra la cuenta si la purga falla", async () => {
  const admin = await signin("super_admin");
  const actor = { id: userId("super_admin"), usuario: "super_admin" };
  const purged = [];
  const requested = await createUser(admin, "purgado");

  await deleteAccount(requested, {
    actor,
    purgeReports: async (userId) => purged.push(userId),
  });
  assert.deepEqual(purged, [requested], "La purga recibe el id de la cuenta");
  assert.equal(userRow(requested), undefined);

  const untouched = await createUser(admin, "sinpurga");
  await assert.rejects(
    () =>
      deleteAccount(untouched, {
        actor,
        purgeReports: async () => {
          throw new Error("Postgres no responde");
        },
      }),
    (error) => error.status === 503 && /historial de reportes/.test(error.message),
  );
  assert.ok(userRow(untouched), "La cuenta no se borra si el historial sigue ahí");
});

test("aprobar la baja purga el historial y deja la solicitud pendiente si falla", async () => {
  const admin = await signin("super_admin");
  const actor = { id: userId("super_admin"), usuario: "super_admin" };
  const id = await createUser(admin, "aprobacion");
  db.prepare(
    "INSERT INTO account_deletion_requests (id,userId,reason,state,requestedAt) VALUES (?,?,?,'pending',?)",
  ).run("req-falla", id, "", new Date().toISOString());

  const purged = [];
  await assert.rejects(
    () =>
      approveDeletionRequest("req-falla", actor, {
        purgeReports: async () => {
          purged.push("llamada");
          throw new Error("Postgres no responde");
        },
      }),
    (error) => error.status === 503,
  );
  assert.deepEqual(purged, ["llamada"]);
  assert.ok(userRow(id));
  assert.equal(requestRow("req-falla").state, "pending");

  // Con la purga resuelta, la aprobación sigue su curso.
  await approveDeletionRequest("req-falla", actor, { purgeReports: async () => {} });
  assert.equal(userRow(id), undefined);
  assert.equal(requestRow("req-falla").state, "approved");
});

test("acceso y portabilidad: la descarga propia no incluye datos de terceros", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "midata1");
  const session = await request("/auth/signin", "POST", {
    usuario: "midata1",
    password: "clave-de-prueba-123",
  });
  assert.equal(session.status, 200, "No se pudo iniciar sesión como midata1");
  const cookie = session.cookie;
  db.prepare(
    "INSERT INTO owners (id,name,surname,dni,email,phone,userId) VALUES (?,?,?,?,?,?,?)",
  ).run(
    "midata-owner",
    "Propia",
    "Persona",
    "11111111H",
    "urusp1@example.test",
    "+34600111222",
    id,
  );
  db.prepare("INSERT INTO owners (id,name,surname,dni,email) VALUES (?,?,?,?,?)").run(
    "midata-other",
    "Ajena",
    "Persona",
    "22222222J",
    "ajena@example.test",
  );
  const download = await request("/auth/my-data", undefined, undefined, cookie);
  assert.equal(download.status, 200, JSON.stringify(download.data));
  assert.equal(download.data.cuenta.id, id);
  assert.ok(download.data.fichas.propietario.some((row) => row.id === "midata-owner"));
  assert.equal(JSON.stringify(download.data).includes("ajena@example.test"), false);
  assert.ok(
    db
      .prepare(
        "SELECT COUNT(*) n FROM access_audit WHERE action='users.data-exported' AND resourceId=?",
      )
      .get(id).n >= 1,
  );
  assert.equal((await request("/auth/my-data")).status, 401);
});

test("la baja anonimiza la ficha conservada en el acta de borrado avanzado", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "archivo-rgpd");
  const email = "archivo-rgpd@example.test";
  db.prepare(
    "INSERT INTO owners (id,name,surname,dni,email,phone,address,iban,userId) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(
    "archive-owner",
    "Copia",
    "Archivada",
    "33333333P",
    email,
    "600111222",
    "Calle 1",
    "ES001",
    id,
  );
  const archive = {
    entity: { id: "archive-owner", name: "Copia Archivada" },
    entities: [
      {
        type: "owner",
        id: "archive-owner",
        name: "Copia",
        surname: "Archivada",
        dni: "33333333P",
        email,
        phone: "600111222",
        address: "Calle 1",
        iban: "ES001",
        userId: id,
      },
      {
        type: "owner",
        id: "archive-other",
        name: "Otra",
        surname: "Persona",
        dni: "44444444D",
        email: "otra@example.test",
      },
    ],
    affected: {
      owners: [
        { id: "archive-owner", name: "Copia Archivada" },
        { id: "archive-other", name: "Otra Persona" },
      ],
    },
    financial: {
      receipts: [
        {
          id: "receipt-1",
          amount: 1000,
          snapshot: { owners: [{ id: "archive-owner", name: "Copia", dni: "33333333P" }] },
        },
      ],
    },
  };
  db.prepare(
    "INSERT INTO cascade_archives (id,createdAt,actorId,communityIds,data) VALUES (?,?,?,?,?)",
  ).run(
    "archive-rgpd",
    new Date().toISOString(),
    userId("super_admin"),
    "[]",
    JSON.stringify(archive),
  );
  db.prepare(
    "INSERT INTO communication_posts (id,communityId,data,createdBy,createdAt,updatedAt) VALUES (?,?,?,?,?,?)",
  ).run("post-rgpd", "", "{}", id, "now", "now");
  // La ficha debe estar desvinculada para poder suprimir la cuenta.
  db.prepare("UPDATE owners SET userId='' WHERE id='archive-owner'").run();

  await deleteAccount(id, {
    actor: { id: userId("super_admin"), usuario: "super_admin" },
    purgeReports: async () => {},
  });
  const data = JSON.parse(
    db.prepare("SELECT data FROM cascade_archives WHERE id='archive-rgpd'").get().data,
  );
  assert.equal(data.entities[0].name, "Titular suprimido (RGPD)");
  for (const field of ["dni", "email", "phone", "address", "iban", "userId"])
    assert.equal(data.entities[0][field], "", field);
  assert.equal(data.affected.owners[0].name, "Titular suprimido (RGPD)");
  assert.equal(data.financial.receipts[0].snapshot.owners[0].name, "Titular suprimido (RGPD)");
  assert.equal(data.financial.receipts[0].amount, 1000);
  assert.equal(data.entities[1].dni, "44444444D");
  assert.equal(data.affected.owners[1].name, "Otra Persona");
  assert.equal(
    db.prepare("SELECT createdBy FROM communication_posts WHERE id='post-rgpd'").get().createdBy,
    "",
  );
});

test("la solicitud de baja expone el plazo de un mes y marca las vencidas", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "plazo-rgpd");
  const signinBody = await request("/auth/signin", "POST", {
    usuario: "plazo-rgpd",
    password: "clave-de-prueba-123",
  });
  assert.equal(signinBody.status, 200);
  const cookie = signinBody.cookie;
  const created = await request(
    "/auth/deletion-request",
    "POST",
    { password: "clave-de-prueba-123" },
    cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const pending = created.data.request;
  const days = (Date.parse(pending.deadline) - Date.parse(pending.requestedAt)) / 86400000;
  assert.ok(days >= 28 && days <= 31, `plazo de ${days} días`);
  assert.equal(pending.overdue, false);
  db.prepare(
    "UPDATE account_deletion_requests SET requestedAt='2026-01-05T00:00:00.000Z' WHERE id=?",
  ).run(pending.id);
  const again = await request("/auth/deletion-request", undefined, undefined, cookie);
  assert.equal(again.data.request.overdue, true);
  assert.equal(again.data.request.state, "pending");
  db.prepare("UPDATE account_deletion_requests SET state='cancelled' WHERE id=?").run(pending.id);
  assert.equal(userRow(id) !== undefined, true);
});

test("derechos RGPD: crea solicitudes, aplica plazo y permite rectificar solo contacto", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "derechos-rgpd");
  const signinBody = await request("/auth/signin", "POST", {
    usuario: "derechos-rgpd",
    password: "clave-de-prueba-123",
  });
  assert.equal(signinBody.status, 200);
  const cookie = signinBody.cookie;

  db.prepare(
    "INSERT INTO owners (id,name,surname,dni,email,phone,address,province,city,postalCode,userId) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    "rights-owner",
    "Persona",
    "Titular",
    "11111111H",
    "derechos-rgpd@example.test",
    "600111222",
    "Calle Antigua",
    "Madrid",
    "Madrid",
    "28001",
    id,
  );
  db.prepare("INSERT INTO tenants (id,name,surname,email,phone,userId) VALUES (?,?,?,?,?,?)").run(
    "rights-tenant",
    "Persona",
    "Inquilina",
    "derechos-rgpd@example.test",
    "600111222",
    id,
  );

  const created = await request(
    "/auth/rights-requests",
    "POST",
    { type: "access", details: "Quiero consultar los datos asociados a mi cuenta." },
    cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.request.type, "access");
  assert.ok(created.data.request.deadline);
  assert.equal(created.data.request.overdue, false);

  const duplicate = await request(
    "/auth/rights-requests",
    "POST",
    { type: "access", details: "Duplicado" },
    cookie,
  );
  assert.equal(duplicate.status, 409);

  const rectified = await request(
    "/auth/account-contact",
    "PUT",
    {
      email: "nuevo-contacto@example.test",
      phone: "600222333",
      address: "Calle Nueva 4",
      postalCode: "28002",
    },
    cookie,
  );
  assert.equal(rectified.status, 200, JSON.stringify(rectified.data));
  const owner = db.prepare("SELECT * FROM owners WHERE id='rights-owner'").get();
  assert.equal(owner.email, "nuevo-contacto@example.test");
  assert.equal(owner.phone, "600222333");
  assert.equal(owner.address, "Calle Nueva 4");
  assert.equal(owner.postalCode, "28002");
  assert.equal(owner.dni, "11111111H", "El DNI no debe ser rectificable por autoservicio");
  const tenant = db.prepare("SELECT * FROM tenants WHERE id='rights-tenant'").get();
  assert.equal(tenant.email, "nuevo-contacto@example.test");
  assert.equal(tenant.phone, "600222333");
  assert.equal(tenant.address, "Calle Nueva 4");
  assert.equal(tenant.postalCode, "28002");
  const user = userRow(id);
  assert.equal(user.email, "nuevo-contacto@example.test");
  assert.equal(user.phone, "600222333");
  assert.equal(user.address, "Calle Nueva 4");

  const invalid = await request("/auth/account-contact", "PUT", { postalCode: "mal" }, cookie);
  assert.equal(invalid.status, 400);
  const tampered = await request("/auth/account-contact", "PUT", { dni: "22222222J" }, cookie);
  assert.equal(tampered.status, 400);

  const adminCookie = await signin("super_admin");
  const missingRejectionReason = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/resolve`,
    "POST",
    { state: "rejected" },
    adminCookie,
  );
  assert.equal(missingRejectionReason.status, 400);
  const resolved = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/resolve`,
    "POST",
    { state: "resolved", resolutionNote: "Datos entregados por el canal seguro." },
    adminCookie,
  );
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.request.state, "resolved");
});

test("la prórroga RGPD exige motivo, se comunica antes del vencimiento y queda auditada", async () => {
  const adminCookie = await signin("super_admin");
  await createUser(adminCookie, "prorroga-rgpd");
  const userSession = await request("/auth/signin", "POST", {
    usuario: "prorroga-rgpd",
    password: "clave-de-prueba-123",
  });
  assert.equal(userSession.status, 200);
  const created = await request(
    "/auth/rights-requests",
    "POST",
    { type: "access", details: "Copia de mis datos" },
    userSession.cookie,
  );
  assert.equal(created.status, 201);

  const forbidden = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    { months: 1, basis: "complexity", reason: "Solicitud compleja" },
    userSession.cookie,
  );
  assert.equal(forbidden.status, 403);

  const missingReason = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    { months: 1, basis: "complexity", reason: " " },
    adminCookie,
  );
  assert.equal(missingReason.status, 400);
  const invalidDuration = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    { months: 3, basis: "complexity", reason: "Solicitud compleja" },
    adminCookie,
  );
  assert.equal(invalidDuration.status, 400);

  const extended = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    {
      months: 2,
      basis: "complexity",
      reason: "Se requieren comprobaciones adicionales por la complejidad.",
    },
    adminCookie,
  );
  assert.equal(extended.status, 200, JSON.stringify(extended.data));
  assert.equal(extended.data.request.extensionMonths, 2);
  assert.equal(extended.data.request.extensionBasis, "complexity");
  assert.equal(
    extended.data.request.extensionReason,
    "Se requieren comprobaciones adicionales por la complejidad.",
  );
  assert.ok(Date.parse(extended.data.request.deadline) > Date.parse(created.data.request.deadline));
  assert.equal(
    (
      await request("/auth/rights-requests", undefined, undefined, userSession.cookie)
    ).data.requests[0].extensionReason,
    extended.data.request.extensionReason,
  );
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) n FROM access_audit WHERE action='privacy.rights-extended' AND resourceId=?",
      )
      .get(created.data.request.id).n,
    1,
  );

  const repeated = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    { months: 1, basis: "complexity", reason: "Segunda prórroga" },
    adminCookie,
  );
  assert.equal(repeated.status, 409);

  const overdue = await request(
    "/auth/rights-requests",
    "POST",
    { type: "portability", details: "Exportación" },
    userSession.cookie,
  );
  assert.equal(overdue.status, 201);
  db.prepare("UPDATE privacy_rights_requests SET requestedAt=? WHERE id=?").run(
    new Date(Date.now() - 70 * 24 * 60 * 60 * 1000).toISOString(),
    overdue.data.request.id,
  );
  const lateExtension = await request(
    `/admin/users/privacy-rights-requests/${overdue.data.request.id}/extend`,
    "POST",
    { months: 1, basis: "complexity", reason: "Solicitud compleja" },
    adminCookie,
  );
  assert.equal(lateExtension.status, 409);
});

test("la bandeja unificada incluye bajas y tramita su rechazo con motivo", async () => {
  const adminCookie = await signin("super_admin");
  const id = await createUser(adminCookie, "baja-unificada");
  const userSession = await request("/auth/signin", "POST", {
    usuario: "baja-unificada",
    password: "clave-de-prueba-123",
  });
  assert.equal(userSession.status, 200);
  const unauthenticatedRequest = await request(
    "/auth/rights-requests",
    "POST",
    { type: "deletion", password: "incorrecta" },
    userSession.cookie,
  );
  assert.equal(unauthenticatedRequest.status, 401);
  const created = await request(
    "/auth/rights-requests",
    "POST",
    { type: "deletion", password: "clave-de-prueba-123", details: "Solicitud unificada" },
    userSession.cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.request.type, "deletion");
  assert.equal(
    (
      await request(
        "/admin/users/privacy-rights-requests",
        undefined,
        undefined,
        userSession.cookie,
      )
    ).status,
    403,
  );
  assert.ok(
    (
      await request("/auth/rights-requests", undefined, undefined, userSession.cookie)
    ).data.requests.some((item) => item.id === created.data.request.id && item.type === "deletion"),
  );
  const foreignCancel = await request(
    "/auth/rights-requests/not-owned-request",
    "DELETE",
    undefined,
    userSession.cookie,
  );
  assert.equal(foreignCancel.status, 404);
  assert.ok(
    db
      .prepare(
        "SELECT 1 FROM access_audit WHERE action='privacy.rights-cancel-denied' AND resourceId=?",
      )
      .get("not-owned-request"),
  );
  const visible = await request(
    "/admin/users/privacy-rights-requests",
    undefined,
    undefined,
    adminCookie,
  );
  assert.equal(visible.status, 200);
  assert.ok(visible.data.requests.some((item) => item.id === created.data.request.id));
  const extendedDeletion = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/extend`,
    "POST",
    {
      months: 1,
      basis: "number_of_requests",
      reason: "Se necesita comprobar la documentación de la cuenta.",
    },
    adminCookie,
  );
  assert.equal(extendedDeletion.status, 200, JSON.stringify(extendedDeletion.data));
  assert.equal(extendedDeletion.data.request.extensionMonths, 1);
  assert.ok(
    (
      await request("/auth/rights-requests", undefined, undefined, userSession.cookie)
    ).data.requests.some(
      (item) =>
        item.id === created.data.request.id &&
        item.extensionReason === "Se necesita comprobar la documentación de la cuenta.",
    ),
  );

  const processing = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/resolve`,
    "POST",
    { state: "processing" },
    adminCookie,
  );
  assert.equal(processing.status, 200);
  assert.equal(processing.data.request.state, "processing");
  const rejected = await request(
    `/admin/users/privacy-rights-requests/${created.data.request.id}/resolve`,
    "POST",
    { state: "rejected", resolutionNote: "Falta desvincular el perfil asociado." },
    adminCookie,
  );
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  assert.equal(rejected.data.request.state, "rejected");
  assert.equal(userRow(id) !== undefined, true);
});

test("rectificación de contacto persiste en la cuenta sin fichas vinculadas", async () => {
  const admin = await signin("super_admin");
  const id = await createUser(admin, "contacto-sin-ficha");
  const session = await request("/auth/signin", "POST", {
    usuario: "contacto-sin-ficha",
    password: "clave-de-prueba-123",
  });
  assert.equal(session.status, 200);
  const updated = await request(
    "/auth/account-contact",
    "PUT",
    { email: "solo-cuenta@example.test", phone: "600555666", address: "Calle Sin Ficha 2" },
    session.cookie,
  );
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  const user = userRow(id);
  assert.equal(user.email, "solo-cuenta@example.test");
  assert.equal(user.phone, "600555666");
  assert.equal(user.address, "Calle Sin Ficha 2");
});
