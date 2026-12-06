import { expect } from "@playwright/test";

export async function signIn(page, username = "super_admin") {
  await page.goto("/");
  const form = page.locator("#login-signin-form");
  await form.locator('[name="usuario"]').fill(username);
  await form.locator('[name="password"]').fill(username);
  const response = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/auth/signin" && res.request().method() === "POST",
  );
  await form.getByRole("button", { name: "Iniciar sesión" }).click();
  const signedIn = await response;
  expect(signedIn.status()).toBe(200);
  expect(await signedIn.json()).toMatchObject({ usuario: username });
  await expect(page.locator("#login-screen")).toBeHidden();
  await expect(page.locator("#home")).toBeVisible();
  const status = await page.request.get("/api/privacy/status");
  expect(status.ok()).toBe(true);
  if ((await status.json()).pending) {
    const notice = page.locator("#privacy-notice-dialog");
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click();
    await expect(notice).toBeHidden();
  }
}

export async function navigate(page, section) {
  if (await page.locator("#mobile-nav-trigger").isVisible()) {
    await page.locator("#mobile-nav-trigger").click();
    await page.locator(`#mobile-nav-${section}`).click();
  } else {
    await page.locator(`#nav-${section}`).click();
  }
  await expect(page.locator(`#${section}`)).toBeVisible();
  await expect(page.locator("main section.content:visible")).toHaveCount(1);
}
