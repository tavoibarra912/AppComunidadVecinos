import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as playwright } from "@playwright/test";

const ADMIN = "super_admin";
const NEIGHBOR = "urucp1";
const MANAGER = "ca1";
const AUDIT = "/api/audit";
const BOOTSTRAP = "/api/bootstrap";
const ME = "/api/auth/me";
const SESSION_COOKIE = "penarrubia_session";

function openQaDatabase() {
  const directory = process.env.QA_DATA_DIR;
  if (!directory || !path.isAbsolute(directory)) {
    throw new Error("QA_DATA_DIR debe apuntar al directorio absoluto creado por el runner de QA.");
  }
  // Sin fallback al repo ni creación de una base vacía; resuelve también symlinks/junctions.
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative !== "" && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
  };
  const realDirectory = realpathSync(directory);
  if (!inside(realpathSync(tmpdir()), realDirectory)) {
    throw new Error(
      "La instancia SQLite de QA debe estar bajo el directorio temporal del sistema.",
    );
  }
  const file = realpathSync(path.join(realDirectory, "penarrubia.db"));
  if (!inside(realDirectory, file)) throw new Error("La SQLite de QA no está en QA_DATA_DIR.");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (db.prepare("SELECT 1 FROM schema_migrations WHERE id = 'production-database-v1'").get()) {
      throw new Error("La base está marcada como producción.");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const test = playwright.extend({
  qaDb: async ({}, use) => {
    const db = openQaDatabase();
    try {
      await use(db);
    } finally {
      db.close();
    }
  },
});

test.beforeEach(({ baseURL }) => {
  const url = baseURL ? new URL(baseURL) : null;
  if (
    !url ||
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/" ||
    url.username ||
    url.password
  ) {
    throw new Error("Estas pruebas solo se ejecutan contra la app QA local.");
  }
});

const responseFor = (page, method, pathname) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === method && new URL(response.url()).pathname === pathname,
  );
const loginForm = (page) => page.locator("#login-signin-form");
const greeting = (page, usuario) =>
  page.getByRole("heading", { name: `Hola, ${usuario}`, exact: true });

async function dismissPendingNotice(page) {
  const response = await page.request.get("/api/privacy/status");
  expect(response.status()).toBe(200);
  if ((await response.json()).pending) {
    const notice = page.locator("#privacy-notice-dialog");
    await notice.getByRole("button", { name: "Cerrar aviso de privacidad", exact: true }).click();
    await expect(notice).toBeHidden();
  }
}

