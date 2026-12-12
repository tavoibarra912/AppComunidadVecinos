import { isAbsolute } from "node:path";
import { defineConfig } from "@playwright/test";

const { QA_BASE_URL, QA_DATA_DIR } = process.env;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(QA_BASE_URL || "") || !isAbsolute(QA_DATA_DIR || "")) {
  throw new Error("Ejecuta node scripts/e2e-ui.mjs para crear la aplicación aislada de QA.");
}

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  timeout: 60_000,
  use: {
    baseURL: QA_BASE_URL,
    browserName: "chromium",
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
});
