import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

const period = "2025-03";
const dueDate = `${period}-05`;
const receiptAmount = 3125;
const otherAmount = 6875;
const paymentAmount = 4000;
const credit = paymentAmount - receiptAmount;

const euros = (cents) =>
  new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cents / 100);

function demoDni() {
  const number = randomInt(10_000_000, 100_000_000);
  return `${number}${"TRWAGMYFPDXBNJZSQVHLCKE"[number % 23]}`;
}

async function assertStatus(response, expected) {
  const actual = response.status();
  expect(
    actual,
    `${response.url()}${actual === expected ? "" : `\n${await response.text()}`}`,
  ).toBe(expected);
  return response;
}

async function json(request, method, path, status, data) {
  const response = await request.fetch(path, { method, data, maxRedirects: 0 });
  return (await assertStatus(response, status)).json();
}

function demoSession(request, usuario) {
  return json(request, "POST", "/api/auth/signin", 200, { usuario, password: usuario });
}

function expectResponse(page, method, path, status) {
  return page
    .waitForResponse(
      (response) =>
        response.request().method() === method && new URL(response.url()).pathname === path,
    )
    .then((response) => assertStatus(response, status));
}

async function downloadFile(page, button, method, path) {
  const [response, download] = await Promise.all([
    expectResponse(page, method, path, 200),
    page.waitForEvent("download"),
    button.click(),
  ]);
  const body = await readFile(await download.path());
  return { response, download, body };
}

