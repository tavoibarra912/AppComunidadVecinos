import { expect, test } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import path from "node:path";

const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");

/** Fixture: invitación pendiente con un OTP conocido, sin depender de un SMTP real. */
function seedInvitation(profile = "propietario") {
  const db = new DatabaseSync(path.join(process.env.QA_DATA_DIR, "penarrubia.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  const property = db
    .prepare("SELECT * FROM properties WHERE ownerIds <> '[]' ORDER BY createdAt LIMIT 1")
    .get();
  expect(property, "el fixture necesita un inmueble con propietario").toBeTruthy();
  const community = db.prepare("SELECT * FROM communities WHERE id=?").get(property.communityId);
  const suffix = crypto.randomBytes(4).toString("hex");
  const token = crypto.randomBytes(32).toString("hex");
  const userId = `user-e2e-invite-${suffix}`;
  const ownerId = `owner-e2e-invite-${suffix}`;
  const tenantId = `tenant-e2e-invite-${suffix}`;
  const invitationId = `inv-e2e-${suffix}`;
  const propertyOwnerId =
    JSON.parse(property.ownerIds || "[]").find((id) =>
      db.prepare("SELECT id FROM owners WHERE id=?").get(id),
    ) || "";
  const numero = String(20000000 + (crypto.randomInt(1, 70000000) % 70000000)).padStart(8, "0");
  const dni = `${numero}${"TRWAGMYFPDXBNJZSQVHLCKE"[Number(numero) % 23]}`;
  const usuario = `e2e_invitado_${suffix}`;
  const email = `${usuario}@example.test`;
  const password = "clave-e2e-123";
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id,nombre,apellido,usuario,email,phone,address,province,city,postalCode,rol,activo,passwordHash)
     VALUES (?,?,?,?,?,?,?,?,?,?, 'user',1,'')`,
  ).run(
    userId,
    "Invitada",
    "E2E",
    usuario,
    email,
    "600999888",
    "Calle de la Prueba 1",
    "Madrid",
    "Madrid",
    "28001",
  );
  if (profile !== "inquilino") {
    db.prepare(
      `INSERT INTO owners
        (id,name,surname,documentType,dni,isMember,communityId,communityName,propertyIds,
         phone,email,address,province,city,postalCode,userId)
       VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      ownerId,
      "Invitada",
      "E2E",
      "DNI",
      dni,
      property.communityId,
      community?.name || property.communityName || "",
      JSON.stringify([property.id]),
      "600999888",
      email,
      "Calle de la Prueba 1",
      "Madrid",
      "Madrid",
      "28001",
      userId,
    );
    db.prepare("UPDATE owners SET propertyId=? WHERE id=?").run(property.id, ownerId);
  }
  if (profile !== "propietario") {
    db.prepare(
      `INSERT INTO tenants
        (id,ownerId,propertyId,name,surname,documentType,documentId,phone,email,address,
         province,city,postalCode,userId)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      tenantId,
      propertyOwnerId,
      property.id,
      "Invitada",
      "E2E",
      "DNI",
      dni,
      "600999888",
      email,
      "Calle de la Prueba 1",
      "Madrid",
      "Madrid",
      "28001",
      userId,
    );
  }
  db.prepare(
    `INSERT INTO user_invitations
      (id,userId,ownerId,tenantId,tokenHash,email,phone,channels,phoneRequired,communityId,state,expiresAt,createdAt,createdBy)
     VALUES (?,?,?,?,?,?,?,'["email"]',0,?,'pending',?,?,'e2e')`,
  ).run(
    invitationId,
    userId,
    profile === "inquilino" ? "" : ownerId,
    profile === "propietario" ? "" : tenantId,
    digest(token),
    email,
    "600999888",
    property.communityId || "",
    Date.now() + 3600000,
    now,
  );
  db.prepare(
    `INSERT INTO contact_verification_challenges
      (id,tipo,destino,codigo,createdAt,expiresAt,confirmed,attempts,userId,invitationId)
     VALUES (?,?,?,?,?,?,0,0,?,?)`,
  ).run(
    `chal-e2e-${suffix}`,
    "email",
    email,
    digest("123456"),
    Date.now(),
    Date.now() + 600000,
    userId,
    invitationId,
  );
  db.close();
  return { token, usuario, password, dni, profile };
}

test("invitación: abrir enlace, verificar contacto, completar y volver a iniciar sesión", async ({
  page,
}) => {
  const fixture = seedInvitation();
  await page.goto(`/#activar=${fixture.token}`);
  const view = page.locator("#login-view-activar");
  await expect(view).toBeVisible();
  // Antes de verificar el email no se revela el nombre de la ficha.
  await expect(view.locator("#login-activar-sub")).toContainText("Invitación de alta como");
  await expect(page).toHaveURL(/\/$/u);
  await expect(view.locator("#login-activar-form")).toBeHidden();

  await view.locator("#login-activar-email-code").fill("123456");
  await view.locator("#login-activar-email-confirm").click();
  await expect(view.locator("#login-activar-verified")).toBeVisible();
  await expect(view.locator("#login-activar-sub")).toContainText("Invitada E2E");
  await expect(view.locator("#login-activar-form")).toBeVisible();
  await expect(view.locator("#login-activar-contacts-panel")).toBeHidden();
  await expect(view.locator("#login-activar-phone-block")).toBeHidden();
  // La invitación ya conoce a la persona: nombre y apellidos vienen cargados.
  await expect(view.locator('[name="nombre"]')).toHaveValue("Invitada");
  await expect(view.locator('[name="apellido"]')).toHaveValue("E2E");

  await view.locator('[name="documento"]').fill(fixture.dni);
  await view.locator('[name="direccion"]').fill("Calle de la Prueba 1");
  // Igual que en el resto de formularios, provincia y municipio completan el
  // código postal (y viceversa) mediante el catálogo territorial.
  await view.locator('[name="provincia"]').selectOption("Madrid", { force: true });
  await view
    .locator('[name="localidad"]')
    .selectOption({ label: "Madrid (Madrid)" }, { force: true });
  await view.locator('[name="codigoPostal"]').selectOption("28001", { force: true });
  await expect(view.locator('[name="codigoPostal"]')).toHaveValue("28001");
  await view.locator('[name="password"]').fill(fixture.password);
  await view.locator('[name="password2"]').fill(fixture.password);
  await view.locator('[name="aceptaPrivacidad"]').check();
  const activation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/activation/complete" &&
      response.request().method() === "POST",
  );
  await view.getByRole("button", { name: "Activar mi cuenta" }).click();
  expect((await activation).status()).toBe(200);
  await expect(page.locator("#login-screen")).toBeHidden();
  await expect(page.locator("#home")).toBeVisible();
  const bootstrap = await page.request.get("/api/bootstrap");
  const { currentUser, owners } = await bootstrap.json();
  expect(currentUser).toMatchObject({ usuario: fixture.usuario, rol: "user" });
  expect(owners.some((owner) => owner.userId === currentUser.id)).toBe(true);

  await page.context().clearCookies();
  await page.goto("/");
  const form = page.locator("#login-signin-form");
  await form.locator('[name="usuario"]').fill(fixture.usuario);
  await form.locator('[name="password"]').fill(fixture.password);
  const signin = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/signin" &&
      response.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Iniciar sesión" }).click();
  expect((await signin).status()).toBe(200);
  await expect(page.locator("#home")).toBeVisible();
});

