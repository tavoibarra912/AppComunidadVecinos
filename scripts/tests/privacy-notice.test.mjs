import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-privacy-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
process.env.APP_PUBLIC_URL = "http://localhost:3000";
delete process.env.DATABASE_URL;
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { default: router } = await import("../../src/routes/index.js");
const { unseal } = await import("../../src/delivery-providers.js");
const { verifySignup } = await import("../../src/signup-verification.js");

const app = express();
app.use("/api", router);
app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));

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

const signin = (usuario, password = usuario) =>
  request("/auth/signin", "POST", { usuario, password }).then((res) => {
    assert.equal(res.status, 200, `No se pudo iniciar sesión como ${usuario}`);
    return res.cookie;
  });
const userId = (usuario) => db.prepare("SELECT id FROM users WHERE usuario=?").get(usuario)?.id;
const acceptance = (usuario, version) =>
  db
    .prepare("SELECT * FROM privacy_notice_acceptances WHERE userId=? AND version=?")
    .get(userId(usuario), version);

const signup = async (usuario, aceptaPrivacidad = true) => {
  const result = await request("/auth/signup", "POST", {
    nombre: "Cuenta",
    apellido: "Privacidad",
    usuario,
    email: `${usuario}@example.test`,
    password: "clave-privacidad-1",
    aceptaPrivacidad,
  });
  if (result.status !== 202) return result;
  const user = db.prepare("SELECT * FROM users WHERE usuario=?").get(usuario);
  const verification = db
    .prepare("SELECT payload FROM signup_verifications WHERE userId=? ORDER BY createdAt DESC")
    .get(user.id);
  const payload = JSON.parse(unseal(verification.payload));
  const token = /#verificar=([a-f0-9]{64})/.exec(payload.url)[1];
  verifySignup({ token, req: {} });
  const session = await request("/auth/signin", "POST", {
    usuario,
    password: "clave-privacidad-1",
  });
  return { ...result, cookie: session.cookie, data: { ...result.data, id: user.id } };
};

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("el aviso vigente se publica versionado y es legible sin sesión", async () => {
  const list = await request("/privacy/notices");
  assert.equal(list.status, 200);
  assert.equal(list.data.current, 1);
  assert.equal(list.data.notices.length, 1);
  assert.equal(list.data.notices[0].current, true);
  assert.ok(list.data.notices[0].publishedAt);
  assert.ok(list.data.notices[0].summary);

  const current = await request("/privacy/notices/1");
  assert.equal(current.status, 200);
  assert.equal(current.data.notice.version, 1);
  assert.ok(current.data.notice.sections.length >= 5);
  const titles = current.data.notice.sections.map((section) => section.title);
  assert.ok(titles.includes("Qué datos tratamos"));
  assert.ok(titles.includes("Cookies"));
  const cookies = current.data.notice.sections.find((section) => section.title === "Cookies");
  assert.match(cookies.paragraphs.join(" "), /cookie de sesión/i);
  assert.equal((await request("/privacy/notices/99")).status, 404);
});

test("el alta exige y registra la aceptación de la versión vigente", async () => {
  const rejected = await signup("sin-aceptacion", false);
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /aviso de privacidad/i);
  assert.equal(userId("sin-aceptacion"), undefined);

  const created = await signup("con-aceptacion");
  assert.equal(created.status, 202, JSON.stringify(created.data));
  const recorded = acceptance("con-aceptacion", 1);
  assert.ok(recorded, "La aceptación debe quedar registrada");
  assert.equal(recorded.origin, "registro");
  assert.ok(recorded.acceptedAt);

  const status = await request("/privacy/status", undefined, undefined, created.cookie);
  assert.equal(status.status, 200);
  assert.equal(status.data.accepted.version, 1);
  assert.equal(status.data.pending, false);
  assert.equal(status.data.history.length, 1);
  assert.equal(status.data.current.version, 1);
});

test("aceptar exige sesión y no se puede aceptar una versión anterior", async () => {
  assert.equal((await request("/privacy/accept", "POST", {})).status, 401);
  const cookie = await signin("super_admin");
  const stale = await request("/privacy/accept", "POST", { version: 1 }, cookie);
  assert.equal(stale.status, 200);
  // Tras publicar la v2, aceptar la v1 deja de ser válido.
  const published = await request(
    "/admin/users/privacy-notices",
    "POST",
    {
      summary: "Cambio de prueba en el aviso",
      text: "## Qué datos tratamos\n- Datos de la cuenta y de la comunidad.\n\n## Cookies\n- Solo la cookie de sesión.",
      baseVersion: 1,
    },
    cookie,
  );
  assert.equal(published.status, 201, JSON.stringify(published.data));
  assert.equal(published.data.notice.version, 2);
  const previous = await request("/privacy/accept", "POST", { version: 1 }, cookie);
  assert.equal(previous.status, 409);
});