async function signIn(page, usuario, rol) {
  const form = loginForm(page);
  await form.locator('[name="usuario"]').fill(usuario);
  await form.locator('[name="password"]').fill(usuario); // Credenciales públicas del seed demo.
  const [response] = await Promise.all([
    responseFor(page, "POST", "/api/auth/signin"),
    form.getByRole("button", { name: "Iniciar sesión", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ usuario, rol });
  await expect(greeting(page, usuario)).toBeVisible();
  await expect(form).toBeHidden();
  await dismissPendingNotice(page);
}

async function signOut(page) {
  await page.locator("#user-menu-toggle").click();
  const [response] = await Promise.all([
    responseFor(page, "POST", "/api/auth/logout"),
    page.getByRole("menuitem", { name: "Cerrar sesión", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(loginForm(page)).toBeVisible();
  await expect(page.locator("main.layout")).toBeHidden();
  expect((await page.request.get(ME)).status()).toBe(401);
}

async function openAudit(page) {
  const section = page.locator("#administracion");
  await page.locator("#nav-administracion").click();
  await expect(page).toHaveURL(/\/administracion$/);
  await expect(section.getByRole("heading", { name: "Administración", exact: true })).toBeVisible();
  const audit = section.getByRole("button", { name: "Auditoría", exact: true });
  const [response] = await Promise.all([responseFor(page, "GET", AUDIT), audit.click()]);
  expect(response.status()).toBe(200);
  await expect(audit).toHaveAttribute("aria-selected", "true");
  await expect(section.getByRole("heading", { name: "Auditoría de seguridad" })).toBeVisible();
}

async function readBootstrap(page) {
  const response = await page.request.get(BOOTSTRAP);
  expect(response.status()).toBe(200);
  return response.json();
}

async function selectCombo(scope, value) {
  await scope.getByRole("combobox").click();
  await scope.locator(`[role="option"][data-value="${value}"]`).click();
}

test("5 · salir como superadmin, entrar como vecino y no recuperar Auditoría con Atrás", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page, ADMIN, "super_admin");
  const adminData = await readBootstrap(page);
  expect(adminData.communities.map(({ id }) => id)).toContain("com-demo-3");
  await openAudit(page);
  await page.locator("#nav-comunidades").click();
  await expect(page).toHaveURL(/\/comunidades$/);
  await signOut(page);

  await signIn(page, NEIGHBOR, "user");
  await expect(page).toHaveURL((url) => url.pathname === "/" && !url.search && !url.hash);
  await expect(page.locator("#nav-administracion")).toBeHidden();
  await expect(page.locator("#nav-comunidades")).toHaveText("Mi Comunidad");
  const personal = await readBootstrap(page);
  expect(personal.currentUser).toMatchObject({ usuario: NEIGHBOR, rol: "user" });
  expect(personal.communities.map(({ id }) => id)).not.toContain("com-demo-3");
  expect(personal.users.map(({ usuario }) => usuario)).toEqual([NEIGHBOR]);
  expect((await page.request.get(AUDIT)).status()).toBe(403);

  // La entrada inmediatamente anterior de la misma SPA es /administracion.
  // popstate debe rechazarla con la identidad actual y devolver al Inicio.
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/" && !url.search && !url.hash);
  await expect(greeting(page, NEIGHBOR)).toBeVisible();
  await expect(page.locator("#administracion")).toBeHidden();
  await expect(page.getByRole("heading", { name: "Auditoría de seguridad" })).toBeHidden();
});

test("5 · cambiar de comunidad recalcula el panel sin ampliar el ámbito del gestor", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page, MANAGER, "community_admin");
  const { currentUser, communities, properties } = await readBootstrap(page);
  expect(currentUser).toMatchObject({ usuario: MANAGER, rol: "community_admin" });
  const first = "com-demo-1";
  const second = "com-demo-2";
  const unassigned = "com-demo-3";
  const allowedIds = communities.map(({ id }) => id);
  expect(allowedIds).toEqual(expect.arrayContaining([first, second]));
  expect(allowedIds).not.toContain(unassigned);
  expect(
    (
      await page.request.post(`/api/fees/communities/${unassigned}/preview`, {
        data: { period: "2025-03" },
      })
    ).status(),
  ).toBe(403);
  expect(properties.some(({ communityId }) => communityId === unassigned)).toBe(false);
  expect(properties.filter(({ communityId }) => communityId === first).length).toBeGreaterThan(0);
  expect(properties.filter(({ communityId }) => communityId === second).length).toBeGreaterThan(0);

  const home = page.locator("#home-dashboard");
  const filter = home.locator(".dashboard-filter");
  // Estos valores salen de bootstrap; así las comprobaciones no dependen de
  // que la cantidad de inmuebles del seed demo permanezca constante.
  const metric = (label) =>
    home.locator(".dashboard-metric").filter({ has: page.getByText(label, { exact: true }) });
  const assertScope = async (id) => {
    const name = communities.find((row) => row.id === id)?.name;
    await expect(filter.locator("#dashboard-community")).toHaveValue(id);
    if (name) await expect(filter.getByRole("combobox")).toHaveValue(name);
    await expect(metric("Comunidades").locator("strong")).toHaveText(
      String(id ? 1 : communities.length),
    );
    await expect(metric("Inmuebles").locator("strong")).toHaveText(
      String(id ? properties.filter((row) => row.communityId === id).length : properties.length),
    );
  };
  await assertScope("");
  await filter.getByRole("combobox").click();
  await expect(filter.getByRole("listbox")).toBeVisible();
  await expect(filter.locator(`[role="option"][data-value="${second}"]`)).toBeVisible();
  await expect(filter.locator(`[role="option"][data-value="${unassigned}"]`)).toHaveCount(0);
  await filter.locator(`[role="option"][data-value="${first}"]`).click();
  await assertScope(first);
  await selectCombo(filter, second);
  await assertScope(second);
  await selectCombo(filter, "");
  await assertScope("");
});

test("5 · la caducidad real en SQLite deniega la API y devuelve la SPA al login", async ({
  page,
  context,
  qaDb,
}) => {
  await page.goto("/");
  await signIn(page, ADMIN, "super_admin");
  const before = await page.request.get(ME);
  expect(before.status()).toBe(200);
  expect((await page.request.get(AUDIT)).status()).toBe(200);
  const { id } = await before.json();
  const cookie = (await context.cookies(page.url())).find(({ name }) => name === SESSION_COOKIE);
  if (!cookie) throw new Error("Falta la cookie de sesión emitida por QA.");
  const hash = createHash("sha256").update(cookie.value).digest("hex");
  const expiredAt = Date.now() - 60_000;
  const change = qaDb
    .prepare("UPDATE sessions SET expiresAt=? WHERE tokenHash=? AND userId=? AND expiresAt>?")
    .run(expiredAt, hash, id, Date.now());
  expect(change.changes).toBe(1);
  // Ni logout ni borrado de la cookie: la misma credencial queda en el navegador.
  const stillPresent = (await context.cookies(page.url())).some(
    ({ name, value }) => name === SESSION_COOKIE && value === cookie.value,
  );
  expect(stillPresent).toBe(true);
  expect((await page.request.get(ME)).status()).toBe(401);
  expect((await page.request.get(AUDIT)).status()).toBe(401);

  const [response] = await Promise.all([
    responseFor(page, "GET", BOOTSTRAP),
    page.getByRole("button", { name: "Actualizar datos", exact: true }).click(),
  ]);
  expect(response.status()).toBe(401);
  await expect(loginForm(page)).toBeVisible();
  await expect(page.locator("main.layout")).toBeHidden();
  await expect(greeting(page, ADMIN)).toBeHidden();
  await page.goto("/administracion");
  await expect(loginForm(page)).toBeVisible();
  await expect(page.locator("#administracion")).toBeHidden();
});

test("5 · una pestaña abierta no conserva Administración tras cambiar la cuenta en otra", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await signIn(page, ADMIN, "super_admin");
  const other = await context.newPage();
  await other.goto("/");
  await expect(greeting(other, ADMIN)).toBeVisible();
  await dismissPendingNotice(other);
  await openAudit(other);

  await page.bringToFront();
  await signOut(page);
  await signIn(page, NEIGHBOR, "user");
  const identity = await other.request.get(ME);
  expect(identity.status()).toBe(200);
  expect(await identity.json()).toMatchObject({ usuario: NEIGHBOR, rol: "user" });
  expect((await other.request.get(AUDIT)).status()).toBe(403);

  // Sin recarga manual ni navegación: la otra pestaña se actualiza sola.
  await other.bringToFront();
  await expect(
    other.locator("#administracion"),
    "No debe quedar visible la vista del superadmin",
  ).toBeHidden();
  await expect(other.locator("#nav-administracion")).toBeHidden();
  await expect(greeting(other, NEIGHBOR)).toBeVisible();
  await expect(loginForm(other)).toBeHidden();
});

function makeCascadeFixture(db, actorId) {
  const prefix = `qa-cascade-${randomUUID()}`;
  const key = (part) => `${prefix}-${part}`;
  const community = key("comunidad");
  const external = key("externa");
  const property = key("inmueble");
  const sibling = key("otro-inmueble");
  const owner = key("titular");
  const coowner = key("cotitular");
  const tenant = key("inquilino");
  const account = key("cuenta");
  const receipt = key("recibo");
  const payment = key("cobro");
  const post = key("publicacion");
  const folder = key("carpeta");
  const event = key("evento");
  const parcel = key("finca");
  const plan = key("acuerdo");
  const communityName = `QA Comunidad ${prefix}`;
  const externalName = `QA Externa ${prefix}`;
  const plot = `QA Inmueble ${prefix}`;
  const siblingPlot = `QA Otro inmueble ${prefix}`;
  const ownerName = `QA Titular ${prefix}`;
  const tenantName = `QA Inquilino ${prefix}`;
  const time = new Date().toISOString();
  // Mantener este recibo fuera de la ventana de recordatorios del worker.
  // La deuda y los avisos ya existentes deben permanecer estables al cancelar.
  const date = new Date(time);
  const month = (offset, day) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, day))
      .toISOString()
      .slice(0, 10);
  const created = { createdAt: time };
  const fiscal = { communityId: community, actorId, ...created };
  const distribution = JSON.stringify({ propertyIds: [property] });
  const json = JSON.stringify;

  const rows = {
    communities: [
      { id: community, name: communityName, nif: community },
      { id: external, name: externalName, nif: external },
    ],
    users: [{ id: account, usuario: account, nombre: ownerName, rol: "user" }],
    parcels: [{ id: parcel, communityId: community, name: "Finca matriz QA" }],
    owners: [
      {
        id: owner,
        name: ownerName,
        surname: "Prueba",
        dni: owner,
        userId: account,
        isMember: 1,
        communityId: community,
        communityName,
        propertyId: property,
        propertyIds: json([property, sibling]),
      },
      {
        id: coowner,
        name: `QA Cotitular ${prefix}`,
        surname: "Prueba",
        dni: coowner,
        propertyId: property,
        propertyIds: json([property]),
      },
    ],
    properties: [
      {
        id: property,
        communityId: community,
        communityName,
        parcelId: parcel,
        plot,
        ownerIds: json([owner, coowner]),
        ownerPercentages: json({ [owner]: 50, [coowner]: 50 }),
        tenantIds: json([tenant]),
      },
      {
        id: sibling,
        communityId: external,
        communityName: externalName,
        plot: siblingPlot,
        ownerIds: json([owner]),
        ownerPercentages: json({ [owner]: 100 }),
      },
    ],
    tenants: [
      {
        id: tenant,
        ownerId: owner,
        propertyId: property,
        name: tenantName,
        surname: "Prueba",
        contractStart: "2025-01-01",
      },
    ],
    document_folders: [
      { id: folder, entityType: "property", entityId: property, name: "QA", nameKey: "qa" },
    ],
    fee_plans: [{ id: plan, ...fiscal, effectiveFrom: month(4, 1), data: "{}" }],
    fee_receipts: [
      {
        id: receipt,
        ...fiscal,
        propertyId: property,
        planId: plan,
        period: month(4, 1),
        periodEnd: month(5, 0),
        dueDate: month(4, 10),
        amount: 10_000,
        snapshot: json({
          owners: [{ id: owner }, { id: coowner }],
          currency: "EUR",
          property: plot,
        }),
      },
    ],
    fee_payments: [
      {
        id: payment,
        ...fiscal,
        ownerId: owner,
        amount: 4_000,
        paidOn: time.slice(0, 10),
        method: "transfer",
        reference: "QA",
        requestId: payment,
      },
    ],
    fee_allocations: [{ receiptId: receipt, paymentId: payment, amount: 4_000 }],
    fee_assessments: [
      {
        id: key("derrama"),
        ...fiscal,
        name: "Derrama QA",
        totalAmount: 10_000,
        data: distribution,
      },
    ],
    service_bills: [
      {
        id: key("servicio"),
        ...fiscal,
        service: "agua",
        period: "2026-01",
        issueDate: "2026-01-01",
        dueDate: "2026-01-10",
        totalAmount: 10_000,
        data: distribution,
      },
    ],
    fee_events: [
      {
        id: event,
        receiptId: receipt,
        ownerId: owner,
        kind: "issued",
        eventKey: event,
        title: "Cuota QA",
        message: "Cuota QA",
        ...created,
      },
    ],
    fee_mail: [{ eventId: event, state: "sent", updatedAt: time }],
    owner_notifications: [
      { id: key("aviso"), ownerId: owner, title: "Aviso QA", feeReceiptId: receipt },
    ],
    admin_emails: [{ id: key("buzon"), ownerId: owner, subject: "Aviso para administración QA" }],
    communication_posts: [
      {
        id: post,
        communityId: community,
        data: json({
          id: post,
          type: "notice",
          title: "Publicación QA",
          body: "Aviso y adjunto del caso QA.",
          communityId: community,
          status: "published",
          publishAt: time,
          priority: "normal",
          channels: [],
          audience: { mode: "all", ownerIds: [], tenantIds: [], propertyIds: [] },
        }),
        createdBy: actorId,
        updatedAt: time,
        ...created,
      },
    ],
    communication_recipients: [{ postId: post, userId: account }],
    communication_audit: [
      // Ya materializada: el worker no recompone destinatarios ni encola envíos.
      { id: key("publicada"), postId: post, userId: actorId, action: "published", ...created },
    ],
    communication_comments: [
      { id: key("comentario"), postId: post, userId: account, body: "QA", ...created },
    ],
    communication_files: [
      {
        id: key("adjunto-publicacion"),
        postId: post,
        name: "aviso-qa.txt",
        mime: "text/plain",
        content: Buffer.from("Adjunto de publicación QA"),
        kind: "attachment",
        createdBy: actorId,
        ...created,
      },
    ],
    communication_outbox: [
      {
        id: key("envio"),
        postId: post,
        userId: account,
        channel: "email",
        kind: "created",
        version: 1,
        state: "sent",
        updatedAt: time,
        ...created,
      },
    ],
  };

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [table, records] of Object.entries(rows)) {
      for (const row of records) {
        const columns = Object.keys(row);
        db.prepare(
          `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
        ).run(...Object.values(row));
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const rowKey = {
    fee_allocations: "receiptId",
    fee_mail: "eventId",
    fee_events: "receiptId",
    fee_proofs: "receiptId",
    owner_notifications: "ownerId",
    admin_emails: "ownerId",
    documents: "entityId",
    document_folders: "entityId",
    communication_recipients: "postId",
    communication_audit: "postId",
    communication_comments: "postId",
    communication_files: "postId",
    communication_outbox: "postId",
    communication_ballots: "postId",
    communication_voting_census: "postId",
    service_attachments: "serviceBillId",
  };
  const snapshot = () => ({
    ...Object.fromEntries(
      [
        ...Object.keys(rows),
        "documents",
        "fee_proofs",
        "communication_ballots",
        "communication_voting_census",
        "service_attachments",
      ].map((table) => {
        const column = rowKey[table] || "id";
        const fields = table === "users" ? "id, usuario, nombre, rol, activo" : "*";
        return [
          table,
          db
            .prepare(`SELECT ${fields} FROM ${table} WHERE ${column} LIKE ? ORDER BY rowid`)
            .all(`${prefix}-%`),
        ];
      }),
    ),
    archives: db
      .prepare(
        "SELECT id FROM cascade_archives WHERE EXISTS (SELECT 1 FROM json_each(communityIds) WHERE value = ?)",
      )
      .all(community),
    deletions: db
      .prepare(
        "SELECT id FROM access_audit WHERE resourceId = ? AND action LIKE '%.cascade-deleted'",
      )
      .all(community),
  });
  return {
    rows,
    snapshot,
    community,
    communityName,
    external,
    externalName,
    sibling,
    siblingPlot,
    property,
    plot,
    owner,
    ownerName,
    coowner,
    tenant,
    tenantName,
    account,
    folder,
  };
}

async function communityDeletionFlow({ page, context, qaDb }, execute) {
  test.setTimeout(90_000);
  await page.goto("/");
  await signIn(page, ADMIN, "super_admin");
  const { currentUser } = await readBootstrap(page);
  const fixture = makeCascadeFixture(qaDb, currentUser.id);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLfsAAAAASUVORK5CYII=",
    "base64",
  );
  const upload = await page.request.post("/api/documents", {
    multipart: {
      entityType: "property",
      entityId: fixture.property,
      folderId: fixture.folder,
      files: { name: "resguardo-qa.png", mimeType: "image/png", buffer: png },
    },
  });
  expect(upload.status()).toBe(201);
  const [document] = await upload.json();
  const assertFile = async () => {
    const download = await page.request.get(`/api/documents/${document.id}/download`);
    expect(download.status()).toBe(200);
    expect((await download.body()).equals(png)).toBe(true);
  };
  const before = fixture.snapshot();
  for (const [table, records] of Object.entries(fixture.rows)) {
    expect(before[table], `${table}: filas de partida`).toHaveLength(records.length);
  }
  expect(before.documents).toEqual([
    expect.objectContaining({ id: document.id, folderId: fixture.folder }),
  ]);
  expect(before.archives).toEqual([]);
  expect(before.deletions).toEqual([]);
  await assertFile();

  const deletes = [];
  // Observa cualquier DELETE de la SPA durante el caso y lo aborta si aparece,
  // de forma que el fallo no elimine ni siquiera el fixture del runner.
  if (!execute)
    await context.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const request = route.request();
        if (request.method() !== "DELETE") return route.continue();
        deletes.push(new URL(request.url()).pathname);
        return route.abort();
      },
    );

  const previewPath = `/api/communities/${fixture.community}/cascade-preview`;
  try {
    // Recargar el estado tras crear el caso en la instancia QA.
    await page.goto("/comunidades");
    const section = page.locator("#comunidades");
    await expect(section).toBeVisible();
    await dismissPendingNotice(page);
    const search = section.locator("#search");
    await search.fill(fixture.communityName);
    const row = section.getByRole("row").filter({ hasText: fixture.communityName });
    await row.getByRole("button", { name: "Eliminar con asistente", exact: true }).click();
    const wizard = page.getByRole("dialog", { name: "Eliminar con asistente", exact: true });
    await expect(wizard).toBeVisible();
    const [previewResponse] = await Promise.all([
      responseFor(page, "GET", previewPath),
      wizard.getByRole("button", { name: "Evaluar dependencias", exact: true }).click(),
    ]);
    expect(previewResponse.status()).toBe(200);
    const preview = await previewResponse.json();
    expect(preview).toMatchObject({
      entity: { id: fixture.community, type: "community" },
      properties: [
        {
          id: fixture.property,
          ownerIds: [fixture.owner, fixture.coowner],
          tenants: [fixture.tenant],
        },
      ],
      owners: expect.arrayContaining([
        expect.objectContaining({
          id: fixture.owner,
          userId: fixture.account,
          relationships: expect.arrayContaining([
            expect.objectContaining({ id: fixture.property, communityId: fixture.community }),
            expect.objectContaining({ id: fixture.sibling, communityId: fixture.external }),
          ]),
        }),
        expect.objectContaining({ id: fixture.coowner }),
      ]),
      tenants: [
        {
          id: fixture.tenant,
          propertyId: fixture.property,
          ownerId: fixture.owner,
          contractStart: "2025-01-01",
        },
      ],
      finance: { receipts: 1, payments: 1, sharedReceipts: 1, amount: 10_000, allocated: 4_000 },
      charges: { fee_plans: 1, fee_assessments: 1, service_bills: 1 },
      documents: 1,
      notifications: 2,
      posts: 1,
    });
    await expect(
      wizard.getByText(
        /1 inmuebles · 2 propietarios · 1 inquilinos · 1 recibos · 1 pagos · 1 documentos · 2 notificaciones · 1 publicaciones/,
      ),
    ).toBeVisible();
    await expect(
      wizard.getByText(`${fixture.siblingPlot} · ${fixture.externalName}`, { exact: true }),
    ).toBeVisible();
    await expect(
      wizard.getByText(`${fixture.tenantName} Prueba: contrato 2025-01-01 / sin fin`, {
        exact: true,
      }),
    ).toBeVisible();

    const next = wizard.getByRole("button", { name: "Continuar", exact: true });
    await next.click();
    const choose = (label, value) =>
      selectCombo(
        wizard.locator("label").filter({ has: page.getByText(label, { exact: true }) }),
        value,
      );
    await choose("Acción", "delete_property");
    await choose(`${fixture.ownerName} Prueba`, "delete_owner");
    await choose(`${fixture.tenantName} Prueba · contrato 2025-01-01 / sin fin`, "remove_tenant");
    await choose("Cuotas, pagos, derramas y servicios afectados", "delete");
    await choose("Documentos de los perfiles eliminados", "delete");
    await choose("Notificaciones de los propietarios eliminados", "delete");
    await choose("Publicaciones", "delete");
    await choose("Cuentas de los perfiles eliminados", "delete_user");
    const [reviewResponse] = await Promise.all([
      responseFor(page, "POST", previewPath),
      next.click(),
    ]);
    expect(reviewResponse.status()).toBe(200);
    const review = await reviewResponse.json();
    expect(review).toMatchObject({
      deletedOwners: [fixture.owner],
      deletedProperties: [fixture.property],
      requiresGlobalDelete: true,
      requiresSharedFinancial: true,
      accounts: [{ id: fixture.account, usuario: fixture.account, rol: "user" }],
    });
    await expect(
      wizard.getByRole("heading", { name: "Revisa el alcance antes de ejecutar" }),
    ).toBeVisible();
    await expect(
      wizard.getByRole("button", { name: "Ejecutar operación", exact: true }),
    ).toBeVisible();
    await expect(
      wizard.getByText(`Cuenta de acceso que se eliminará: ${fixture.account} (user)`),
    ).toBeVisible();
    if (execute) {
      for (const checkbox of await wizard.getByRole("checkbox").all()) await checkbox.check();
      const path = `/api/communities/${fixture.community}`;
      const [deletion] = await Promise.all([
        responseFor(page, "DELETE", path),
        wizard.getByRole("button", { name: "Ejecutar operación", exact: true }).click(),
      ]);
      expect(deletion.status(), await deletion.text()).toBe(200);
      const { archiveId } = await deletion.json();
      await expect(wizard.getByRole("heading", { name: "Operación completada" })).toBeVisible();
      await expect(row).toHaveCount(0);
      const [archive] = await Promise.all([
        responseFor(page, "GET", `/api/cascade-archives/${archiveId}`),
        wizard.getByRole("button", { name: "Consultar acta y documentos conservados" }).click(),
      ]);
      expect(archive.status()).toBe(200);
      await expect(wizard.getByText(fixture.communityName, { exact: false }).first()).toBeVisible();

      const stored = fixture.snapshot();
      for (const table of [
        "users",
        "tenants",
        "fee_receipts",
        "fee_payments",
        "fee_assessments",
        "service_bills",
        "communication_posts",
        "communication_comments",
        "documents",
      ])
        expect(stored[table], table).toEqual([]);
      expect(stored.communities.map(({ id }) => id)).toEqual([fixture.external]);
      expect(stored.properties).toEqual([
        expect.objectContaining({ id: fixture.sibling, ownerIds: "[]" }),
      ]);
      expect(stored.owners.map(({ id }) => id)).toEqual([fixture.coowner]);
      expect(stored.archives).toEqual([{ id: archiveId }]);
      expect(stored.deletions).toHaveLength(1);
      return;
    }
    await wizard.getByRole("button", { name: "Cerrar", exact: true }).click();
    await expect(wizard).toHaveCount(0);
    await expect(row).toBeVisible();

    // Segunda lectura del grafo real; el token incorpora relaciones y no solo recuentos.
    const after = await page.request.get(previewPath);
    expect(after.status()).toBe(200);
    expect(await after.json()).toEqual(preview);
  } finally {
    if (!execute) {
      for (const [table, records] of Object.entries(fixture.snapshot())) {
        expect.soft(records, `${table}: estado tras cancelar`).toEqual(before[table]);
      }
      await assertFile();
      expect(deletes, "No se debe emitir ningún DELETE al cancelar").toEqual([]);
    }
  }
}

test("6 · cancelar en el resumen de borrado conserva todas las dependencias y no emite DELETE", ({
  page,
  context,
  qaDb,
}) => communityDeletionFlow({ page, context, qaDb }, false));

test("6 · confirmar el borrado avanzado elimina las dependencias y permite consultar el acta", ({
  page,
  context,
  qaDb,
}) => communityDeletionFlow({ page, context, qaDb }, true));
