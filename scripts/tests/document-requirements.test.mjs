import { test } from "node:test";
import assert from "node:assert/strict";
import { missingRequiredDocuments } from "../../src/document-requirements.js";

const roles = [
  { id: "rol-admin", nombre: "administrator", permisos: ["owner:require-dni"] },
  { id: "rol-super", nombre: "super_admin", permisos: [] },
  { id: "rol-inquilino", nombre: "user", permisos: ["tenant:require-contract"] },
  {
    id: "rol-owner-all",
    nombre: "owner_all",
    permisos: [
      "owner:require-dni",
      "owner:require-bank-receipt",
      "owner:require-property-deed",
    ],
  },
];
const admin = { id: "u-admin", activo: 1, rol: "rol-admin" };
const superadmin = { id: "u-super", activo: 1, rol: "rol-super" };
const vecino = { id: "u-vecino", activo: 1, rol: "rol-inquilino" };
const ownerAll = { id: "u-owner-all", activo: 1, rol: "rol-owner-all" };

test("requisitos: el permiso explícito del rol exige el documento", () => {
  assert.deepEqual(missingRequiredDocuments(admin, "owner", {}, [], [], roles), [
    "Copia de DNI (ambas caras)",
  ]);
  assert.deepEqual(
    missingRequiredDocuments(admin, "owner", { dni: { fileName: "dni.pdf" } }, [], [], roles),
    [],
  );
});

test("requisitos: sin el permiso no se exige nada", () => {
  assert.deepEqual(missingRequiredDocuments(superadmin, "owner", {}, [], [], roles), []);
  assert.deepEqual(missingRequiredDocuments(admin, "tenant", {}, [], [], roles), []);
});

test("requisitos: cada entidad usa sus propios permisos", () => {
  assert.deepEqual(missingRequiredDocuments(vecino, "tenant", {}, [], [], roles), [
    "Contrato de arrendamiento",
  ]);
  assert.deepEqual(
    missingRequiredDocuments(
      vecino,
      "tenant",
      { contract: { fileName: "contrato.pdf" } },
      [],
      [],
      roles,
    ),
    [],
  );
  assert.deepEqual(missingRequiredDocuments(vecino, "owner", {}, [], [], roles), []);
});

test("requisitos: cuentan los documentos de la biblioteca por nombre o carpeta", () => {
  assert.deepEqual(
    missingRequiredDocuments(
      admin,
      "owner",
      {},
      [{ id: "doc-dni", fileName: "DNI_anverso.pdf", folderId: "" }],
      [],
      roles,
    ),
    [],
  );
  assert.deepEqual(
    missingRequiredDocuments(
      admin,
      "owner",
      {},
      [{ id: "doc-escritura", fileName: "documento.pdf", folderId: "folder-escrituras" }],
      [{ id: "folder-escrituras", name: "Escrituras" }],
      roles,
    ),
    ["Copia de DNI (ambas caras)"],
  );
  assert.deepEqual(
    missingRequiredDocuments(
      ownerAll,
      "owner",
      { dni: { fileName: "dni.pdf" }, bankReceipt: { fileName: "recibo.pdf" } },
      [{ id: "doc-escritura", fileName: "documento.pdf", folderId: "folder-escrituras" }],
      [{ id: "folder-escrituras", name: "Escrituras" }],
      roles,
    ),
    [],
  );
  assert.deepEqual(
    missingRequiredDocuments(
      vecino,
      "tenant",
      {},
      [{ id: "doc-contrato", fileName: "alquiler.pdf", folderId: "folder-contratos" }],
      [{ id: "folder-contratos", name: "Contratos" }],
      roles,
    ),
    [],
  );
  assert.deepEqual(
    missingRequiredDocuments(
      admin,
      "owner",
      {},
      [{ id: "doc-otro", fileName: "presupuesto.pdf", folderId: "" }],
      [],
      roles,
    ),
    ["Copia de DNI (ambas caras)"],
  );
});