async function financialFlow({ baseURL, page, request }) {
  expect(
    baseURL && new URL(baseURL).hostname,
    "Solo contra la instancia SQLite demo local",
  ).toMatch(/^(localhost|127\.0\.0\.1|\[::1\])$/);

  const staff = page.request;
  const suffix = randomUUID();
  const community = { id: `e2e-fin-com-${suffix}`, name: `Comunidad financiera ${suffix}` };
  const ownerId = `e2e-fin-tit-${suffix}`;
  const primary = { id: `e2e-fin-a-${suffix}`, plot: `Vivienda Alfa ${suffix}` };
  const secondary = { id: `e2e-fin-b-${suffix}`, plot: `Vivienda Beta ${suffix}` };
  const feePath = `/api/fees/communities/${community.id}`;
  const address = { address: "Calle de Pruebas 1", city: "Madrid" };
  const reference = `Transferencia E2E ${suffix}`;
  const reason = "Devolución bancaria de prueba";
  const fees = () => json(staff, "GET", feePath, 200);
  const receipt = (id) => json(staff, "GET", `/api/fees/receipts/${id}`, 200);

  await test.step("Preparar comunidad, titular, inmuebles y acuerdo independientes", async () => {
    const admin = await demoSession(staff, "ca1");
    await demoSession(request, "super_admin");

    await json(request, "POST", "/api/communities", 201, {
      ...community,
      ...address,
      nif: demoDni(),
      currency: "EUR",
      adminUserId: admin.id,
      legalConfig: { regimen: "lph" },
    });
    await json(request, "POST", "/api/owners", 201, {
      ...address,
      id: ownerId,
      name: "Titular",
      surname: "Financiero E2E",
      dni: demoDni(),
      email: `financiero-${suffix}@example.test`,
      phone: "600000001",
    });
    for (const [property, coefficient] of [
      [primary, "31.25"],
      [secondary, "68.75"],
    ]) {
      await json(request, "POST", "/api/properties", 201, {
        ...address,
        ...property,
        communityId: community.id,
        propertyType: "Vivienda",
        participationCoef: coefficient,
        ownerIds: [ownerId],
        ownerPercentages: { [ownerId]: 100 },
      });
    }

    await json(staff, "POST", `${feePath}/plans`, 201, {
      annualAmount: "1200",
      months: 1,
      effectiveFrom: `${period}-01`,
      dueDay: 5,
      mode: "coefficient",
      agreement: "Acuerdo mensual de prueba",
      reminders: { internal: false, email: false },
    });

    // El aviso pertenece a la cuenta demo; cerrarlo no cambia su aceptación.
    const notice = page.getByRole("dialog", { name: "Aviso de privacidad" });
    await page.addLocatorHandler(notice, () =>
      notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
    );
    await page.goto(`/cuotas?${new URLSearchParams({ comunidad: community.id })}`);
  });

  const panel = page.getByRole("region", { name: "Cuotas de comunidad" });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const row = (property) => panel.getByRole("row").filter({ hasText: property.plot });

  const receiptId =
    await test.step("Previsualizar y emitir dos recibos sin duplicar el período", async () => {
      await panel.getByRole("button", { name: /Emitir recibos/ }).click();
      const emission = dialog("Emitir cuotas de la comunidad");
      await emission.getByLabel("Mes de inicio del periodo").fill(period);
      const [previewResponse] = await Promise.all([
        expectResponse(page, "POST", `${feePath}/preview`, 200),
        emission.getByRole("button", { name: "Calcular vista previa" }).click(),
      ]);
      const preview = await previewResponse.json();
      expect(preview).toMatchObject({ period, dueDate, total: receiptAmount + otherAmount });
      expect(preview.rows).toHaveLength(2);
      expect(preview.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ propertyId: primary.id, amount: receiptAmount }),
          expect.objectContaining({ propertyId: secondary.id, amount: otherAmount }),
        ]),
      );
      await expect(emission.getByRole("heading", { name: /Vista previa/ })).toContainText(
        euros(receiptAmount + otherAmount),
      );
      for (const [property, amount] of [
        [primary, receiptAmount],
        [secondary, otherAmount],
      ]) {
        await expect(emission.getByRole("row").filter({ hasText: property.plot })).toContainText(
          euros(amount),
        );
      }
      expect((await fees()).receipts).toHaveLength(0);

      const [issueResponse] = await Promise.all([
        expectResponse(page, "POST", `${feePath}/issue`, 201),
        emission.getByRole("button", { name: "Confirmar emisión de estos recibos" }).click(),
      ]);
      const issued = await issueResponse.json();
      expect(issued.total).toBe(receiptAmount + otherAmount);
      expect(issued.ids).toHaveLength(2);
      await json(staff, "POST", `${feePath}/issue`, 409, { period, token: preview.token });
      const data = await fees();
      expect(data.receipts.map(({ id }) => id).sort()).toEqual([...issued.ids].sort());
      expect(data.totals).toEqual({ issued: 10000, paid: 0, pending: 10000, credit: 0 });
      await expect(row(primary)).toBeVisible();
      await expect(row(secondary)).toBeVisible();
      return data.receipts.find(({ propertyId }) => propertyId === primary.id).id;
    });

  const paymentId =
    await test.step("Cobrar un solo recibo y conservar el sobrante como crédito", async () => {
      await row(primary).getByRole("button", { name: "Ver recibo" }).click();
      const detail = dialog("Recibo de cuota ordinaria");
      await detail.getByRole("button", { name: "Registrar cobro de este recibo" }).click();
      const payment = dialog("Registrar cobro o anticipo");
      await expect(payment.getByRole("checkbox", { name: new RegExp(primary.plot) })).toBeChecked();
      await expect(
        payment.getByRole("checkbox", { name: new RegExp(secondary.plot) }),
      ).not.toBeChecked();
      await payment.getByLabel(/Importe recibido/).fill("40,00");
      await payment.getByLabel("Referencia bancaria (opcional)").fill(reference);
      await expect(payment.locator(".fee-payment-summary")).toHaveText(
        `Aplicado a recibos${euros(receiptAmount)}Saldo a favor${euros(credit)}`,
      );

      const [response] = await Promise.all([
        expectResponse(page, "POST", `${feePath}/payments`, 201),
        payment.getByRole("button", { name: "Guardar cobro" }).click(),
      ]);
      const saved = await response.json();
      expect(saved).toMatchObject({
        ownerId,
        reference,
        amount: paymentAmount,
        credit,
        allocations: [{ receiptId, amount: receiptAmount }],
      });
      expect(await receipt(receiptId)).toMatchObject({
        amount: receiptAmount,
        paid: receiptAmount,
        outstanding: 0,
        status: "paid",
      });
      const data = await fees();
      expect(data.totals).toEqual({
        issued: 10000,
        paid: receiptAmount,
        pending: otherAmount,
        credit,
      });
      expect(data.receipts.find(({ propertyId }) => propertyId === secondary.id)).toMatchObject({
        paid: 0,
        outstanding: otherAmount,
      });
      await expect(row(primary).getByText("Pagado", { exact: true })).toBeVisible();
      await expect(panel.getByRole("heading", { name: "Saldos a favor" })).toBeVisible();
      return saved.id;
    });

  await test.step("Devolver el cobro, reabrir el saldo y conservar el historial", async () => {
    const history = panel
      .locator("summary")
      .filter({ hasText: "Historial de cobros y devoluciones" });
    const paymentRow = panel.getByRole("row").filter({ hasText: reference });
    await history.click();
    await paymentRow.getByRole("button", { name: "Revertir / devolver" }).click();
    const reversal = dialog("Revertir cobro");
    const returnPath = `/api/fees/payments/${paymentId}/return`;
    await reversal.getByLabel("Motivo").fill(reason);
    await Promise.all([
      expectResponse(page, "POST", returnPath, 200),
      reversal.getByRole("button", { name: "Confirmar" }).click(),
    ]);
    await json(staff, "POST", returnPath, 409, { reason });
    expect(await receipt(receiptId)).toMatchObject({
      amount: receiptAmount,
      paid: 0,
      outstanding: receiptAmount,
      status: "overdue",
      returned: true,
      payments: [
        {
          id: paymentId,
          amount: receiptAmount,
          reversedAt: expect.any(String),
          reversalReason: reason,
        },
      ],
    });
    const data = await fees();
    expect(data.totals).toEqual({ issued: 10000, paid: 0, pending: 10000, credit: 0 });
    expect(data.payments).toMatchObject([
      { id: paymentId, credit: 0, reversedAt: expect.stringMatching(/\d{4}-\d{2}-\d{2}/) },
    ]);
    await expect(row(primary).getByText("Cobro devuelto", { exact: true })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Saldos a favor" })).toHaveCount(0);
    await history.click(); // La devolución recarga el panel y pliega el historial.
    await expect(paymentRow).toContainText("Devuelto");
    await expect(paymentRow).toContainText(reason);
  });

  await test.step("Descargar el certificado PDF del inmueble con el saldo reabierto", async () => {
    await panel.getByRole("button", { name: "Certificado de deuda", exact: true }).click();
    const certificate = dialog("Certificado de deuda");
    const search = certificate
      .locator(".fee-field")
      .filter({ hasText: "Titular o inmueble" })
      .getByRole("combobox");
    await search.fill(primary.plot);
    await certificate.getByRole("option", { name: primary.plot, exact: true }).click();
    const { response, download, body } = await downloadFile(
      page,
      certificate.getByRole("button", { name: "Descargar PDF" }),
      "GET",
      `${feePath}/debt-certificate`,
    );
    const params = new URL(response.url()).searchParams;
    expect(params.get("propertyId")).toBe(primary.id);
    expect(params.has("ownerId")).toBe(false);
    expect(response.headers()["content-type"]).toMatch(/^application\/pdf\b/);
    expect(download.suggestedFilename()).toBe(`certificado-deuda-inmueble-${primary.id}.pdf`);
    expect(body.equals(await response.body()), "El PDF coincide con la respuesta de la API").toBe(
      true,
    );
    expect(body.subarray(0, 5).toString()).toBe("%PDF-");
    expect(body.subarray(-32).toString()).toMatch(/%%EOF\s*$/);
    await certificate.getByRole("button", { name: "Cerrar", exact: true }).click();
  });

  await test.step("Exportar el recibo filtrado y verificar importes y ámbito del CSV", async () => {
    await panel.getByLabel("Buscar recibos").fill(primary.plot);
    await expect(row(primary)).toBeVisible();
    await expect(row(secondary)).toHaveCount(0);
    const exportMenu = panel.locator('[data-export-table="receipts"]');
    await exportMenu.getByRole("button", { name: "Exportar" }).click();
    const { response, download, body } = await downloadFile(
      page,
      exportMenu.getByRole("menuitem", { name: /Descargar CSV/ }),
      "POST",
      "/api/export/receipts",
    );
    expect(response.request().postDataJSON()).toMatchObject({
      format: "csv",
      itemIds: [receiptId],
      filters: { query: primary.plot },
    });
    expect(response.headers()["content-type"]).toMatch(/^text\/csv\b/);
    expect(download.suggestedFilename()).toMatch(/^receipts_.+\.csv$/);
    const text = body.toString("utf8");
    expect(text.startsWith("\uFEFF"), "El CSV conserva el BOM para Excel").toBe(true);
    // Chromium puede omitir el BOM al leer la respuesta de red como texto.
    const csv = text.slice(1);
    expect(csv).toBe((await response.text()).replace(/^\uFEFF/, ""));
    expect(csv).toContain('"# Registros";"1"');
    expect(csv).not.toContain(secondary.plot);
    const [, result] = csv.split(/\r?\n\r?\n/);
    const [header, record, ...extra] = result.trimEnd().split(/\r?\n/);
    expect(header).toBe(
      '"Comunidad / inmueble";"Concepto";"Vencimiento";"Importe (€)";"Pendiente (€)";"Estado"',
    );
    expect(record.split(";")).toEqual([
      `"${primary.plot} · ${community.name}"`,
      expect.stringContaining(period),
      `"${dueDate}"`,
      '"31.25 €"',
      '"31.25 €"',
      '"Vencido"',
    ]);
    expect(extra).toEqual([]);
  });
}

test("cuotas ordinarias: emisión, cobro con sobrante, devolución, certificado y CSV", async ({
  baseURL,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await financialFlow({ baseURL, page, request });
});

test("cuotas ordinarias: mismo recorrido financiero a 360 px", async ({
  baseURL,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 800 });
  await financialFlow({ baseURL, page, request });
});
