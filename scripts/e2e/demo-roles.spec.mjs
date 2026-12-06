import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

for (const [username, profile] of [
  ["urusp1", "sin perfil"],
  ["urucp1", "propietario"],
  ["uruci1", "inquilino"],
  ["urucpci1", "propietario e inquilino"],
]) {
  test(`cuenta demo ${username}: ${profile}`, async ({ page }) => {
    await signIn(page, username);
    const bootstrap = await page.request.get("/api/bootstrap");
    expect(bootstrap.status()).toBe(200);
    const { currentUser, owners, tenants, properties, communities } = await bootstrap.json();
    expect(currentUser).toMatchObject({ usuario: username, rol: "user" });
    expect(owners.some(({ userId }) => userId === currentUser.id)).toBe(
      profile.includes("propietario"),
    );
    expect(tenants.some(({ userId }) => userId === currentUser.id)).toBe(
      profile.includes("inquilino"),
    );
    expect((await page.request.get("/api/fees/communities/com-demo-3")).status()).toBe(403);
    expect(communities.some(({ id }) => id === "com-demo-3")).toBe(false);
    expect(properties.some(({ communityId }) => communityId === "com-demo-3")).toBe(false);
    await expect(page.locator("#nav-administracion")).toBeHidden();

    if (!profile.includes("propietario")) {
      expect((await page.request.get("/api/fees/mine")).status()).toBe(403);
      await expect(page.locator("#nav-cuotas")).toBeHidden();
      await page.goto("/cuotas");
      await expect(page.getByRole("heading", { name: `Hola, ${username}` })).toBeVisible();
      await expect(page.locator("#cuotas")).toBeHidden();
      return;
    }

    await expect(page.locator("#nav-cuotas")).toHaveText("Mis cuotas");
    const receiptsResponse = page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/fees/mine",
    );
    await navigate(page, "cuotas");
    await expect(page.getByRole("heading", { name: "Mis cuotas" })).toBeVisible();
    const response = await receiptsResponse;
    expect(response.status()).toBe(200);
    const { receipts, canManage } = await response.json();
    expect(canManage).toBe(false);
    const ownProperties = new Set(properties.map(({ id }) => id));
    expect(receipts.every(({ propertyId }) => ownProperties.has(propertyId))).toBe(true);
    if (username === "urucp1") {
      expect(receipts).toHaveLength(4);
      expect(receipts.map(({ propertyId }) => propertyId)).toEqual(Array(4).fill("prop-seed-1"));
    }
  });
}