test("publicar una versión conserva las aceptaciones y deja pendiente la nueva", async () => {
  const cookie = await signin("con-aceptacion", "clave-privacidad-1");
  const before = await request("/privacy/status", undefined, undefined, cookie);
  assert.equal(before.data.latest.version, 1);
  assert.equal(before.data.accepted, null);
  assert.equal(before.data.pending, true, "La v2 no está aceptada por esta cuenta");
  assert.equal(before.data.current.version, 2);

  const accepted = await request("/privacy/accept", "POST", {}, cookie);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.acceptance.version, 2);
  assert.equal(accepted.data.acceptance.origin, "cambio-de-version");
  assert.equal(accepted.data.status.pending, false);
  assert.equal(accepted.data.status.history.length, 2);

  // La aceptación anterior sigue intacta.
  const old = acceptance("con-aceptacion", 1);
  assert.ok(old);
  assert.equal(old.origin, "registro");

  const duplicated = await request("/privacy/accept", "POST", {}, cookie);
  assert.equal(duplicated.status, 200);
  assert.equal(duplicated.data.acceptance.alreadyAccepted, true);
});

test("la v1 se conserva sin cambios y no se puede repetir el texto vigente", async () => {
  const v1 = await request("/privacy/notices/1");
  assert.equal(v1.data.notice.version, 1);
  assert.ok(v1.data.notice.sections.some((section) => section.title === "Plazos de respuesta"));

  const admin = await signin("super_admin");
  const duplicate = await request(
    "/admin/users/privacy-notices",
    "POST",
    {
      summary: "Otra vez",
      text: "## Qué datos tratamos\n- Datos de la cuenta y de la comunidad.\n\n## Cookies\n- Solo la cookie de sesión.",
      baseVersion: 2,
    },
    admin,
  );
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.data.error, /idéntico/i);

  const invalid = await request(
    "/admin/users/privacy-notices",
    "POST",
    { summary: "Sin secciones", text: "Texto suelto sin título", baseVersion: 2 },
    admin,
  );
  assert.equal(invalid.status, 400);

  const missingSummary = await request(
    "/admin/users/privacy-notices",
    "POST",
    { text: "## Nueva sección\nTexto.", baseVersion: 2 },
    admin,
  );
  assert.equal(missingSummary.status, 400);

  const missingBase = await request(
    "/admin/users/privacy-notices",
    "POST",
    { summary: "Sin versión base", text: "## Nueva sección\nTexto nuevo." },
    admin,
  );
  assert.equal(missingBase.status, 400);
  assert.match(missingBase.data.error, /versión del aviso/i);
});

test("la administración ve el recuento y las cuentas pendientes", async () => {
  const admin = await signin("super_admin");
  const summary = await request("/admin/users/privacy-acceptances", undefined, undefined, admin);
  assert.equal(summary.status, 200);
  assert.equal(summary.data.current.version, 2);
  assert.ok(summary.data.total >= 3);
  assert.ok(summary.data.accepted >= 1);
  const account = summary.data.accounts.find((row) => row.usuario === "con-aceptacion");
  assert.ok(account);
  assert.ok(account.acceptedAt, "La cuenta que aceptó aparece con fecha");
  assert.equal(account.origin, "cambio-de-version");
  const pending = summary.data.accounts.find((row) => row.usuario === "super_admin");
  assert.ok(pending);
  assert.equal(pending.acceptedAt, "");

  // Sin admin:users no se expone ni el recuento ni la publicación.
  const general = await signin("admin");
  assert.equal(
    (await request("/admin/users/privacy-acceptances", undefined, undefined, general)).status,
    403,
  );
  assert.equal(
    (
      await request(
        "/admin/users/privacy-notices",
        "POST",
        { summary: "Intento", text: "## Sección\nTexto.", baseVersion: 2 },
        general,
      )
    ).status,
    403,
  );
  const regular = await signin("con-aceptacion", "clave-privacidad-1");
  assert.equal(
    (await request("/admin/users/privacy-acceptances", undefined, undefined, regular)).status,
    403,
  );
});

test("la descarga de datos propios incluye la aceptación del aviso", async () => {
  const cookie = await signin("con-aceptacion", "clave-privacidad-1");
  const download = await request("/auth/my-data", undefined, undefined, cookie);
  assert.equal(download.status, 200);
  assert.equal(download.data.avisoPrivacidad.current.version, 2);
  assert.equal(download.data.avisoPrivacidad.accepted.version, 2);
  assert.equal(download.data.avisoPrivacidad.history.length, 2);
});

test("la aceptación queda en la auditoría sin guardar datos personales", async () => {
  const rows = db
    .prepare("SELECT * FROM access_audit WHERE action='privacy.notice-accepted' ORDER BY id")
    .all();
  assert.ok(rows.length >= 2);
  assert.ok(rows.every((row) => !row.details.includes("con-aceptacion@example.test")));
  assert.ok(
    db
      .prepare(
        "SELECT id FROM access_audit WHERE action='privacy.notice-published' AND resourceId='2'",
      )
      .get(),
  );
});

