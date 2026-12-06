import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

test("ayuda: consulta en móvil, enlace directo y vuelta al listado", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/ayuda?articulo=no-existe");
  await expect(page.locator("#login-signin-form")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Centro de ayuda", exact: true })).toBeHidden();

  await signIn(page, "uruci1");
  const [response] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === "/api/help"),
    navigate(page, "ayuda"),
  ]);
  expect(response.status()).toBe(200);
  const { articles } = await response.json();
  expect(articles.length).toBeGreaterThan(0);
  const { id, title } = articles[0];
  const section = page.locator("#ayuda");
  await section.getByRole("link", { name: title, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/ayuda\\?articulo=${id}$`));
  await expect(section.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.reload();
  await expect(section.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.goBack();
  await expect(section.getByRole("link", { name: title, exact: true })).toBeVisible();
  await page.goto("/ayuda?articulo=no-existe");
  await expect(
    section.getByText("Este artículo no está disponible.", { exact: true }),
  ).toBeVisible();
});

test("ayuda: filtro efectivo, sin resultados y reintento tras un error", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "urucp1");
  await page.route(/\/api\/help\?/, (route) =>
    route.fulfill({ status: 503, json: { error: "Fallo simulado" } }),
  );
  await navigate(page, "ayuda");
  const section = page.locator("#ayuda");
  await expect(section.getByRole("alert")).toContainText("No se han podido cargar los artículos");
  await expect(section.getByText(/artículos encontrados/)).toHaveCount(0);
  await page.unroute(/\/api\/help\?/);
  await section.getByRole("button", { name: "Reintentar" }).click();
  await section.getByLabel("Categoría").selectOption("propietarios");
  await expect(section.getByRole("status")).toHaveText(/artículos encontrados/);
  await expect(
    section.getByRole("link", {
      name: "Consultar mis cuotas y descargar un extracto",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    section.getByRole("link", { name: "Reportar un error de la aplicación", exact: true }),
  ).toHaveCount(0);
  await section.getByRole("searchbox", { name: "Buscar artículos" }).fill("sin coincidencias qa");
  await section.getByRole("button", { name: "Buscar", exact: true }).click();
  await expect(section.getByRole("status")).toHaveText(
    "No se han encontrado artículos con estos filtros.",
  );
  await section.getByRole("link", { name: "Quitar los filtros", exact: true }).click();
  await expect(
    section.getByRole("link", {
      name: "Consultar mis cuotas y descargar un extracto",
      exact: true,
    }),
  ).toBeVisible();
});
