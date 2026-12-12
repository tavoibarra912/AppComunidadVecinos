import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

async function selectValue(control, value) {
  await expect(control.locator(`option[value="${value}"]`)).toHaveCount(1, { timeout: 15_000 });
  if (await control.isVisible()) await control.selectOption(value);
  else {
    const combo = control.locator("..");
    await combo.getByRole("combobox").click();
    await combo.locator(`[role="option"][data-value="${value}"]`).click();
  }
}

async function residentCommunity(page) {
  const response = await page.request.get("/api/bootstrap");
  expect(response.status()).toBe(200);
  const { currentUser, communities } = await response.json();
  expect(communities.length).toBeGreaterThan(0);
  return { community: communities[0], residentId: currentUser.id };
}

test("incidencias: el vecino comunica una avería y confirma su resolución", async ({
  browser,
  baseURL,
  page: staff,
}) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ baseURL });
  try {
    const resident = await context.newPage();
    await signIn(resident, "urucp1");
    await navigate(resident, "incidencias");
    const title = `Luminaria averiada QA ${randomUUID().slice(0, 8)}`;
    const form = resident.locator("#incident-create-form");
    await form.getByLabel("Título").fill(title);
    await form.getByLabel("Descripción").fill("La luminaria del acceso permanece apagada.");
    await form.getByRole("button", { name: "Enviar incidencia" }).click();
    const card = (page) =>
      page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
    await expect(card(resident).locator(".incident-status-badge")).toHaveText("Nueva");

    await signIn(staff);
    await navigate(staff, "incidencias");
    const managed = card(staff);
    for (const [state, label] of [
      ["in_review", "En revisión"],
      ["in_progress", "En curso"],
      ["resolved", "Resuelta"],
    ]) {
      await managed.getByText("Gestionar incidencia", { exact: true }).click();
      await selectValue(managed.locator('select[name="state"]'), state);
      await managed.getByRole("button", { name: "Guardar cambios" }).click();
      await expect(managed.locator(".incident-status-badge")).toHaveText(label);
    }

    for (const page of [resident, staff]) {
      const notice = page.getByRole("dialog", { name: "Aviso de privacidad" });
      await page.addLocatorHandler(notice, () =>
        notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
      );
    }
    await resident.reload();
    await expect(card(resident).locator(".incident-status-badge")).toHaveText("Resuelta");
    await card(resident).getByRole("button", { name: "Cerrar incidencia" }).click();
    await expect(card(resident).locator(".incident-status-badge")).toHaveText("Cerrada");
    await staff.reload();
    await expect(managed.locator(".incident-status-badge")).toHaveText("Cerrada");
  } finally {
    await context.close();
  }
});