async function completeProfileActivation(page, fixture) {
  await page.context().clearCookies();
  await page.goto("/");
  await page.goto(`/#activar=${fixture.token}`);
  const view = page.locator("#login-view-activar");
  await expect(view).toBeVisible();
  await expect(view.locator("#login-activar-sub")).toContainText(
    fixture.profile === "inquilino"
      ? "Invitación de alta como inquilino"
      : "Invitación de alta como propietario e inquilino",
  );
  await view.locator("#login-activar-email-code").fill("123456");
  await view.locator("#login-activar-email-confirm").click();
  await expect(view.locator("#login-activar-verified")).toBeVisible();
  await expect(view.locator("#login-activar-form")).toBeVisible();
  await view.locator('[name="documento"]').fill(fixture.dni);
  await view.locator('[name="direccion"]').fill("Calle de la Prueba 1");
  await view.locator('[name="provincia"]').selectOption("Madrid", { force: true });
  await view
    .locator('[name="localidad"]')
    .selectOption({ label: "Madrid (Madrid)" }, { force: true });
  await view.locator('[name="codigoPostal"]').selectOption("28001", { force: true });
  await view.locator('[name="password"]').fill(fixture.password);
  await view.locator('[name="password2"]').fill(fixture.password);
  await view.locator('[name="aceptaPrivacidad"]').check();
  const activation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/auth/activation/complete" &&
      response.request().method() === "POST",
  );
  await view.getByRole("button", { name: "Activar mi cuenta" }).click();
  expect((await activation).status()).toBe(200);
  await expect(page.locator("#home")).toBeVisible();
  const bootstrap = await (await page.request.get("/api/bootstrap")).json();
  expect(bootstrap.currentUser.usuario).toBe(fixture.usuario);
  expect(
    bootstrap.owners.some((owner) => owner.userId === bootstrap.currentUser.id),
    "el propietario solo aparece en el perfil ambos",
  ).toBe(fixture.profile === "ambos");
  expect(
    bootstrap.tenants.some((tenant) => tenant.userId === bootstrap.currentUser.id),
    "el inquilino queda vinculado a su cuenta",
  ).toBe(true);
}

