import { db } from "../src/db.js";
import { purgeExpiredCascadeArchives } from "../src/archive-retention.js";

// Por defecto solo muestra qué se borraría. `--apply` ejecuta la purga.
const apply = process.argv.includes("--apply");
const result = purgeExpiredCascadeArchives({ dryRun: !apply });
console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", ...result }, null, 2));
db.close();
