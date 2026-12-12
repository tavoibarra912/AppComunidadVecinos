import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

async function setupExtraCharges(page, request) {
  const suffix = randomUUID();
  const community = { id: `charges-${suffix}`, name: `Repartos QA ${suffix}` };
  const property = { id: `property-${suffix}`, plot: `Vivienda QA ${suffix}` };
  const ownerId = `owner-${suffix}`;
  const address = { address: "Calle de Pruebas 1", city: "Madrid" };
  const ownerAccount = await demoSession(request, "urucp1");
  await demoSession(request, "super_admin");
  await demoSession(page.request, "super_admin");
  await json(request, "POST", "/api/communities", 201, {
    ...community,
    ...address,
    nif: demoDni(),
    currency: "EUR",
    legalConfig: { regimen: "lph" },
  });
  await json(request, "POST", "/api/owners", 201, {
    ...address,
    id: ownerId,
    name: "Titular",
    surname: "Repartos QA",
    dni: demoDni(),
    email: `${ownerId}@example.test`,
    phone: "600000001",
    userId: ownerAccount.id,
  });
  await json(request, "POST", "/api/properties", 201, {
    ...address,
    ...property,
    communityId: community.id,
    propertyType: "Vivienda",
    participationCoef: "100",
    ownerIds: [ownerId],
    ownerPercentages: { [ownerId]: 100 },
  });
  await openFees(page, community.id);
  return { community, property, feePath: `/api/fees/communities/${community.id}` };
}

async function openFees(page, communityId) {
  const notice = page.getByRole("dialog", { name: "Aviso de privacidad" });
  await page.addLocatorHandler(notice, () =>
    notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
  );
  await page.goto(
    communityId ? `/cuotas?${new URLSearchParams({ comunidad: communityId })}` : "/cuotas",
  );
}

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

test("derramas: crea dos plazos, cobra el primero y bloquea la anulación", async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { feePath, property } = await setupExtraCharges(page, request);
  const name = "Reparación de fachada QA";
  await page.getByRole("tab", { name: "Derramas", exact: true }).click();
  await page.getByRole("button", { name: "Nueva derrama", exact: true }).click();
  const form = page.getByRole("form", { name: "Formulario de derrama" });
  await form.getByLabel(/Nombre de la derrama/).fill(name);
  await form.getByLabel(/Acuerdo de Junta que la aprueba/).fill("Acuerdo QA 1");
  await form.getByLabel(/Importe total de la derrama/).fill("200");
  await form.getByRole("tab", { name: "Inmuebles", exact: true }).click();
  await form.getByRole("button", { name: "Agregar todos", exact: true }).click();
  await form.getByRole("tab", { name: "Plazos", exact: true }).click();
  await form.getByRole("button", { name: "Agregar plazo", exact: true }).click();
  const installment = form.locator(".fee-installment-row");
  await installment.nth(0).locator("input[data-money]").fill("80");
  await installment.nth(0).locator('input[type="date"]').fill("2035-01-15");
  await installment.nth(1).locator("input[data-money]").fill("120");
  await installment.nth(1).locator('input[type="date"]').fill("2035-02-15");
  const [created] = await Promise.all([
    expectResponse(page, "POST", `${feePath}/assessments`, 201),
    form.getByRole("button", { name: "Crear derrama", exact: true }).click(),
  ]);
  const { id } = await created.json();
  const path = `/api/fees/assessments/${id}`;
  const dialog = page.getByRole("dialog", { name, exact: true });
  await dialog.getByRole("tab", { name: "Plazos", exact: true }).click();
  await dialog.getByRole("button", { name: "Emitir plazo 1", exact: true }).click();
  await Promise.all([
    expectResponse(page, "POST", `${path}/issue`, 201),
    page.getByRole("button", { name: "Confirmar emisión del plazo", exact: true }).click(),
  ]);
  const issued = await json(page.request, "GET", path, 200);
  expect(issued.receipts).toHaveLength(1);
  const [receipt] = issued.receipts;
  expect(receipt).toMatchObject({ propertyId: property.id, installment: 1, amount: 8000 });

  const ownerContext = await browser.newContext({ baseURL });
  try {
    const owner = await ownerContext.newPage();
    await demoSession(owner.request, "urucp1");
    await openFees(owner);
    await owner.getByRole("tab", { name: "Derramas", exact: true }).click();
    const row = owner.getByRole("row").filter({ hasText: property.plot });
    await expect(row).toContainText(name);
    await expect(row).toContainText(euros(8000));
    await expect(row.getByRole("button", { name: "Registrar Cobro" })).toHaveCount(0);
  } finally {
    await ownerContext.close();
  }

  await dialog.getByRole("tab", { name: "Recibos", exact: true }).click();
  await dialog.getByRole("button", { name: "Ver recibo", exact: true }).click();
  await page.getByRole("button", { name: "Registrar Cobro", exact: true }).click();
  const payment = page.getByRole("dialog", { name: "Registrar cobro o anticipo" });
  await payment.getByLabel(/Importe recibido/).fill("80");
  await Promise.all([
    expectResponse(page, "POST", `${feePath}/payments`, 201),
    payment.getByRole("button", { name: "Guardar cobro" }).click(),
  ]);
  const paid = await json(page.request, "GET", path, 200);
  expect(paid.receipts).toEqual([expect.objectContaining({ id: receipt.id, paid: 8000 })]);
  const cancelled = await page.request.post(`${path}/cancel`, {
    data: { installment: 1, reason: "Intento mientras hay un cobro aplicado" },
  });
  expect(cancelled.status()).toBe(409);
  const final = await json(page.request, "GET", path, 200);
  expect(final.receipts).toEqual([expect.objectContaining({ id: receipt.id, paid: 8000 })]);
  expect(final.installments[1].status).toBe("pending");
});