test("invitación: alta de inquilino y de propietario e inquilino", async ({ page }) => {
  test.setTimeout(120_000);
  for (const profile of ["inquilino", "ambos"]) {
    const fixture = seedInvitation(profile);
    await completeProfileActivation(page, fixture);
  }
});

test("invitación: un token desconocido no habilita el formulario", async ({ page }) => {
  await page.goto(`/#activar=${"a".repeat(64)}`);
  const view = page.locator("#login-view-activar");
  await expect(view).toBeVisible();
  await expect(view.locator("#login-activar-form")).toBeHidden();
  await expect(view.locator("#login-activar-error")).toContainText("no es válida");
});

const DNI_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

function fixtureDni() {
  const number = 30_000_000 + crypto.randomInt(0, 60_000_000);
  return `${number}${DNI_LETTERS[number % 23]}`;
}

function fixturePhone() {
  return `6${String(crypto.randomInt(10_000_000, 99_999_999))}`;
}

// La configuración de proveedores es global en la base QA: se restaura al
// terminar el archivo para que los recorridos posteriores arranquen como antes.
let restoreProviders = null;

test.afterAll(() => {
  restoreProviders?.();
  restoreProviders = null;
});

function adminFixture() {
  const database = path.join(process.env.QA_DATA_DIR, "penarrubia.db");
  const db = new DatabaseSync(database);
  db.exec("PRAGMA busy_timeout = 5000");
  const previous = db.prepare("SELECT data FROM communication_providers WHERE id='global'").get();
  // SMTP habilitado para que el alta valide el canal. La cola manual del runner
  // impide que se abra una conexión real durante el E2E.
  const providers = {
    smtp: {
      enabled: true,
      host: "127.0.0.1",
      port: 2525,
      secure: false,
      // Relleno ficticio: el canal exige credenciales completas para ofrecerse.
      user: "qa@example.test",
      password: "qa-playwright",
      from: "qa@example.test",
      fromName: "QA Vecinos",
    },
    sms: { enabled: false, provider: "twilio", accountSid: "", token: "", from: "" },
    whatsapp: {
      enabled: false,
      provider: "twilio",
      accountSid: "",
      token: "",
      from: "",
      contentSid: "",
    },
  };
  restoreProviders = () => {
    const restore = new DatabaseSync(database);
    try {
      restore.exec("PRAGMA busy_timeout = 5000");
      if (previous)
        restore
          .prepare("UPDATE communication_providers SET data=? WHERE id='global'")
          .run(previous.data);
      else restore.prepare("DELETE FROM communication_providers WHERE id='global'").run();
    } finally {
      restore.close();
    }
  };
  const owner = db
    .prepare(
      "SELECT * FROM owners WHERE userId='' AND email<>'' AND phone<>'' AND propertyIds<>'[]' AND TRIM(name)<>'' AND TRIM(surname)<>'' ORDER BY id LIMIT 1",
    )
    .get();
  expect(owner, "el fixture necesita una ficha de propietario sin cuenta").toBeTruthy();
  const property = db.prepare("SELECT * FROM properties ORDER BY id LIMIT 1").get();
  expect(property, "el fixture necesita un inmueble").toBeTruthy();
  const suffix = crypto.randomBytes(4).toString("hex");
  const persona = {
    nombre: "Alta",
    apellido: `Administración ${suffix}`,
    documento: fixtureDni(),
    email: `alta.admin.${suffix}@example.test`,
    telefono: fixturePhone(),
    direccion: "Calle del Alta 9",
    localidad: "Madrid",
    provincia: "Madrid",
    codigoPostal: "28001",
  };
  const bulk = {
    nombre: "Importada",
    apellido: `CSV ${suffix}`,
    documento: fixtureDni(),
    email: `importada.csv.${suffix}@example.test`,
    telefono: fixturePhone(),
    direccion: "Calle de la Importación 4",
    localidad: "Madrid",
    provincia: "Madrid",
    codigoPostal: "28001",
  };
  const csv = [
    "perfil;nombre;apellido;documento;email;telefono;direccion;localidad;provincia;codigo_postal;comunidad;inmueble;canal",
    [
      "propietario",
      bulk.nombre,
      bulk.apellido,
      bulk.documento,
      bulk.email,
      bulk.telefono,
      bulk.direccion,
      bulk.localidad,
      bulk.provincia,
      bulk.codigoPostal,
      "",
      property.id,
      "email",
    ].join(";"),
  ].join("\n");
  db.close();
  return { owner, property, persona, bulk, csv, providers };
}

