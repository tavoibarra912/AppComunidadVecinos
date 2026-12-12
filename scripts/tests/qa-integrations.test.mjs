import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { createServer as createTlsServer } from "node:tls";
import express from "express";
import nodemailer from "nodemailer";

const HOST = "127.0.0.1";
const REPO = "/repos/qa/vecinos";
const LABEL = "qa-report";
const FROM = "recovery@example.test";
const EMAIL = "vecino-qa@example.test";
const secret = () => randomBytes(18).toString("hex");

async function listen(server, servers) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  servers.push(() => {
    const closed = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    return closed;
  });
  server.listen(0, HOST);
  await once(server, "listening");
  return server.address().port;
}

// Certificado autofirmado para loopback: clave efímera, sin binarios ni claves en el repo.
function loopbackCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = (tag, ...parts) => {
    const value = Buffer.concat(parts);
    const size = value.length;
    const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), value]);
  };
  const hex = (value) => Buffer.from(value, "hex");
  const seq = (...parts) => der(0x30, ...parts);
  const algorithm = hex("300a06082a8648ce3d040302"); // ecdsa-with-SHA256
  const subject = seq(der(0x31, seq(hex("0603550403"), der(0x0c, Buffer.from("localhost")))));
  const validity = seq(
    der(0x17, Buffer.from("200101000000Z")),
    der(0x18, Buffer.from("21000101000000Z")),
  );
  const san = seq(hex("0603551d11"), der(0x04, seq(der(0x87, Buffer.from([127, 0, 0, 1])))));
  const tbs = seq(
    hex("a003020102020101"), // X.509 v3, número de serie 1
    algorithm,
    subject,
    validity,
    subject,
    publicKey.export({ format: "der", type: "spki" }),
    der(0xa3, seq(san)),
  );
  const cert = seq(tbs, algorithm, der(0x03, Buffer.from([0]), sign("sha256", tbs, privateKey)));
  return { key: privateKey.export({ format: "pem", type: "pkcs8" }), cert: pem(cert) };
}

function pem(cert) {
  return `-----BEGIN CERTIFICATE-----\n${cert
    .toString("base64")
    .match(/.{1,64}/g)
    .join("\n")}\n-----END CERTIFICATE-----`;
}

// Receptor SMTP sobre TLS directo: solo acepta la autenticación y el sobre de la fixture.
function captureSmtp(tls, password, messages) {
  const credentials = Buffer.from(`\0qa-smtp\0${password}`).toString("base64");
  return createTlsServer(tls, (socket) => {
    let authenticated = false;
    let from = "";
    let to = "";
    let data;
    const reply = (line) => socket.write(`${line}\r\n`);
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    reply("220 localhost SMTP de pruebas");
    createInterface({ input: socket, crlfDelay: Infinity }).on("line", (line) => {
      if (data) {
        if (line === ".") {
          messages.push({ from, to, mime: data.join("\r\n") });
          data = undefined;
          from = to = "";
          reply("250 Accepted");
        } else {
          data.push(line.startsWith("..") ? line.slice(1) : line);
        }
      } else if (line.startsWith("EHLO ")) {
        reply("250-localhost\r\n250 AUTH PLAIN");
      } else if (line === `AUTH PLAIN ${credentials}`) {
        authenticated = true;
        reply("235 Authenticated");
      } else if (authenticated && line === `MAIL FROM:<${FROM}>`) {
        from = FROM;
        reply("250 OK");
      } else if (from && line === `RCPT TO:<${EMAIL}>`) {
        to = EMAIL;
        reply("250 OK");
      } else if (to && line === "DATA") {
        data = [];
        reply("354 End with a dot");
      } else if (line === "QUIT") {
        socket.end("221 Bye\r\n");
      } else {
        reply("550 Unexpected SMTP command");
      }
    });
  });
}

