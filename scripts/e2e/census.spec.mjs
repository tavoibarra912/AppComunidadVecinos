import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

function dni() {
  const number = randomInt(10_000_000, 100_000_000);
  return `${number}${"TRWAGMYFPDXBNJZSQVHLCKE"[number % 23]}`;
}

async function select(scope, selector, value) {
  const field = scope.locator(selector);
  await expect(field.locator(`option[value="${value}"]`)).toHaveCount(1, { timeout: 15_000 });
  if (await field.isVisible()) {
    await field.selectOption(value);
  } else {
    const combo = field.locator("..");
    await combo.getByRole("combobox").click();
    await combo.locator(`[role="option"][data-value="${value}"]`).click();
  }
}

async function save(page, form, method, path, status) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === method && new URL(response.url()).pathname === path,
    ),
    form.locator('button[type="submit"].btn-save').click(),
  ]);
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

test("censo: alta y edición de comunidad, propietario, inmueble e inquilino con vínculos persistentes", async ({
  page,
}) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(25_000);
  await signIn(page);
  const notice = page.getByRole("dialog", { name: "Aviso de privacidad" });
  await page.addLocatorHandler(notice, () =>
    notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
  );
  const suffix = randomUUID().slice(0, 8);
  const name = `Comunidad Censo ${suffix}`;
  const field = (form, key) => form.locator(`[name="${key}"]`);
  const pane = (form, entity, key) => form.locator(`[data-${entity}-tab="${key}"]`).click();
  const contact = async (form, kind) => {
    await field(form, "phone").fill("600123456");
    await field(form, "email").fill(`${kind}-${suffix}@example.test`);
  };
  const address = async (form) => {
    await field(form, "address").fill("Calle de Pruebas 1");
    const postal = field(form, "postalCode").locator("..");
    await postal.getByRole("combobox").fill("28001");
    await postal.locator('[role="option"][data-value="28001"]').click();
  };

  await navigate(page, "comunidades");
  await page.getByRole("button", { name: "Nueva comunidad", exact: true }).click();
  const communityForm = page.locator("#community-form");
  await field(communityForm, "name").fill(name);
  await field(communityForm, "nif").fill(dni());
  await pane(communityForm, "community", "contact");
  await contact(communityForm, "comunidad");
  await address(communityForm);
  const community = await save(page, communityForm, "POST", "/api/communities", 201);

  await navigate(page, "propietarios");
  await page.getByRole("button", { name: "Nuevo propietario", exact: true }).click();
  const ownerForm = page.locator("#owner-form");
  await field(ownerForm, "name").fill("Titular Censo");
  await field(ownerForm, "surname").fill(suffix);
  await field(ownerForm, "dni").fill(dni());
  await pane(ownerForm, "owner", "community");
  await select(ownerForm, 'select[name="communityId"]', community.id);
  await pane(ownerForm, "owner", "contact");
  await contact(ownerForm, "propietario");
  await address(ownerForm);
  const owner = await save(page, ownerForm, "POST", "/api/owners", 201);

  await navigate(page, "inmuebles");
  await page.getByRole("button", { name: "Nuevo inmueble", exact: true }).click();
  const propertyForm = page.locator("#property-form");
  await field(propertyForm, "plot").fill(`Vivienda Censo ${suffix}`);
  await select(propertyForm, 'select[name="communityId"]', community.id);
  await select(propertyForm, 'select[name="propertyType"]', "vivienda");
  await pane(propertyForm, "property", "details");
  await address(propertyForm);
  await pane(propertyForm, "property", "finance");
  await field(propertyForm, "participationCoef").fill("100");
  await pane(propertyForm, "property", "owners");
  await propertyForm.getByRole("button", { name: "Asociar propietario existente" }).click();
  await select(propertyForm, "#property-owner-link-select", owner.id);
  await propertyForm.getByRole("button", { name: "Asociar propietario", exact: true }).click();
  const property = await save(page, propertyForm, "POST", "/api/properties", 201);
  expect(property.ownerIds).toEqual([owner.id]);

  await navigate(page, "inquilinos");
  await page.getByRole("button", { name: "Nuevo inquilino", exact: true }).click();
  const tenantForm = page.locator("#tenant-form");
  await field(tenantForm, "name").fill("Residente Censo");
  await field(tenantForm, "surname").fill(suffix);
  await field(tenantForm, "documentId").fill(dni());
  await pane(tenantForm, "tenant", "contact");
  await contact(tenantForm, "inquilino");
  await pane(tenantForm, "tenant", "contract");
  await field(tenantForm, "contractStart").fill("2025-01-01");
  await field(tenantForm, "contractEnd").fill("2035-01-01");
  await pane(tenantForm, "tenant", "property");
  await tenantForm.getByRole("button", { name: "Asociar inmueble existente" }).click();
  await select(tenantForm, "#tenant-property-link-select", property.id);
  await tenantForm.getByRole("button", { name: "Asociar inmueble", exact: true }).click();
  const tenant = await save(page, tenantForm, "POST", "/api/tenants", 201);
  expect(tenant).toMatchObject({ propertyId: property.id, ownerId: owner.id });

  const updatedName = `${name} Revisada`;
  const updatedPlot = `${property.plot} Revisada`;
  await page
    .getByRole("button", { name: `Editar inquilino Residente Censo ${suffix}`, exact: true })
    .click();
  await pane(tenantForm, "tenant", "contract");
  await field(tenantForm, "contractEnd").fill("2035-02-01");
  await save(page, tenantForm, "PUT", `/api/tenants/${tenant.id}`, 200);

  await navigate(page, "inmuebles");
  await page.locator("#search-properties").fill(property.plot);
  await page.getByRole("button", { name: `Editar ${property.plot}`, exact: true }).click();
  await field(propertyForm, "plot").fill(updatedPlot);
  await save(page, propertyForm, "PUT", `/api/properties/${property.id}`, 200);

  await page.goto("/propietarios");
  await page.locator("#search-owners").fill(suffix);
  await page.getByRole("button", { name: `Editar Titular Censo ${suffix}`, exact: true }).click();
  await pane(ownerForm, "owner", "contact");
  await field(ownerForm, "phone").fill("600123457");
  await save(page, ownerForm, "PUT", `/api/owners/${owner.id}`, 200);

  await page.goto("/comunidades");
  await page.locator("#comunidades #search").fill(name);
  await page.getByRole("button", { name: `Editar ${name}`, exact: true }).click();
  await field(communityForm, "name").fill(updatedName);
  await save(page, communityForm, "PUT", `/api/communities/${community.id}`, 200);

  await page.goto("/inquilinos");
  const row = page.getByRole("row").filter({ hasText: `Residente Censo ${suffix}` });
  await expect(row).toBeVisible();
  const bootstrap = await page.request.get("/api/bootstrap");
  expect(bootstrap.status()).toBe(200);
  const state = await bootstrap.json();
  expect(state.communities).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: community.id, name: updatedName })]),
  );
  expect(state.owners).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: owner.id,
        communityId: community.id,
        phone: "600123457",
        propertyIds: [property.id],
      }),
    ]),
  );
  expect(state.properties).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: property.id,
        plot: updatedPlot,
        ownerIds: [owner.id],
        tenantIds: [tenant.id],
      }),
    ]),
  );
  expect(state.tenants).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: tenant.id,
        propertyId: property.id,
        ownerId: owner.id,
        contractEnd: "2035-02-01",
      }),
    ]),
  );
});
