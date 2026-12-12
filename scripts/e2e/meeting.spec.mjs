import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { navigate, signIn } from "./ui.mjs";

const time = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
function dni() {
  const n = randomInt(10_000_000, 100_000_000);
  return `${n}${"TRWAGMYFPDXBNJZSQVHLCKE"[n % 23]}`;
}

async function setupOnlineMeeting(staff, title) {
  await signIn(staff);
  const json = async (method, path, status, data) => {
    const response = await staff.request.fetch(path, { method, data });
    expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
    return response.json();
  };
  const key = randomUUID();
  const community = `junta-digital-${key}`;
  const address = { address: "Calle de Pruebas 1", city: "Madrid" };
  const users = await json("GET", "/api/admin/users", 200);
  await json("POST", "/api/communities", 201, {
    ...address,
    id: community,
    name: title,
    nif: dni(),
    currency: "EUR",
    legalConfig: { regimen: "lph" },
  });
  const participants = ["urucp1", "urucp2"].map((username) =>
    users.find(({ usuario }) => usuario === username),
  );
  const ownerIds = [];
  for (const [index, account] of participants.entries()) {
    const id = `titular-${index}-${key}`;
    ownerIds.push(id);
    await json("POST", "/api/owners", 201, {
      ...address,
      id,
      name: "Titular",
      surname: `Votación ${index + 1}`,
      dni: dni(),
      email: `${id}@example.test`,
      phone: "600000001",
      userId: account.id,
    });
    await json("POST", "/api/properties", 201, {
      ...address,
      communityId: community,
      propertyType: "Vivienda",
      plot: `Vivienda ${index + 1}`,
      participationCoef: "50",
      ownerIds: [id],
      ownerPercentages: { [id]: 100 },
    });
  }
  const meeting = await json("POST", "/api/communications/posts", 201, {
    communityId: community,
    type: "meeting",
    title,
    body: "Convocatoria de pruebas automatizadas.",
    status: "published",
    priority: "normal",
    publishAt: time(-180),
    startsAt: time(-20),
    endsAt: time(60),
    audience: { mode: "all" },
    meeting: {
      agenda: "Aprobar el presupuesto",
      location: "Sala de pruebas",
      notice: { type: "ordinary", minimumDays: 6, secondCallMinutes: 30 },
    },
    poll: {
      type: "vote",
      electorate: "owners",
      question: "¿Se acepta el presupuesto?",
      options: ["A favor", "En contra", "Abstención"],
      closesAt: time(60),
      resultsLive: false,
    },
  });
  return {
    community,
    participants,
    ownerIds,
    path: `/api/communications/posts/${meeting.id}`,
    json,
  };
}

async function choose(control, value) {
  if (await control.isVisible()) await control.selectOption(value);
  else {
    const wrapper = control.locator("..");
    await wrapper.getByRole("combobox").click();
    await wrapper.locator(`[role="option"][data-value="${value}"]`).click();
  }
}

