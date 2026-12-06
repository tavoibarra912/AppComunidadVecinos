import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

test("smoke: sesión real, cada sección visible y editor de comunidad", async ({ page }) => {
  const problems = [];
  let signedIn = false;
  const expectedGuestStatus = (url, status) =>
    !signedIn && status === 401 && new URL(url, "http://127.0.0.1").pathname === "/api/auth/me";
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("requestfailed", (request) =>
    problems.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`),
  );
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.status() >= 400 && !expectedGuestStatus(url.href, response.status())) {
      problems.push(`${response.status()} ${url.pathname}`);
    }
    if (url.pathname === "/api/auth/signin" && response.ok()) signedIn = true;
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.text().includes("401") && expectedGuestStatus(message.location().url, 401)) return;
    problems.push(`consola: ${message.text()}`);
  });

  await signIn(page);
  expect(signedIn).toBe(true);
  await expect(page.locator("main section.content:visible")).toHaveCount(1);
  for (const section of [
    "comunidades",
    "propietarios",
    "inmuebles",
    "inquilinos",
    "administracion",
    "comunicacion",
    "cuotas",
    "informes",
    "home",
  ]) {
    await navigate(page, section);
  }
  await navigate(page, "comunidades");
  await page.getByRole("button", { name: "Nueva comunidad" }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva comunidad" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  expect(problems).toEqual([]);
});
