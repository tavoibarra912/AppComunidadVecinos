import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const directory = mkdtempSync(path.join(tmpdir(), "penarrubia-avisos-test-"));
process.env.APP_DATA_DIR = directory;
process.env.APP_UPLOADS_DIR = path.join(directory, "uploads");
process.env.NODE_ENV = "test";
const { db } = await import("../../src/db.js");
const { avisarCambioPerfil, diffOwner, diffCampos } = await import("../../src/avisos-cambios.js");

after(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

test("avisos: el diff cubre propietarios, inquilinos y cuentas", () => {
  const owner = diffOwner(
    { name: "Ana", surname: "Pérez", email: "ana@example.test", isMember: false },
    { name: "Ana", surname: "Pérez", email: "nueva@example.test", isMember: true },
  );
  assert.ok(owner.some((line) => line.includes("Email")));
  assert.ok(owner.some((line) => line.includes("Es asociado")));
  const tenant = diffCampos(
    [
      ["monthlyRent", "Renta mensual"],
      ["contractEnd", "Fin del contrato"],
    ],
    { monthlyRent: "700", contractEnd: "2026-12-31" },
    { monthlyRent: "750", contractEnd: "2027-06-30" },
  );
  assert.equal(tenant.length, 2);
  assert.ok(tenant[0].includes("700") && tenant[0].includes("750"));
  const user = diffCampos(
    [
      ["rol", "Rol"],
      ["activo", "Estado"],
    ],
    { rol: "owner", activo: 1 },
    { rol: "community_admin", activo: 0 },
  );
  assert.ok(user.some((line) => line.includes("Rol")));
  assert.ok(user.some((line) => line.includes("Estado")));
});

test("avisos: registra el cambio en el Buzón aunque no haya correo configurado", async () => {
  const before = {
    id: "avisos-owner-1",
    name: "Ana",
    surname: "Pérez",
    email: "ana@example.test",
    isMember: false,
  };
  const after = { ...before, email: "nueva@example.test", isMember: true };
  assert.equal(
    await avisarCambioPerfil({
      tipo: "owner",
      antes: before,
      despues: after,
      actor: { usuario: "admin" },
    }),
    true,
  );
  const row = db.prepare("SELECT * FROM admin_emails ORDER BY timestamp DESC").get();
  assert.match(row.subject, /propietario/i);
  assert.equal(row.ownerId, "avisos-owner-1");
  assert.match(row.detalle, /Email: "ana@example.test" → "nueva@example.test"/);
  assert.equal(row.read, 0);
});

test("avisos: cubre comunidades y configuración general", async () => {
  const communityBefore = {
    id: "avisos-community-1",
    name: "Comunidad Los Olmos",
    nif: "H12345678",
    email: "comunidad@example.test",
    president: "Ana Pérez",
  };
  const communityAfter = {
    ...communityBefore,
    email: "nueva-comunidad@example.test",
    president: "Luis Gómez",
  };
  assert.equal(
    await avisarCambioPerfil({
      tipo: "community",
      antes: communityBefore,
      despues: communityAfter,
      actor: { usuario: "admin" },
      contexto: { ownerName: communityAfter.name, communityName: communityAfter.name },
    }),
    true,
  );
  let row = db.prepare("SELECT * FROM admin_emails ORDER BY rowid DESC").get();
  assert.match(row.subject, /comunidad/i);
  assert.match(row.ownerName, /Los Olmos/);
  assert.match(row.detalle, /Email: "comunidad@example.test" → "nueva-comunidad@example.test"/);

  const settingsBefore = { nombreAsociacion: "Asociación Antigua", filasPorPagina: 10 };
  const settingsAfter = { nombreAsociacion: "Asociación Nueva", filasPorPagina: 25 };
  assert.equal(
    await avisarCambioPerfil({
      tipo: "settings",
      antes: settingsBefore,
      despues: settingsAfter,
      actor: { usuario: "admin" },
    }),
    true,
  );
  row = db.prepare("SELECT * FROM admin_emails ORDER BY rowid DESC").get();
  assert.match(row.subject, /configuración/i);
  assert.match(row.detalle, /Nombre de la asociación: "Asociación Antigua" → "Asociación Nueva"/);
  assert.match(row.detalle, /Filas por página: "10" → "25"/);
});

test("avisos: respeta el interruptor de comunidades y configuración", async () => {
  db.prepare(
    "INSERT INTO settings (id,data) VALUES ('general',?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(
    JSON.stringify({ avisosCambiosComunidades: false, avisosCambiosConfiguracion: false }),
  );
  assert.equal(
    await avisarCambioPerfil({
      tipo: "community",
      antes: { name: "Comunidad Uno", nif: "H1" },
      despues: { name: "Comunidad Dos", nif: "H2" },
      actor: { usuario: "admin" },
    }),
    false,
  );
  assert.equal(
    await avisarCambioPerfil({
      tipo: "settings",
      antes: { filasPorPagina: 10 },
      despues: { filasPorPagina: 25 },
      actor: { usuario: "admin" },
    }),
    false,
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS total FROM admin_emails WHERE subject LIKE '%Comunidad Dos%'")
      .get().total,
    0,
  );
});

test("avisos: respeta el interruptor de cuentas de usuario", async () => {
  db.prepare(
    "INSERT INTO settings (id,data) VALUES ('general',?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  ).run(JSON.stringify({ avisosCambiosCuentas: false }));
  const before = {
    id: "avisos-user-1",
    nombre: "Luis",
    apellido: "Gómez",
    usuario: "lgomez",
    email: "luis@example.test",
    rol: "owner",
    activo: 1,
  };
  const after = { ...before, rol: "community_admin" };
  assert.equal(
    await avisarCambioPerfil({
      tipo: "user",
      antes: before,
      despues: after,
      actor: { usuario: "admin" },
    }),
    false,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS total FROM admin_emails WHERE ownerName = ?").get("Luis Gómez")
      .total,
    0,
  );
});