test("votación de junta: el propietario delega, revoca y emite su voto en línea", async ({
  page: staff,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  staff.setDefaultTimeout(30_000);
  const title = "Votación en línea QA";
  const { participants, path, json } = await setupOnlineMeeting(staff, title);
  const context = await browser.newContext({ baseURL });
  try {
    const owner = await context.newPage();
    owner.setDefaultTimeout(30_000);
    await signIn(owner, participants[0].usuario);
    await navigate(owner, "comunicacion");
    const open = owner.getByRole("button", { name: title, exact: true });
    await open.click();
    const dialog = owner.getByRole("dialog", { name: title, exact: true });
    const participation = dialog.getByRole("tab", { name: "Participación" });
    await participation.click();
    const grant = dialog.locator("[data-meeting-proxy-grant]");
    await choose(grant.locator('select[name="proxy"]'), participants[1].id);
    await grant.getByLabel("Referencia del documento (opcional)").fill("Delegación QA");
    await grant.getByRole("button", { name: "Delegar mi voto" }).click();
    await expect(dialog.getByText(/Activa desde.*Delegación QA/)).toBeVisible();
    await dialog.getByRole("button", { name: "Revocar delegación" }).click();
    await expect(dialog.getByText(/Revocada el.*Delegación QA/)).toBeVisible();

    const ballot = dialog.locator("#comm-ballot");
    await ballot.getByLabel("A favor", { exact: true }).check();
    owner.once("dialog", (confirm) => confirm.accept());
    await ballot.getByRole("button", { name: "Confirmar respuesta" }).click();
    await expect(dialog.getByText("Tu respuesta quedó registrada: A favor.")).toBeVisible();
    await expect(
      dialog.getByText("Los resultados se mostrarán al cerrar la consulta."),
    ).toBeVisible();

    const published = await json("GET", path, 200);
    await json("PUT", path, 200, { ...published, poll: { ...published.poll, closed: true } });
    const notice = owner.getByRole("dialog", { name: "Aviso de privacidad" });
    await owner.addLocatorHandler(notice, () =>
      notice.getByRole("button", { name: "Cerrar aviso de privacidad" }).click(),
    );
    await owner.reload();
    await navigate(owner, "comunicacion");
    await open.click();
    await participation.click();
    await expect(dialog.getByText("A favor: 50", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/En línea: 1/)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("elecciones: abre y cierra una segunda vuelta desde la junta", async ({
  page: staff,
  request,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  staff.setDefaultTimeout(25_000);
  const title = "Junta electoral QA";
  const { community, path, participants, ownerIds, json } = await setupOnlineMeeting(staff, title);
  const role = await json(
    "POST",
    `/api/communications/communities/${community}/election-roles`,
    201,
    {
      name: "Representación QA",
      seats: 1,
    },
  );
  const election = await json("POST", `${path}/elections`, 201, {
    roleId: role.id,
    method: "absolute",
    tieRule: "pending",
    termStart: "2035-01-01",
    termEnd: "2035-12-31",
    weightUnit: "account",
  });
  const electionPath = `${path}/elections/${election.id}`;
  const context = await browser.newContext({ baseURL });
  try {
    const owner = await context.newPage();
    owner.setDefaultTimeout(25_000);
    await signIn(owner, participants[0].usuario);
    const otherUsername = participants[1].usuario;
    const otherLogin = await request.post("/api/auth/signin", {
      data: { usuario: otherUsername, password: otherUsername },
    });
    expect(otherLogin.status()).toBe(200);
    for (const [index, client] of [owner.request, request].entries()) {
      const nomination = await client.post(`${electionPath}/candidacy`, {
        data: { ownerId: ownerIds[index], accepted: true },
      });
      expect(nomination.status(), await nomination.text()).toBe(200);
    }
    await json("POST", `${electionPath}/open`, 200, { round: 1 });
    const model = await json("GET", `${path}/elections`, 200);
    const candidates = model.elections.find(({ id }) => id === election.id).candidates;
    expect(candidates).toHaveLength(2);
    for (const [index, client] of [owner.request, request].entries()) {
      const cast = await client.post(`${electionPath}/ballot`, {
        data: { round: 1, candidateId: candidates[index].id },
      });
      expect(cast.status(), await cast.text()).toBe(200);
    }

    async function electionPanel(page) {
      await navigate(page, "comunicacion");
      await page.getByRole("button", { name: title, exact: true }).click();
      const meeting = page.getByRole("dialog", { name: title, exact: true });
      await meeting.getByRole("tab", { name: "Reunión y acta" }).click();
      return meeting.getByRole("region", { name: "Elecciones de cargos" });
    }
    const staffPanel = await electionPanel(staff);
    staff.once("dialog", (confirm) => confirm.accept());
    await staffPanel.getByRole("button", { name: "Cerrar vuelta 1 y calcular" }).click();
    await expect(
      staffPanel.getByText("Finalistas de la segunda vuelta:", { exact: true }),
    ).toBeVisible();
    staff.once("dialog", (confirm) => confirm.accept());
    await staffPanel.getByRole("button", { name: "Abrir segunda vuelta" }).click();
    await expect(staffPanel.getByText(/Votación abierta.*Vuelta 2/)).toBeVisible();

    const ownerPanel = await electionPanel(owner);
    await choose(ownerPanel.locator('select[name="candidateId"]'), candidates[0].id);
    owner.once("dialog", (confirm) => confirm.accept());
    await ownerPanel.getByRole("button", { name: "Emitir voto" }).click();
    await expect(ownerPanel.getByText("Ya has votado en esta vuelta.")).toBeVisible();
    staff.once("dialog", (confirm) => confirm.accept());
    await staffPanel.getByRole("button", { name: "Cerrar vuelta 2 y calcular" }).click();
    await expect(
      staffPanel.locator("p").filter({ hasText: "Puestos asignados por el cómputo" }),
    ).toContainText(candidates[0].name);
    const final = await json("GET", `${path}/elections`, 200);
    expect(final.elections.find(({ id }) => id === election.id)).toMatchObject({
      status: "closed",
      result: { elected: [candidates[0].id] },
    });
  } finally {
    await context.close();
  }
});

for (const width of [360, 1440]) {
  test(`junta formal: convocatoria, voto en sala y acta publicada a ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    page.setDefaultTimeout(12_000);
    await signIn(page);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const staff = page.request;
    const json = async (method, path, status, data) => {
      const response = await staff.fetch(path, { method, data });
      expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
      return response.json();
    };
    const id = randomUUID();
    const community = `junta-com-${id}`;
    const owner = `junta-titular-${id}`;
    const ownerName = "Titular Junta E2E";
    const title = `Junta formal E2E ${width}`;
    const address = { address: "Calle de Pruebas 1", city: "Madrid" };
    await json("POST", "/api/communities", 201, {
      ...address,
      id: community,
      name: title,
      nif: dni(),
      currency: "EUR",
      legalConfig: { regimen: "lph" },
    });
    await json("POST", "/api/owners", 201, {
      ...address,
      id: owner,
      name: "Titular",
      surname: "Junta E2E",
      dni: dni(),
      email: `junta-${id}@example.test`,
      phone: "600000001",
    });
    await json("POST", "/api/properties", 201, {
      ...address,
      id: `junta-vivienda-${id}`,
      communityId: community,
      propertyType: "Vivienda",
      plot: "Vivienda Junta 1",
      participationCoef: "100",
      ownerIds: [owner],
      ownerPercentages: { [owner]: 100 },
    });
    const post = await json("POST", "/api/communications/posts", 201, {
      communityId: community,
      type: "meeting",
      title,
      body: "Convocatoria de pruebas automatizadas.",
      priority: "normal",
      status: "published",
      publishAt: time(-180),
      startsAt: time(-120),
      endsAt: time(-20),
      audience: { mode: "all" },
      meeting: {
        agenda: "Aprobar el presupuesto",
        location: "Sala de pruebas",
        notice: { type: "ordinary", minimumDays: 6, secondCallMinutes: 30 },
      },
      poll: {
        type: "vote",
        electorate: "owners",
        question: "¿Se acepta el presupuesto?",
        options: ["A favor", "En contra", "Abstención"],
        closesAt: time(60),
        resultsLive: true,
      },
    });
    const path = `/api/communications/posts/${post.id}`;
    await navigate(page, "comunicacion");
    await page.getByRole("button", { name: "Actualizar comunicaciones", exact: true }).click();
    await page.getByRole("combobox", { name: "Estado", exact: true }).click();
    await page.getByRole("option", { name: "Todos e histórico", exact: true }).click();
    await page.getByRole("button", { name: title, exact: true }).click();
    const modal = page.getByRole("dialog", { name: title, exact: true });
    await expect(modal.getByRole("button", { name: "Eliminar publicación" })).toHaveCount(0);
    await modal.getByRole("tab", { name: "Reunión y acta" }).click();
    await expect(modal.getByRole("heading", { name: /Convocatoria formal/ })).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      modal.getByRole("link", { name: /Descargar PDF de la convocatoria/ }).click(),
    ]);
    expect((await readFile(await download.path())).subarray(0, 5).toString()).toBe("%PDF-");
    await modal.getByText("Constancia de distribución", { exact: true }).click();
    await expect(modal.getByText(new RegExp(`${ownerName} ·`))).toBeVisible();

    await modal.getByRole("tab", { name: "Participación" }).click();
    const ballot = modal.locator("[data-meeting-room-vote]");
    await ballot.getByRole("combobox", { name: "Persona del censo", exact: true }).click();
    await ballot.getByRole("option", { name: `${ownerName} (sin cuenta)`, exact: true }).click();
    await ballot.getByLabel("A favor").check();
    page.once("dialog", (confirm) => confirm.accept());
    await ballot.getByRole("button", { name: "Registrar voto en sala" }).click();
    await expect(modal.getByText("En sala: 1", { exact: false })).toBeVisible();
    await expect(modal.getByText("A favor: 100", { exact: true })).toBeVisible();

    const saved = await json("GET", path, 200);
    await json("PUT", path, 200, { ...saved, poll: { ...saved.poll, closed: true } });
    await modal.getByRole("tab", { name: "Reunión y acta" }).click();
    await modal.getByRole("button", { name: "Gestionar acta de texto" }).click();
    await modal.getByRole("button", { name: "Generar borrador del acta" }).click();
    const draft = modal.getByRole("textbox", { name: "Texto del acta", exact: true });
    await expect(draft).toContainText(/en sala 1/i);
    await draft.fill("Acuerdo aprobado por la junta.");
    await draft.press("ControlOrMeta+A");
    await modal.getByRole("button", { name: "Negrita", exact: true }).click();
    await modal.getByRole("button", { name: "Guardar como nueva versión", exact: true }).click();
    await expect(modal.locator("[data-minutes-version]")).toHaveValue("2");
    await expect(draft.locator("b, strong")).toHaveText("Acuerdo aprobado por la junta.");
    page.once("dialog", (confirm) => confirm.accept());
    await modal.getByRole("button", { name: "Publicar PDF y notificar" }).click();
    await expect(
      modal.locator(".comm-file-list small").filter({ hasText: "Publicada" }),
    ).toBeVisible();
    if (width === 1440) {
      await modal.getByRole("tab", { name: "Acuerdos", exact: true }).click();
      await modal.getByText("Registrar acuerdo adoptado", { exact: true }).click();
      const form = modal.locator("[data-agreement-create]");
      await form.getByLabel("Texto del acuerdo").fill("Aprobar el presupuesto de la junta QA.");
      const minutes = form.locator('select[name="minuteId"]');
      await expect(minutes.locator('option:not([value=""])')).toHaveCount(1);
      await choose(minutes, await minutes.locator('option:not([value=""])').getAttribute("value"));
      await form.getByRole("button", { name: "Registrar acuerdo", exact: true }).click();
      await expect(modal.getByText("Acuerdo registrado.", { exact: true })).toBeVisible();
      await expect(
        modal.getByText("Aprobar el presupuesto de la junta QA.", { exact: true }),
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}