for (const informative of [false, true]) {
  const title = informative
    ? "servicios: publica un reparto informativo sin crear deuda"
    : "servicios: emite con lecturas, factura y foto y permite borrar la foto tras recargar";
  test(title, async ({ page, request, browser, baseURL }) => {
    test.setTimeout(180_000);
    const { community, feePath, property } = await setupExtraCharges(page, request);
    const photo = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLfsAAAAASUVORK5CYII=",
      "base64",
    );
    const tab = (surface, name) => surface.getByRole("tab", { name, exact: true });
    const button = (surface, name) => surface.getByRole("button", { name, exact: true });
    await tab(page, "Servicios").click();
    await button(page, "Nuevo servicio").click();
    const form = page.getByRole("form", { name: "Formulario de servicio" });
    await form.getByLabel(/Proveedor/).fill("Suministro QA");
    await form.getByLabel(/Periodo de la factura/).fill("2035-01");
    await form.getByLabel(/Fecha de la factura/).fill("2035-01-15");
    await form.getByLabel(/Vencimiento del recibo/).fill("2035-02-15");
    await form.getByLabel(/Importe total de la factura/).fill("75");
    await form.getByLabel(/Base legal o acuerdo/).fill("Acuerdo QA 2");
    await tab(form, "Reparto").click();
    await form.getByLabel(/Criterio de reparto/).selectOption("reading");
    if (informative) await form.getByLabel(/Modo de facturación/).selectOption("informative");
    const addAll = button(form, "Agregar todos");
    if (await addAll.isEnabled()) await addAll.click();
    await tab(form, "Lecturas").click();
    const meter = form.locator(".fee-reading-row").filter({ hasText: property.plot });
    await meter.locator('[data-reading="previous"]').fill("100");
    await meter.locator('[data-reading="current"]').fill("125");
    if (!informative) {
      await meter.locator('input[type="file"]').setInputFiles({
        name: "contador-qa.png",
        mimeType: "image/png",
        buffer: photo,
      });
    }
    const [created] = await Promise.all([
      expectResponse(page, "POST", `${feePath}/services`, 201),
      button(form, "Crear servicio").click(),
    ]);
    const { id } = await created.json();
    const path = `/api/fees/services/${id}`;
    const dialog = page.getByRole("dialog", { name: /Servicio de Agua/ });
    if (!informative) {
      await tab(dialog, "Adjuntos").click();
      await dialog.locator('input[type="file"]').setInputFiles({
        name: "factura-qa.png",
        mimeType: "image/png",
        buffer: photo,
      });
      await Promise.all([
        expectResponse(page, "POST", `${path}/attachments`, 201),
        button(dialog, "Subir adjunto").click(),
      ]);
      await expect(dialog.getByRole("link", { name: "factura-qa.png" })).toBeVisible();
      await tab(dialog, "Resumen").click();
    }
    await button(dialog, "Revisar y emitir").click();
    await Promise.all([
      expectResponse(page, "POST", `${path}/issue`, 201),
      button(
        page,
        informative ? "Confirmar reparto informativo" : "Confirmar emisión de recibos",
      ).click(),
    ]);
    const issued = await json(page.request, "GET", path, 200);
    expect(issued.receipts).toHaveLength(informative ? 0 : 1);
    if (!informative) {
      expect(issued.receipts[0]).toMatchObject({ propertyId: property.id, amount: 7500 });
      expect(issued.attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "reading", propertyId: property.id }),
          expect.objectContaining({ fileName: "factura-qa.png" }),
        ]),
      );
    }

    const ownerContext = await browser.newContext({ baseURL });
    try {
      const owner = await ownerContext.newPage();
      await demoSession(owner.request, "urucp1");
      await openFees(owner);
      await tab(owner, "Servicios").click();
      const row = owner.getByRole("row").filter({ hasText: property.plot });
      await expect(row).toContainText(euros(7500));
      if (informative) {
        await button(row, "Ver reparto").click();
        await expect(owner.getByRole("dialog")).toContainText(
          "Este reparto no genera recibos ni deuda.",
        );
      } else {
        await button(row, "Ver recibo").click();
        await expect(
          owner.getByRole("dialog").getByRole("link", { name: "factura-qa.png" }),
        ).toBeVisible();
      }
    } finally {
      await ownerContext.close();
    }

    if (!informative) {
      await page.goto(`/cuotas?${new URLSearchParams({ comunidad: community.id })}`);
      await tab(page, "Contadores").click();
      const row = page.getByRole("row").filter({ hasText: property.plot });
      await button(row, "Adjuntar fotos del contador").click();
      const gallery = page.getByRole("dialog", { name: /Fotos del contador/ });
      const original = gallery.getByRole("img", { name: "Vista ampliada: contador-qa.png" });
      await expect(original).toBeVisible();
      await expect.poll(() => original.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
      const savedPhoto = issued.attachments.find((attachment) => attachment.kind === "reading");
      await button(gallery, "Eliminar contador-qa.png").click();
      await Promise.all([
        expectResponse(page, "DELETE", `/api/fees/service-attachments/${savedPhoto.id}`, 200),
        button(gallery, "Eliminar foto").click(),
      ]);
      await expect(gallery).toContainText("Esta lectura todavía no tiene fotos");
      const after = await json(page.request, "GET", path, 200);
      expect(after.attachments.map(({ fileName }) => fileName)).toEqual(["factura-qa.png"]);
    }
  });
}

