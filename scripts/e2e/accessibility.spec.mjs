import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

async function checkContrast(page, selector) {
  const result = await new AxeBuilder({ page })
    .include(selector)
    .withRules(["color-contrast"])
    .analyze();
  const violations = result.violations.flatMap((rule) =>
    rule.nodes.map(({ target, failureSummary }) => `${target.join(" ")}: ${failureSummary}`),
  );
  expect(violations, `Contraste en ${selector}`).toEqual([]);
}

for (const viewport of [
  { width: 360, height: 800, label: "360 px" },
  { width: 768, height: 900, label: "768 px" },
  { width: 1280, height: 900, label: "1280 px" },
  { width: 1440, height: 900, label: "1440 px" },
  // El zoom de página al 200 % reduce a la mitad el ancho y la altura CSS.
  // Este caso comprueba ese reflow sin depender de un atajo del navegador.
  { width: 720, height: 450, label: "reflow equivalente a 1440 px con zoom al 200 %" },
]) {
  test(`accesibilidad: tabla y diálogo a ${viewport.label}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await signIn(page);
    await navigate(page, "comunidades");

    const section = page.locator("#comunidades");
    const tableWrap = section.locator(".table-wrap");
    const table = tableWrap.getByRole("table");
    await expect(table).toBeVisible();
    const pageLayout = await page.evaluate(() => {
      const { clientWidth, scrollWidth } = document.documentElement;
      const overflow = [];
      if (scrollWidth > clientWidth) {
        for (const element of document.body.querySelectorAll("*")) {
          const { right, width } = element.getBoundingClientRect();
          if (!width || right <= clientWidth) continue;
          let parent = element.parentElement;
          while (parent && getComputedStyle(parent).overflowX === "visible")
            parent = parent.parentElement;
          if (parent && parent !== document.body && parent !== document.documentElement) continue;
          const label = element.id
            ? `#${element.id}`
            : [...element.classList].slice(0, 2).join(".");
          overflow.push(`${element.localName}:${label} ${Math.ceil(right)}px`);
          if (overflow.length === 8) break;
        }
      }
      return { clientWidth, scrollWidth, overflow };
    });
    expect(
      pageLayout.scrollWidth,
      `Desbordamiento: ${pageLayout.overflow.join(", ")}`,
    ).toBeLessThanOrEqual(pageLayout.clientWidth);
    await expect(page.getByRole("button", { name: "Abrir menú de usuario" })).toBeInViewport({
      ratio: 1,
    });
    const tableLayout = await tableWrap.evaluate((el) => ({
      width: el.clientWidth,
      contentWidth: el.scrollWidth,
      right: el.getBoundingClientRect().right,
      overflow: getComputedStyle(el).overflowX,
    }));
    expect(tableLayout.right).toBeLessThanOrEqual(pageLayout.clientWidth);
    if (tableLayout.contentWidth > tableLayout.width) {
      expect(["auto", "scroll"]).toContain(tableLayout.overflow);
      expect(
        await tableWrap.evaluate((el) => {
          el.scrollLeft = el.scrollWidth;
          const reachedEnd = el.scrollLeft > 0;
          el.scrollLeft = 0;
          return reachedEnd;
        }),
      ).toBe(true);
    }

    const columns = section.getByRole("button", { name: "Columnas" });
    await columns.focus();
    await columns.press("Enter");
    await expect(columns).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(columns).toBeFocused();
    await expect(columns).toHaveAttribute("aria-expanded", "false");
    if (viewport.width <= 620) {
      const sort = section.getByRole("combobox", { name: "Ordenar por" });
      await sort.focus();
      await sort.press("End");
      await sort.press("Home");
      await sort.press("ArrowDown");
      await expect(sort).toHaveValue(/^asc:/);
      const firstCommunity = await table.locator("tbody tr").first().innerText();
      await sort.press("ArrowDown");
      await expect(sort).toHaveValue(/^desc:/);
      await expect(table.locator("tbody tr").first()).not.toHaveText(firstCommunity);
      await expect(sort).toBeFocused();
    } else {
      const sort = table.locator(".th-sort-btn:visible").first();
      const oldSort = await sort.locator("..").getAttribute("aria-sort");
      await sort.focus();
      await sort.press("Enter");
      await expect(sort).toBeFocused();
      await expect(sort.locator("..")).not.toHaveAttribute("aria-sort", oldSort);
      expect(await sort.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    }
    await checkContrast(page, "#comunidades");

    const open = section.getByRole("button", { name: "Nueva comunidad" });
    await open.focus();
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Nueva comunidad" });
    await expect(dialog).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
    await expect(dialog.getByRole("textbox", { name: /Identificador Comunidad/ })).toBeFocused();
    const first = dialog.getByRole("button", { name: "Cerrar", exact: true });
    const last = dialog.getByRole("button", { name: "Guardar comunidad" });
    const wrapFocus = async (keys) => {
      await page.keyboard.press(keys);
      // Chromium puede pasar por su propia interfaz al llegar al límite. El
      // siguiente Tab debe volver al diálogo y nunca a un control de fondo.
      if (await page.evaluate(() => document.activeElement === document.body))
        await page.keyboard.press(keys);
    };
    await first.focus();
    await wrapFocus("Shift+Tab");
    await expect(last).toBeFocused();
    await wrapFocus("Tab");
    await expect(first).toBeFocused();
    await checkContrast(page, "#community-dialog");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });
}