function assertNoInvitationSecrets(payload) {
  const raw = JSON.stringify(payload);
  expect(raw, "la respuesta no debe contener un token de 64 hex").not.toMatch(/\b[a-f0-9]{64}\b/);
  expect(raw.toLowerCase()).not.toContain('"token"');
  expect(raw.toLowerCase()).not.toContain('"tokenhash"');
  expect(raw.toLowerCase()).not.toContain('"password"');
  expect(raw.toLowerCase()).not.toContain('"passwordhash"');
  expect(raw.toLowerCase()).not.toContain('"enlace"');
}

async function expectNoVisibleSecrets(scope) {
  const text = await scope.innerText();
  expect(text).not.toMatch(/\b[a-f0-9]{64}\b/);
  expect(text).not.toContain("activar=");
  // El texto visible no alcanza: un enlace o un value oculto también expondría
  // el token al usuario.
  const html = await scope.evaluate((element) => element.outerHTML);
  expect(html).not.toMatch(/\b[a-f0-9]{64}\b/);
  expect(html).not.toContain("activar=");
  expect(await scope.locator('input[type="password"]').count()).toBe(0);
}

async function fillIfEmpty(dialog, field, value) {
  const input = dialog.locator(`[name="${field}"]`);
  if (!(await input.inputValue()).trim()) await input.fill(value);
}

