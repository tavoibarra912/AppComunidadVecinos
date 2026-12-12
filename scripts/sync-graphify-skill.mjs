import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mantiene una sola copia canónica de la skill de Graphify y la replica en las
// carpetas que lee cada herramienta. La copia canónica es la variante Windows
// (PowerShell) que genera `graphify install --platform antigravity --project`
// o, si se prefiere, la que se extraiga del paquete `graphifyy`.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function readOption(name, fallback) {
  const withEquals = args.find((arg) => arg.startsWith(`${name}=`));
  if (withEquals) return withEquals.slice(name.length + 1);
  const index = args.indexOf(name);
  if (index >= 0) {
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Falta el valor de ${name}`);
    return value;
  }
  return fallback;
}

const check = args.includes("--check");
const source = path.resolve(repoRoot, readOption("--source", ".agents/skills/graphify"));
const destinations = [
  ".agents/skills/graphify",
  ".opencode/skills/graphify",
  ".kilo/skills/graphify",
  ".cline/skills/graphify",
  ".kimchi/skills/graphify",
  ".cursor/skills/graphify",
];

const skillSource = path.join(source, "SKILL.md");
const referencesSource = path.join(source, "references");
const versionSource = path.join(source, ".graphify_version");

if (!existsSync(skillSource) || !existsSync(referencesSource)) {
  console.error(`No encuentro la skill canónica en ${source}`);
  console.error("Indicá otra con --source <ruta> o restaurá .agents/skills/graphify.");
  process.exit(2);
}

const skillBytes = await readFile(skillSource);
const referenceNames = (await readdir(referencesSource, { withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name)
  .sort();
const referenceBytes = new Map(
  await Promise.all(
    referenceNames.map(async (name) => [name, await readFile(path.join(referencesSource, name))]),
  ),
);
const versionBytes = existsSync(versionSource) ? await readFile(versionSource) : null;

let drift = 0;
for (const relative of destinations) {
  const destination = path.join(repoRoot, relative);
  const skillDestination = path.join(destination, "SKILL.md");
  const referencesDestination = path.join(destination, "references");
  const versionDestination = path.join(destination, ".graphify_version");

  if (path.resolve(destination) === source) {
    console.log(`${check ? "OK" : "Origen"}: ${relative}`);
    continue;
  }

  if (check) {
    const current = existsSync(skillDestination) ? await readFile(skillDestination) : null;
    const sameSkill = current !== null && current.equals(skillBytes);
    const currentNames = existsSync(referencesDestination)
      ? (await readdir(referencesDestination, { withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .sort()
      : [];
    let sameReferences =
      currentNames.length === referenceNames.length &&
      currentNames.every((name, index) => name === referenceNames[index]);
    if (sameReferences) {
      for (const name of referenceNames) {
        const currentBytes = await readFile(path.join(referencesDestination, name));
        if (!currentBytes.equals(referenceBytes.get(name))) {
          sameReferences = false;
          break;
        }
      }
    }
    const currentVersion = existsSync(versionDestination)
      ? await readFile(versionDestination)
      : null;
    const sameVersion =
      versionBytes === null
        ? currentVersion === null
        : currentVersion !== null && currentVersion.equals(versionBytes);
    if (!sameSkill || !sameReferences || !sameVersion) {
      console.error(`Desactualizada: ${relative}`);
      drift += 1;
    } else {
      console.log(`OK: ${relative}`);
    }
    continue;
  }

  await mkdir(destination, { recursive: true });
  await writeFile(skillDestination, skillBytes);
  await rm(referencesDestination, { recursive: true, force: true });
  await cp(referencesSource, referencesDestination, { recursive: true });
  if (versionBytes) await writeFile(versionDestination, versionBytes);
  console.log(`Sincronizada: ${relative}`);
}

if (check && drift > 0) {
  console.error(`\n${drift} copia(s) desactualizada(s). Ejecutá: node scripts/sync-graphify-skill.mjs`);
  process.exitCode = 1;
}
