// Reglas compartidas por el servidor y la interfaz. No dependen del DOM.
//
// Un requisito se satisface con el documento del expediente fijo (documents.dni,
// documents.contract, etc.) o con un archivo de la biblioteca cuyo nombre o
// carpeta permita identificarlo (por ejemplo, «DNI_anverso.pdf» o una carpeta
// «Contratos»).

export const REQUIRED_DOCUMENTS = {
  owner: [
    {
      permission: "owner:require-dni",
      key: "dni",
      label: "Copia de DNI (ambas caras)",
      patterns: [/\bdni\b/, /\bnie\b/, /\bcif\b/, /identidad/],
    },
    {
      permission: "owner:require-bank-receipt",
      key: "bankReceipt",
      label: "Recibo bancario o certificado de titularidad",
      patterns: [/bancari/, /\bbanco\b/, /\biban\b/, /titularidad/, /recibo.*banco/],
    },
    {
      permission: "owner:require-property-deed",
      key: "propertyDeed",
      label: "Copia de la escritura del inmueble",
      patterns: [/escritura/, /notarial/, /titulo/, /\bdeed\b/],
    },
  ],
  tenant: [
    {
      permission: "tenant:require-dni",
      key: "dni",
      label: "Copia de DNI / NIE / CIF",
      patterns: [/\bdni\b/, /\bnie\b/, /\bcif\b/, /identidad/],
    },
    {
      permission: "tenant:require-contract",
      key: "contract",
      label: "Contrato de arrendamiento",
      patterns: [/contrato/, /arrendamiento/, /alquiler/, /\bcontract\b/],
    },
  ],
};

const normalize = (value) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function documentMatchesRequirement(requirement, document, folderNames = []) {
  const text = normalize(
    [document?.fileName, ...folderNames].filter(Boolean).join(" "),
  );
  return requirement.patterns.some((pattern) => pattern.test(text));
}

/**
 * Etiquetas de los documentos exigidos que faltan. `permissions` son los
 * permisos activos del rol; `embeddedDocuments` es el expediente fijo y
 * `libraryDocuments`/`folders` la biblioteca genérica.
 */
export function missingRequiredDocuments(
  entityType,
  permissions,
  { embeddedDocuments, libraryDocuments, folders } = {},
) {
  const granted = permissions instanceof Set ? permissions : new Set(permissions || []);
  const embedded =
    embeddedDocuments && typeof embeddedDocuments === "object" && !Array.isArray(embeddedDocuments)
      ? embeddedDocuments
      : {};
  const foldersById = new Map((folders || []).map((folder) => [folder.id, folder.name]));
  return (REQUIRED_DOCUMENTS[entityType] || [])
    .filter((requirement) => granted.has(requirement.permission))
    .filter((requirement) => !embedded[requirement.key])
    .filter(
      (requirement) =>
        !(libraryDocuments || []).some((document) =>
          documentMatchesRequirement(requirement, document, [
            foldersById.get(document.folderId),
          ]),
        ),
    )
    .map((requirement) => requirement.label);
}