test("administración: invita fichas existentes, crea fichas e importa CSV sin exponer secretos", async ({
  page,
}) => {
  // Tres recorridos completos (ficha existente, alta y CSV) no entran en el
  // presupuesto por defecto de 60 s en una máquina cargada.
  test.setTimeout(90_000);
  const fixture = adminFixture();
  page.on("dialog", (dialog) => dialog.accept());
  const signin = await page.request.post("/api/auth/signin", {
    data: { usuario: "super_admin", password: "super_admin" },
  });
  expect(signin.status()).toBe(200);
  // El canal se guarda por la API para que la contraseña quede cifrada con la
  // clave del servidor; escribirla en claro en la base haría fallar el descifrado.
  const savedProviders = await page.request.put("/api/communications/providers", {
    data: fixture.providers,
  });
  expect(savedProviders.status(), await savedProviders.text()).toBe(200);
  await page.goto("/#administracion");
  await expect(page.locator("#administracion")).toBeVisible();
  const privacy = page.locator("#privacy-notice-dialog");
  await privacy.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  if (await privacy.isVisible()) await privacy.getByRole("button", { name: "Entendido" }).click();
  await page.locator('[data-users-tab="invitaciones"]').click();
  await expect(page.locator('[data-users-pane="invitaciones"]')).toBeVisible();

  // 1) Invitación sobre una ficha existente, sin crear otra ficha.
  await page.locator("#new-invitation").click();
  const dialog = page.locator("#invitation-dialog");
  await expect(dialog).toBeVisible();
  // Los selects simples se convierten en combos con buscador y el original
  // queda oculto; se fija el valor real y se dispara su evento change.
  await dialog.locator('[name="modo"]').selectOption("existente", { force: true });
  await expect(dialog.locator("#invitation-existing-fields")).toBeVisible();
  const ownerSelect = dialog.locator('[name="ownerId"]');
  await expect(ownerSelect.locator(`option[value="${fixture.owner.id}"]`)).toHaveCount(1);
  await ownerSelect.selectOption(fixture.owner.id, { force: true });
  await expect(dialog.locator('[name="perfil"]')).toHaveValue("propietario");
  await expect(dialog.locator('[name="documento"]')).not.toHaveValue("");
  for (const [field, value] of [
    ["email", fixture.owner.email],
    ["telefono", fixture.owner.phone],
    ["direccion", fixture.owner.address],
    ["localidad", fixture.owner.city],
    ["provincia", fixture.owner.province],
    ["codigoPostal", fixture.owner.postalCode],
  ])
    await fillIfEmpty(dialog, field, value);
  await dialog.locator('[name="canalEmail"]').check();
  const existingResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/invitations" &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Crear y enviar invitación" }).click();
  const existing = await existingResponse;
  const existingBody = await existing.json();
  expect(existing.status(), JSON.stringify(existingBody)).toBe(201);
  assertNoInvitationSecrets(existingBody);
  await expect(dialog.locator("#invitation-result")).toBeVisible();
  await expect(dialog.locator("#invitation-result-text")).toContainText("Invitación para");
  await expectNoVisibleSecrets(dialog);
  await dialog.locator("#cancel-invitation-dialog").click();

  // 2) Alta creando la ficha y la cuenta desde el mismo diálogo.
  await page.locator("#new-invitation").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[name="modo"]')).toHaveValue("crear");
  await dialog.locator('[name="propertyIds"]').selectOption(fixture.property.id);
  for (const [field, value] of [
    ["nombre", fixture.persona.nombre],
    ["apellido", fixture.persona.apellido],
    ["documento", fixture.persona.documento],
    ["email", fixture.persona.email],
    ["telefono", fixture.persona.telefono],
    ["direccion", fixture.persona.direccion],
    ["localidad", fixture.persona.localidad],
    ["provincia", fixture.persona.provincia],
    ["codigoPostal", fixture.persona.codigoPostal],
  ])
    await dialog.locator(`[name="${field}"]`).fill(value);
  await dialog.locator('[name="canalEmail"]').check();
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/invitations" &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Crear y enviar invitación" }).click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  assertNoInvitationSecrets(await created.json());
  await expect(dialog.locator("#invitation-result")).toBeVisible();
  await expectNoVisibleSecrets(dialog);
  await dialog.locator("#cancel-invitation-dialog").click();

  // 3) Importación CSV: primero la vista previa, después la confirmación.
  await page.locator("#import-invitations").click();
  const importDialog = page.locator("#invitation-import-dialog");
  await expect(importDialog).toBeVisible();
  await importDialog.locator("#invitation-import-file").setInputFiles({
    name: "invitaciones.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(fixture.csv, "utf8"),
  });
  const previewResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/invitations/bulk/preview" &&
      response.request().method() === "POST",
  );
  await importDialog.locator("#preview-invitation-import").click();
  const preview = await previewResponse;
  expect(preview.status()).toBe(200);
  assertNoInvitationSecrets(await preview.json());
  await expect(importDialog.locator("#invitation-import-preview")).toBeVisible();
  await expect(importDialog.locator("#invitation-import-summary-text")).toContainText("1 fichas");
  await expect(importDialog.locator("#invitation-import-preview")).toContainText(
    fixture.bulk.email,
  );
  await expectNoVisibleSecrets(importDialog);

  const commitResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/invitations/bulk/commit" &&
      response.request().method() === "POST",
  );
  await importDialog.locator("#confirm-invitation-import").click();
  const commit = await commitResponse;
  expect(commit.status()).toBe(200);
  assertNoInvitationSecrets(await commit.json());
  await expect(importDialog.locator("#invitation-import-result")).toBeVisible();
  await expect(importDialog.locator("#invitation-import-result-text")).toContainText(
    "1 invitaciones creadas",
  );
  await expect(importDialog.locator("#invitation-import-report")).toBeVisible();
  await expectNoVisibleSecrets(importDialog);
  await expectNoVisibleSecrets(page.locator("#administracion"));
  await expect(page.locator("#invitations-table")).toContainText(fixture.bulk.email);
  expect(await page.locator("body").innerText()).not.toMatch(/\b[a-f0-9]{64}\b/);

  await importDialog.locator("#cancel-invitation-import").click();

  // La invitación se puede editar para cambiar los canales de envío.
  await page
    .getByRole("button", { name: /Editar el envío/ })
    .first()
    .click();
  const channelsDialog = page.locator("#invitation-channels-dialog");
  await expect(channelsDialog).toBeVisible();
  await expect(channelsDialog.locator('[name="canalEmail"]')).toBeChecked();
  await expectNoVisibleSecrets(channelsDialog);
  await channelsDialog.locator("#cancel-invitation-channels").click();
});