test("cuotas ordinarias: revisa el justificante y rectifica el recibo sin registrar un cobro", async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(25_000);
  const { feePath, property, community } = await setupExtraCharges(page, request);
  await json(page.request, "POST", `${feePath}/plans`, 201, {
    annualAmount: "1200",
    months: 1,
    effectiveFrom: `${period}-01`,
    dueDay: 5,
    mode: "coefficient",
    agreement: "Cuota para revisar un justificante",
  });
  const preview = await json(page.request, "POST", `${feePath}/preview`, 200, { period });
  await json(page.request, "POST", `${feePath}/issue`, 201, { period, token: preview.token });
  const { receipts } = await json(page.request, "GET", feePath, 200);
  expect(receipts).toHaveLength(1);
  const [{ id, outstanding }] = receipts;
  const path = `/api/fees/receipts/${id}`;
  const viewReceipt = (page) =>
    page
      .getByRole("row")
      .filter({ hasText: property.plot })
      .getByRole("button", { name: "Ver recibo" })
      .click();

  const ownerContext = await browser.newContext({ baseURL });
  try {
    const owner = await ownerContext.newPage();
    await demoSession(owner.request, "urucp1");
    await openFees(owner);
    await viewReceipt(owner);
    const receipt = owner.getByRole("dialog", { name: "Recibo de cuota ordinaria" });
    await receipt.locator('input[type="file"]').setInputFiles({
      name: "justificante-qa.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\nComprobante QA\n%%EOF"),
    });
    await Promise.all([
      expectResponse(owner, "POST", `${path}/proofs`, 201),
      receipt.getByRole("button", { name: "Enviar justificante para revisión" }).click(),
    ]);
    await expect(receipt.getByText("Pendiente de revisión", { exact: true })).toBeVisible();
  } finally {
    await ownerContext.close();
  }

  await page.goto(`/cuotas?${new URLSearchParams({ comunidad: community.id })}`);
  await viewReceipt(page);
  const receipt = page.getByRole("dialog", { name: "Recibo de cuota ordinaria" });
  await receipt.getByRole("button", { name: "Aceptar justificante", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Aceptar justificante" });
  await review.getByLabel("Motivo").fill("Recibido para cotejo bancario");
  await review.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(receipt.getByText("Aceptado para comprobación bancaria")).toBeVisible();
  expect(await json(page.request, "GET", path, 200)).toMatchObject({ paid: 0, outstanding });

  await receipt.getByRole("button", { name: "Anular recibo" }).click();
  const cancel = page.getByRole("dialog", { name: "Anular recibo" });
  await cancel.getByLabel("Motivo").fill("Importe corregido por acuerdo QA");
  await cancel.getByRole("button", { name: "Confirmar", exact: true }).click();
  await receipt.getByRole("button", { name: "Rectificar recibo anulado" }).click();
  const rectification = page.getByRole("dialog", { name: "Rectificar recibo anulado" });
  await rectification.getByLabel("Importe (€)").fill("90");
  await rectification.getByLabel("Motivo de la rectificación").fill("Corrección del importe");
  await rectification.getByRole("button", { name: "Revisar rectificación" }).click();
  const [replaced] = await Promise.all([
    expectResponse(page, "POST", `${path}/rectify`, 201),
    rectification.getByRole("button", { name: "Emitir recibo rectificado" }).click(),
  ]);
  expect(await replaced.json()).toMatchObject({ amount: 9000, paid: 0 });
  const original = await json(page.request, "GET", path, 200);
  expect(original.cancelledAt).toBeTruthy();
  expect(original.proofs).toEqual([expect.objectContaining({ status: "accepted" })]);
});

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

    await openFees(page, community.id);
    await page.getByRole("button", { name: /Configurar acuerdo/ }).click();
    await page.getByRole("button", { name: "Nuevo acuerdo", exact: true }).click();
    const agreement = page.getByRole("dialog", { name: "Nuevo acuerdo de cuotas" });
    await agreement.getByLabel("Importe anual a recaudar (€)").fill("1200");
    await agreement.getByLabel("Aplicar desde (mes)").fill(period);
    await agreement.getByLabel("Referencia del acuerdo de Junta").fill("Acuerdo mensual de prueba");
    const [saved] = await Promise.all([
      expectResponse(page, "POST", `${feePath}/plans`, 201),
      agreement.getByRole("button", { name: "Guardar acuerdo", exact: true }).click(),
    ]);
    expect(await saved.json()).toMatchObject({
      annualAmount: 120000,
      months: 1,
      effectiveFrom: `${period}-01`,
      dueDay: 5,
      mode: "coefficient",
    });
    await page
      .getByRole("dialog", { name: "Acuerdos de cuotas ordinarias" })
      .getByRole("button", { name: "Cerrar", exact: true })
      .click();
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
      await detail.getByRole("button", { name: "Registrar Cobro" }).click();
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

  await test.step("Aplicar el saldo a favor al segundo recibo", async () => {
    await panel.getByRole("button", { name: "Aplicar a recibos", exact: true }).click();
    const allocation = page.getByRole("dialog", { name: /Aplicar saldo a favor/ });
    await expect(
      allocation.getByRole("checkbox", { name: new RegExp(secondary.plot) }),
    ).toBeChecked();
    await Promise.all([
      expectResponse(page, "POST", `/api/fees/payments/${paymentId}/allocate`, 200),
      allocation.getByRole("button", { name: "Aplicar saldo", exact: true }).click(),
    ]);
    const data = await fees();
    expect(data.receipts.find(({ propertyId }) => propertyId === secondary.id)).toMatchObject({
      paid: credit,
      outstanding: otherAmount - credit,
    });
    expect(data.totals.credit).toBe(0);
  });

  await test.step("Devolver el cobro, reabrir ambos saldos y conservar el historial", async () => {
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
    expect(data.receipts.find(({ propertyId }) => propertyId === secondary.id)).toMatchObject({
      paid: 0,
      outstanding: otherAmount,
    });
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
  test.setTimeout(150_000);
  await financialFlow({ baseURL, page, request });
});

test("cuotas ordinarias: mismo recorrido financiero a 360 px", async ({
  baseURL,
  page,
  request,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 360, height: 800 });
  await financialFlow({ baseURL, page, request });
});
