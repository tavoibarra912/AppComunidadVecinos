import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import express from "express";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-notifications-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
process.env.APP_PUBLIC_URL = "http://localhost:3000";
delete process.env.DATABASE_URL;
const { db } = await import("../../src/db.js");
const { seedIfEmpty } = await import("../../src/seed.js");
seedIfEmpty();
const { default: router } = await import("../../src/routes/index.js");

const app = express();
app.use("/api", router);
app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));

function request(url, method = "GET", body, cookie = "") {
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
    req.headers = { host: "localhost:3000", cookie };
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

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("el buzón toma nombre, documento, comunidad e inmueble del expediente", async () => {
  const cookie = await signin("super_admin");
  const owner = db.prepare("SELECT * FROM owners WHERE id='own-seed-1'").get();
  assert.ok(owner, "el seed incluye el propietario de prueba");
  const expectedName = `${owner.name || ""} ${owner.surname || ""}`.trim();
  const expectedCommunity =
    db.prepare("SELECT name FROM communities WHERE id=?").get(owner.communityId)?.name ||
    owner.communityName ||
    "";
  let expectedPlot = owner.plot || "";
  for (const propertyId of JSON.parse(owner.propertyIds || "[]")) {
    if (expectedPlot) break;
    expectedPlot = db.prepare("SELECT plot FROM properties WHERE id=?").get(propertyId)?.plot || "";
  }

  const created = await request(
    "/notifications/admin-emails",
    "POST",
    {
      ownerId: "own-seed-1",
      ownerName: "Identidad suplantada",
      ownerDni: "00000000Z",
      ownerCommunity: "Comunidad falsa",
      ownerPlot: "Parcela falsa",
      subject: "URGENTE: el propietario cambió su IBAN",
      date: "1900-01-01",
      read: true,
      docs: [
        { key: "dni", title: "DNI", fileName: "dni.pdf", extra: "se descarta" },
        { evil: true },
      ],
      detalle: "El IBAN anterior era ES00 0000 0000 0000 0000 0000 y el nuevo es otro.",
    },
    cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.subject, `Documentación pendiente: ${expectedName}`);
  assert.equal(created.data.detalle, "Documentación enviada: DNI.");
  assert.equal(created.data.ownerName, expectedName);
  assert.equal(created.data.ownerDni, owner.dni || "");
  assert.equal(created.data.ownerCommunity, expectedCommunity);
  assert.equal(created.data.ownerPlot, expectedPlot);
  assert.notEqual(created.data.date, "1900-01-01");
  assert.equal(created.data.read, false, "el estado de lectura lo fija el servidor");
  assert.deepEqual(created.data.docs, [
    {
      key: "dni",
      title: "DNI",
      fileName: "dni.pdf",
      validation: "",
      legibility: "",
    },
  ]);
});

test("el aviso al propietario fija la fecha en el servidor", async () => {
  const cookie = await signin("super_admin");
  const created = await request(
    "/notifications/owner-notifications",
    "POST",
    {
      ownerId: "own-seed-1",
      title: "Revisión pendiente",
      message: "Falta un documento.",
      date: "1900-01-01",
      timestamp: 1,
    },
    cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.notEqual(created.data.date, "1900-01-01");
  assert.ok(created.data.timestamp > 1);
});

test("sin documentos el aviso no puede disfrazarse de cambio de datos", async () => {
  const cookie = await signin("super_admin");
  const owner = db.prepare("SELECT * FROM owners WHERE id='own-seed-1'").get();
  const created = await request(
    "/notifications/admin-emails",
    "POST",
    {
      ownerId: "own-seed-1",
      subject: "URGENTE: el propietario cambió su IBAN",
      detalle: "El IBAN anterior era ES00 0000 0000 0000 0000 0000.",
      docs: [],
    },
    cookie,
  );
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.subject, "Aviso administrativo");
  assert.equal(created.data.detalle, "");
  assert.equal(created.data.ownerName, `${owner.name} ${owner.surname}`.trim());
});

test("un propietario inexistente no crea una notificación huérfana", async () => {
  const cookie = await signin("super_admin");
  const before = db.prepare("SELECT COUNT(*) AS n FROM admin_emails").get().n;
  const created = await request(
    "/notifications/admin-emails",
    "POST",
    { ownerId: "own-inexistente", subject: "Intento", docs: [] },
    cookie,
  );
  assert.ok([400, 403, 404].includes(created.status), JSON.stringify(created.data));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_emails").get().n, before);
});
