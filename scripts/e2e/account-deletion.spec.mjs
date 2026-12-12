import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

test("baja de cuenta: el titular la solicita y la aprobación revoca su sesión", async ({
  baseURL,
  browser,
  page: admin,
}) => {
  test.setTimeout(120_000);
  const username = `BajaQA-${randomUUID().slice(0, 12)}`;
  const reason = "Solicitud de baja E2E";
  await signIn(admin);
  const created = await admin.request.post("/api/admin/users", {
    data: {
      nombre: "Titular QA",
      apellido: "Baja",
      usuario: username,
      email: `${username}@example.test`,
      password: username,
      rol: "user",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id } = await created.json();

  const residentContext = await browser.newContext({ baseURL });
  try {
    const resident = await residentContext.newPage();
    await signIn(resident, username);
    await resident.getByRole("button", { name: "Abrir menú de usuario" }).click();
    await resident.getByRole("menuitem", { name: "Mi perfil" }).click();
    await resident.getByRole("button", { name: "Solicitar baja de mi cuenta" }).click();
    const request = resident.getByRole("dialog", { name: "Solicitar baja de mi cuenta" });
    await request.getByLabel("Motivo (opcional)").fill(reason);
    await request.getByLabel("Contraseña actual").fill(username);
    const [submitted] = await Promise.all([
      resident.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/auth/deletion-request" &&
          response.request().method() === "POST",
      ),
      request.getByRole("button", { name: "Enviar solicitud de baja" }).click(),
    ]);
    expect(submitted.status(), await submitted.text()).toBe(201);
    const { request: deletion } = await submitted.json();
    await expect(request).toBeHidden();
    expect((await resident.request.get("/api/auth/me")).status()).toBe(200);

    await navigate(admin, "administracion");
    const item = admin.locator("#deletion-requests-list li").filter({ hasText: username });
    await expect(item).toContainText(reason);
    await item.getByRole("button", { name: "Eliminar cuenta" }).click();
    const approval = admin.locator("#deletion-approve-dialog");
    await expect(approval).toBeVisible();
    const [approved] = await Promise.all([
      admin.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/admin/users/deletion-requests/${deletion.id}/approve` &&
          response.request().method() === "POST",
      ),
      approval.locator("#deletion-approve-submit").click(),
    ]);
    expect(approved.status(), await approved.text()).toBe(200);
    await expect(item).toHaveCount(0);
    const users = await admin.request.get("/api/admin/users");
    expect(users.status()).toBe(200);
    expect((await users.json()).some((user) => user.id === id)).toBe(false);
    expect((await resident.request.get("/api/auth/me")).status()).toBe(401);
    await resident.reload();
    await expect(resident.locator("#login-signin-form")).toBeVisible();
  } finally {
    await residentContext.close();
  }
});