test("informes: guarda y descarga un informe personalizado desde el constructor", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await navigate(page, "informes");
  await page.getByRole("button", { name: "Constructor de informes" }).click();
  const dialog = page.getByRole("dialog", { name: "Constructor de informes" });
  await selectValue(dialog.locator('select[aria-label="Fuente de datos"]'), "report_population");
  const name = `Censo QA ${randomUUID().slice(0, 8)}`;
  await dialog.getByRole("textbox", { name: "Nombre del informe" }).fill(name);
  await dialog.getByRole("button", { name: "Previsualizar" }).click();
  await expect(dialog.getByRole("table").getByRole("row").nth(1)).toBeVisible();
  const community = await dialog
    .getByRole("table")
    .getByRole("row")
    .nth(1)
    .getByRole("cell")
    .first()
    .innerText();
  expect(community.trim()).not.toBe("");
  await dialog.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(dialog.getByText("Informe guardado.", { exact: true })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Exportar CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${name}.csv`);
  expect(await readFile(await download.path(), "utf8")).toContain(community);
});

test("documentos: administración sube un estatuto y el propietario puede descargarlo", async ({
  browser,
  baseURL,
  page: staff,
}) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ baseURL });
  try {
    const resident = await context.newPage();
    await signIn(resident, "urucp1");
    const { community } = await residentCommunity(resident);
    await signIn(staff);
    await navigate(staff, "comunidades");
    await navigate(resident, "comunidades");
    await staff.locator("#comunidades #search").fill(community.name);
    const row = (page) =>
      page.locator("#comunidades").getByRole("row").filter({ hasText: community.name });
    await row(staff)
      .getByRole("button", { name: `Editar ${community.name}`, exact: true })
      .click();
    const editor = staff.locator("#community-dialog");
    await editor.locator('[data-community-tab="statutes"]').click();
    await editor.locator('[data-community-statutes-tab="documents"]').click();
    const name = `estatuto-qa-${randomUUID().slice(0, 8)}.pdf`;
    const bytes = Buffer.from("%PDF-1.4\nEstatuto de prueba\n%%EOF");
    const [uploaded] = await Promise.all([
      staff.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/documents" &&
          response.request().method() === "POST",
      ),
      editor.locator("#community-statutes-list .doc-library-upload-input").setInputFiles({
        name,
        mimeType: "application/pdf",
        buffer: bytes,
      }),
    ]);
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const [document] = await uploaded.json();
    const notice = resident.getByRole("dialog", { name: "Aviso de privacidad" });
    await resident.addLocatorHandler(notice, () =>
      notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
    );
    await resident.reload();
    await resident.locator("#comunidades #search").fill(community.name);
    await row(resident)
      .getByRole("button", { name: `Ver ${community.name}`, exact: true })
      .click();
    const readOnly = resident.locator("#community-dialog");
    await readOnly.locator('[data-community-tab="statutes"]').click();
    await readOnly.locator('[data-community-statutes-tab="documents"]').click();
    const library = readOnly.locator("#community-statutes-list");
    await expect(library.getByText(name, { exact: true })).toBeVisible();
    await expect(library.getByRole("button", { name: "Subir archivos" })).toHaveCount(0);
    const downloadPath = `/api/documents/${document.id}/download`;
    const download = await resident.request.get(downloadPath);
    expect(download.status()).toBe(200);
    expect(await download.body()).toEqual(bytes);
  } finally {
    await context.close();
  }
});

test("documentos: el propietario aporta un archivo y administración lo aprueba", async ({
  browser,
  baseURL,
  page: staff,
}) => {
  test.setTimeout(150_000);
  staff.setDefaultTimeout(30_000);
  const context = await browser.newContext({ baseURL });
  try {
    const resident = await context.newPage();
    resident.setDefaultTimeout(30_000);
    await signIn(resident, "urucp1");
    const response = await resident.request.get("/api/bootstrap");
    expect(response.status()).toBe(200);
    const { owners, currentUser } = await response.json();
    const record = owners.find(({ id }) => id === "own-seed-1");
    expect(record).toMatchObject({ userId: currentUser.id });
    const person = `${record.name} ${record.surname}`.trim();
    const title = "identidad-ficticia-qa.pdf";
    await navigate(resident, "propietarios");
    await resident.locator("#search-owners").fill(person);
    await resident.getByRole("button", { name: `Documentación de ${person}`, exact: true }).click();
    const form = resident.locator("#owner-form");
    await form.locator("#input-doc-dni").setInputFiles({
      name: title,
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nIdentidad ficticia de QA\n%%EOF"),
    });
    await expect(form.locator("#card-doc-dni")).toContainText(title);
    await form.locator('[data-owner-tab="general"]').click();
    const surname = form.locator('input[name="surname"]');
    if (!(await surname.inputValue()).trim()) await surname.fill("Prueba documental");
    const [saved] = await Promise.all([
      resident.waitForResponse(
        (response) =>
          /^\/api\/owners\/[^/]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === "PUT",
      ),
      form.getByRole("button", { name: "Guardar propietario" }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(200);
    const persisted = await saved.json();
    expect(owners.find(({ id }) => id === persisted.id)).toMatchObject({ userId: currentUser.id });
    const path = `/api/owners/${persisted.id}`;
    const uploadState = persisted.documents.dni;
    expect(uploadState.fileName).toBe(title);
    expect(uploadState.adminApproval?.status ?? "pending").toBe("pending");

    await signIn(staff);
    await navigate(staff, "propietarios");
    const updatedPerson = `${persisted.name} ${persisted.surname}`.trim();
    await staff.locator("#search-owners").fill(updatedPerson);
    await staff
      .getByRole("button", { name: `Ficha detallada de ${updatedPerson}`, exact: true })
      .click();
    const details = staff.locator("#owner-dialog");
    await details.locator('[data-owner-tab="docs"]').click();
    await details.locator("#card-doc-dni").getByRole("button", { name: "Ver documento" }).click();
    const viewer = staff.locator("#doc-viewer-dialog");
    await expect(viewer).toContainText(title);
    const [approved] = await Promise.all([
      staff.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path && response.request().method() === "PUT",
      ),
      viewer.getByRole("button", { name: "Aprobar este documento" }).click(),
    ]);
    expect(approved.status(), await approved.text()).toBe(200);
    const own = await resident.request.get(path);
    expect(own.status()).toBe(200);
    expect((await own.json()).documents.dni).toMatchObject({
      fileName: title,
      adminApproval: { status: "approved" },
    });
  } finally {
    await context.close();
  }
});

test("comunicaciones: programa un aviso y el propietario lo lee y confirma", async ({
  browser,
  baseURL,
  page: staff,
}) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({ baseURL });
  try {
    const resident = await context.newPage();
    await signIn(resident, "urucp1");
    const { community, residentId } = await residentCommunity(resident);
    await navigate(resident, "comunicacion");
    await signIn(staff);
    await navigate(staff, "comunicacion");
    const title = `Aviso programado QA ${randomUUID().slice(0, 8)}`;
    await staff.getByRole("button", { name: "Nueva publicación", exact: true }).click();
    const form = staff.locator("#comm-editor");
    await selectValue(form.locator('select[name="communityId"]'), community.id);
    await form.getByLabel(/Título/).fill(title);
    await form.getByLabel(/Contenido/).fill("Aviso de prueba para la comunidad.");
    await form.getByLabel("Solicitar confirmación de recepción").check();
    const scheduled = await staff.evaluate(() => {
      const date = new Date(Date.now() + 90_000);
      const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
      return local.toISOString().slice(0, 16);
    });
    await form.getByLabel(/Publicar a partir de/).fill(scheduled);
    for (let step = 0; step < 2; step++) {
      await form.getByRole("button", { name: "Siguiente", exact: true }).click();
    }
    await selectValue(form.locator('select[name="status"]'), "published");
    const [saved] = await Promise.all([
      staff.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/communications/posts" &&
          response.request().method() === "POST",
      ),
      form.getByRole("button", { name: "Guardar publicación" }).click(),
    ]);
    expect(saved.status(), await saved.text()).toBe(201);
    const { id } = await saved.json();
    const path = `/api/communications/posts/${id}`;
    expect((await resident.request.get(path)).status()).toBe(404);
    await expect
      .poll(async () => (await resident.request.get(path)).status(), {
        timeout: 125_000,
        intervals: [1000, 2000, 5000],
      })
      .toBe(200);
    await resident.getByRole("button", { name: "Actualizar comunicaciones", exact: true }).click();
    await resident.getByRole("button", { name: title, exact: true }).click();
    const dialog = resident.getByRole("dialog", { name: title });
    await expect(dialog.getByText("Aviso de prueba para la comunidad.")).toBeVisible();
    await dialog.getByRole("button", { name: "Confirmar recepción" }).click();
    await expect(dialog.getByText(/Confirmaste la recepción el/)).toBeVisible();
    const detail = await staff.request.get(path);
    expect(detail.status()).toBe(200);
    expect((await detail.json()).recipients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: residentId,
          readAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}/),
          receiptAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}/),
        }),
      ]),
    );
  } finally {
    await context.close();
  }
});