function resetLink(message) {
  const boundary = message.indexOf("\r\n\r\n");
  assert.ok(boundary > 0, "Faltan las cabeceras MIME");
  const headers = message.slice(0, boundary);
  assert.match(headers, /^Content-Type: text\/plain\b/im);
  let text = message.slice(boundary + 4);
  if (/^Content-Transfer-Encoding: base64\b/im.test(headers)) {
    text = Buffer.from(text, "base64").toString("utf8");
  } else if (/^Content-Transfer-Encoding: quoted-printable\b/im.test(headers)) {
    text = text
      .replace(/=\r\n/g, "")
      .replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  const links = text.match(/https?:\/\/\S+/g);
  assert.equal(links?.length, 1, "El correo debe contener un enlace");
  return new URL(links[0]);
}

function mockGithub(token) {
  const app = express();
  const requests = [];
  const files = new Map();
  const issues = [];
  app.use(express.json());
  app.use(REPO, (req, res, next) => {
    if (req.get("Authorization") !== `Bearer ${token}`) return res.sendStatus(401);
    requests.push({ method: req.method, path: req.path });
    next();
  });
  app.get(`${REPO}/labels/${LABEL}`, (_req, res) => res.json({ name: LABEL }));
  app.get(`${REPO}/git/ref/heads/main`, (_req, res) => res.json({ object: { sha: "main" } }));
  app.put(`${REPO}/contents/*`, (req, res) => {
    const { branch, content } = req.body;
    if (branch !== "main" || typeof content !== "string") return res.sendStatus(422);
    files.set(req.params[0], Buffer.from(content, "base64"));
    res.status(201).json({ content: { sha: "uploaded" } });
  });
  app.post(`${REPO}/issues`, (req, res) => {
    issues.push(req.body);
    const number = issues.length;
    res
      .status(201)
      .json({ number, html_url: `http://${req.get("Host")}/qa/vecinos/issues/${number}` });
  });
  app.get("/raw/qa/vecinos/main/*", (req, res) => {
    const bytes = files.get(req.params[0]);
    return bytes ? res.send(bytes) : res.sendStatus(404);
  });
  return { app, requests, files, issues };
}

test(
  "QA: recuperar la cuenta por SMTP y reportar a GitHub con y sin adjuntos",
  { timeout: 15_000 },
  async (t) => {
    const directory = mkdtempSync(path.join(tmpdir(), "vecinos-qa-integrations-"));
    const servers = [];
    const priorEnv = new Map();
    let db;
    t.after(async () => {
      try {
        await Promise.all(servers.map((close) => close()));
      } finally {
        try {
          db?.close();
          rmSync(directory, { recursive: true, force: true });
        } finally {
          for (const [name, value] of priorEnv) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
      }
    });

    const smtpPassword = secret();
    const messages = [];
    const tls = loopbackCertificate();
    const smtpPort = await listen(captureSmtp(tls, smtpPassword, messages), servers);
    const token = secret();
    const github = mockGithub(token);
    const githubOrigin = `http://${HOST}:${await listen(createServer(github.app), servers)}`;
    const app = express();
    const origin = `http://${HOST}:${await listen(createServer(app), servers)}`;
    for (const [name, value] of Object.entries({
      NODE_ENV: "test",
      APP_DATA_DIR: directory,
      APP_UPLOADS_DIR: path.join(directory, "uploads"),
      APP_REQUIRE_EXISTING_DB: "",
      APP_ADMIN_PASSWORD: secret(),
      APP_PROVIDER_KEY: "",
      APP_PUBLIC_URL: origin,
      APP_ALLOWED_ORIGINS: "",
      DATABASE_URL: "",
      GITHUB_ISSUES_TOKEN: token,
      GITHUB_ISSUES_REPO: "qa/vecinos",
      GITHUB_ISSUES_LABEL: LABEL,
      GITHUB_ISSUES_ATTACHMENTS_BRANCH: "main",
      GITHUB_ISSUES_API_URL: githubOrigin,
      GITHUB_ISSUES_RAW_URL: `${githubOrigin}/raw`,
    })) {
      priorEnv.set(name, process.env[name]);
      process.env[name] = value;
    }

    // Mantiene HTTP y Nodemailer reales; limita destinos y confía solo en el certificado local.
    const fetchReal = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, options) => {
      assert.ok([origin, githubOrigin].includes(new URL(url).origin), "Destino HTTP no local");
      return fetchReal(url, { ...options, redirect: "error", signal: AbortSignal.timeout(5000) });
    });
    const createTransport = nodemailer.createTransport.bind(nodemailer);
    t.mock.method(nodemailer, "createTransport", (options) => {
      assert.equal(options.host, HOST);
      assert.equal(options.port, smtpPort);
      return createTransport({ ...options, tls: { ...options.tls, ca: tls.cert } });
    });

    // Importar el router, sin server.js (que carga .env y arranca el worker periódico).
    ({ db } = await import("../../src/db.js"));
    const { default: router } = await import("../../src/routes/index.js");
    const { processRecoveryMail } = await import("../../src/password-recovery.js");
    const { processSignupMail } = await import("../../src/signup-verification.js");
    const { saveProviders } = await import("../../src/delivery-providers.js");
    saveProviders({
      smtp: {
        enabled: true,
        host: HOST,
        port: smtpPort,
        secure: true,
        user: "qa-smtp",
        password: smtpPassword,
        from: FROM,
      },
      sms: { provider: "twilio" },
      whatsapp: { provider: "twilio" },
    });
    app.use(express.json());
    app.use("/api", router);

    async function request(route, { body, cookie } = {}) {
      const multipart = body instanceof FormData;
      const response = await fetch(`${origin}/api${route}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined ? {} : { Origin: origin }),
          ...(body === undefined || multipart ? {} : { "Content-Type": "application/json" }),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined || multipart ? body : JSON.stringify(body),
      });
      return {
        status: response.status,
        data: await response.json(),
        cookie: response.headers.get("set-cookie")?.split(";", 1)[0],
      };
    }

    const usuario = "vecino-qa";
    const password = secret();
    const signup = await request("/auth/signup", {
      body: { usuario, email: EMAIL, password, aceptaPrivacidad: true },
    });
    assert.equal(signup.status, 202);
    assert.equal(signup.cookie, undefined);
    assert.match(signup.data.mensaje, /correo/i);
    assert.equal((await request("/auth/me")).status, 401);

    await processSignupMail();
    assert.equal(messages.length, 1);
    const verification = resetLink(messages[0].mime);
    const verifyToken = /^#verificar=([a-f0-9]{64})$/.exec(verification.hash);
    assert.ok(verifyToken, "El correo no contiene un token de verificación válido");
    assert.equal(
      (await request("/auth/signup/verify", { body: { token: verifyToken[1] } })).status,
      200,
    );
    const signin = await request("/auth/signin", { body: { usuario, password } });
    assert.equal(signin.status, 200);
    assert.ok(signin.cookie);
    assert.equal((await request("/auth/me", { cookie: signin.cookie })).status, 200);
    messages.length = 0;

    const forgot = (email) => request("/auth/forgot-password", { body: { email } });
    const known = await forgot(EMAIL);
    const unknown = await forgot("cuenta-inexistente@example.test");
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 200);
    assert.deepEqual(known.data, unknown.data);
    assert.deepEqual(Object.keys(known.data), ["mensaje"]);
    assert.equal(messages.length, 0);

    await processRecoveryMail(); // Camino de producción: cola, plantilla, Nodemailer y SMTP real.
    await processRecoveryMail();
    assert.equal(messages.length, 1);
    const delivery = db
      .prepare("SELECT outcome FROM access_audit WHERE action = ? AND resourceId = ?")
      .get("password-recovery.mail", signin.data.id);
    assert.equal(delivery?.outcome, "accepted");
    assert.equal(messages[0].from, FROM);
    assert.equal(messages[0].to, EMAIL);
    const link = resetLink(messages[0].mime);
    assert.equal(link.origin, origin);
    assert.equal(link.pathname, "/");
    assert.equal(link.search, "");
    const reset = /^#reset-password=([a-f0-9]{64})$/.exec(link.hash);
    assert.ok(reset, "El correo no contiene un token de recuperación válido");

    const newPassword = secret();
    const resetPassword = () =>
      request("/auth/reset-password", { body: { token: reset[1], password: newPassword } });
    const changed = await resetPassword();
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.data, { ok: true });
    assert.equal((await resetPassword()).status, 400);
    assert.equal((await request("/auth/me", { cookie: signin.cookie })).status, 401);
    const signinAgain = (password) => request("/auth/signin", { body: { usuario, password } });
    assert.equal((await signinAgain(password)).status, 401);
    const session = await signinAgain(newPassword);
    assert.equal(session.status, 200);
    assert.equal(session.data.id, signin.data.id);
    assert.ok(session.cookie);

    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
    const description = "El formulario no confirma la operación cuando se pulsa Guardar.";
    async function report(title, attachments) {
      const body = new FormData();
      body.set("title", title);
      body.set("description", description);
      if (attachments)
        body.set("files", new Blob([pdf], { type: "application/pdf" }), "detalle.pdf");
      const result = await request("/issues", { body, cookie: session.cookie });
      assert.equal(result.status, 201, JSON.stringify(result.data));
      assert.deepEqual(result.data, {
        number: attachments + 1,
        url: `${githubOrigin}/qa/vecinos/issues/${attachments + 1}`,
        attachments,
      });
      const issue = github.issues.at(-1);
      assert.equal(issue.title, title);
      assert.ok(issue.body.includes(description));
      assert.match(issue.body, /`vecino-qa`/);
      assert.deepEqual(issue.labels, [LABEL]);
      return issue.body;
    }

    const plain = await report("Reporte sin adjuntos", 0);
    assert.equal(github.issues.length, 1);
    assert.doesNotMatch(plain, /### Adjuntos/);
    assert.ok(github.requests.every(({ path }) => !/^\/(?:git|contents)\//.test(path)));

    const withFile = await report("Reporte con adjunto", 1);
    assert.equal(github.issues.length, 2);
    assert.equal(github.files.size, 1);
    const [uploadedPath, uploadedBytes] = [...github.files][0];
    assert.match(uploadedPath, /^reportes\/[^/]+\/[^/]+\.pdf$/);
    assert.deepEqual(uploadedBytes, pdf);
    const uploadIndex = github.requests.findIndex(({ method }) => method === "PUT");
    const issueIndex = github.requests.findLastIndex(
      ({ method, path }) => method === "POST" && path === "/issues",
    );
    assert.ok(uploadIndex >= 0 && uploadIndex < issueIndex, "Publicó el issue antes del adjunto");
    const rawUrl = `${githubOrigin}/raw/qa/vecinos/main/${uploadedPath}`;
    assert.ok(withFile.includes(`### Adjuntos\n- [detalle.pdf](${rawUrl})`));
    const download = await fetch(rawUrl);
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
  },
);