test("publicar sobre una versión que ya cambió se rechaza y el panel ve el historial", async () => {
  const admin = await signin("super_admin");
  const stale = await request(
    "/admin/users/privacy-notices",
    "POST",
    {
      summary: "Cambio que no vio la otra persona",
      text: "## Sección distinta\nTexto distinto.",
      baseVersion: 1,
    },
    admin,
  );
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /cambió mientras editabas/i);
  assert.equal(
    db.prepare("SELECT MAX(version) AS version FROM privacy_notice_versions").get().version,
    2,
    "el rechazo no crea una versión nueva",
  );

  const summary = await request("/admin/users/privacy-acceptances", undefined, undefined, admin);
  assert.equal(summary.status, 200);
  assert.equal(summary.data.current.version, 2);
  assert.equal(typeof summary.data.activeAccepted, "number");
  assert.equal(typeof summary.data.activePending, "number");
  assert.equal(typeof summary.data.inactive, "number");
  const account = summary.data.accounts.find((row) => row.usuario === "con-aceptacion");
  assert.equal(account.history.length, 2, "el panel recibe todas las aceptaciones de la cuenta");
  assert.deepEqual(
    account.history.map((entry) => entry.version),
    [2, 1],
  );
  assert.ok(account.history.every((entry) => entry.acceptedAt && entry.origin));
});

test("las aceptaciones se exportan como bloques de plataforma con permiso de administración", async () => {
  const { EXPORT_INVENTORY } = await import("../../src/export-inventory.js");
  const user = db.prepare("SELECT * FROM users WHERE usuario='super_admin'").get();
  assert.ok(EXPORT_INVENTORY.privacy_acceptances);
  assert.ok(EXPORT_INVENTORY.privacy_acceptance_history);
  const status = EXPORT_INVENTORY.privacy_acceptances.fetchData(user);
  const accepted = status.find((row) => row.usuario === "con-aceptacion");
  assert.equal(accepted.estado, "Aceptada");
  assert.equal(accepted.version, 2);
  assert.equal(accepted.historial, 2);
  assert.equal(accepted.origin, "Cambio de versión");
  const history = EXPORT_INVENTORY.privacy_acceptance_history.fetchData(user);
  assert.ok(history.length >= 2);
  assert.ok(
    history.every((row) => row.usuario && row.version >= 1 && row.acceptedAt && row.publishedAt),
  );
});

test("sin admin:users los bloques de aceptaciones no devuelven filas", async () => {
  const { EXPORT_INVENTORY } = await import("../../src/export-inventory.js");
  const user = db.prepare("SELECT * FROM users WHERE usuario='con-aceptacion'").get();
  assert.deepEqual(EXPORT_INVENTORY.privacy_acceptances.fetchData(user), []);
  assert.deepEqual(EXPORT_INVENTORY.privacy_acceptance_history.fetchData(user), []);
});

test("una aceptación sobrevive a la cuenta eliminada y se exporta como histórico", async () => {
  db.prepare(
    "INSERT INTO privacy_notice_acceptances (id,userId,version,acceptedAt,origin) VALUES (?,?,?,?,?)",
  ).run(
    "orphan-acceptance-1",
    "deleted-user-1",
    2,
    "2026-12-02T10:00:00.000Z",
    "registro",
  );
  const admin = await signin("super_admin");
  const summary = await request("/admin/users/privacy-acceptances", undefined, undefined, admin);
  assert.equal(summary.status, 200);
  assert.ok(summary.data.deleted >= 1);
  assert.ok(summary.data.deletedAccepted >= 1);
  const orphan = summary.data.accounts.find((account) =>
    account.history.some((entry) => entry.id === "orphan-acceptance-1"),
  );
  assert.ok(orphan, "la aceptación de la cuenta borrada sigue en el panel");
  assert.equal(orphan.deleted, true);
  assert.equal(orphan.nombre, "Cuenta eliminada");
  assert.equal(orphan.usuario, "");
  assert.equal(orphan.acceptedAt, "2026-12-02T10:00:00.000Z");
  assert.ok(orphan.id.startsWith("deleted-"), "no expone el id interno de la cuenta");

  const { EXPORT_INVENTORY } = await import("../../src/export-inventory.js");
  const user = db.prepare("SELECT * FROM users WHERE usuario='super_admin'").get();
  const status = EXPORT_INVENTORY.privacy_acceptances.fetchData(user);
  const row = status.find((entry) => entry.id === orphan.id);
  assert.ok(row);
  assert.equal(row.activo, "Eliminada");
  assert.equal(row.estado, "Aceptada (cuenta eliminada)");
  const history = EXPORT_INVENTORY.privacy_acceptance_history.fetchData(user);
  const entry = history.find((item) => item.id === "orphan-acceptance-1");
  assert.ok(entry, "el historial exportado incluye la aceptación huérfana");
  assert.equal(entry.nombre, "Cuenta eliminada");
  assert.equal(entry.usuario, "—");
});
