import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const script = fileURLToPath(import.meta.url);
const config = fileURLToPath(new URL("./e2e/playwright.config.mjs", import.meta.url));

async function serve() {
  // El proceso hijo usa solo la configuración del runner, nunca el .env local.
  if (!process.send) throw new Error("Arranque interno del runner de QA.");
  process.on("disconnect", () => process.exit(0));
  const loadEnvFile = process.loadEnvFile;
  process.loadEnvFile = () => {};
  try {
    const { httpServer } = await import("../server.js");
    const { seedDemoComunidades } = await import("../src/seed.js");
    // Incluye el gestor asignado a dos comunidades desde el fixture de demo.
    seedDemoComunidades();
    if (!httpServer.listening) await once(httpServer, "listening");
    process.send({ url: `http://127.0.0.1:${httpServer.address().port}` });
  } finally {
    process.loadEnvFile = loadEnvFile;
  }
}

function waitForServer(backend) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("Tiempo de arranque de QA agotado.")),
    30_000,
  );
  return Promise.race([
    once(backend, "message", { signal: controller.signal }).then(([message]) => message.url),
    once(backend, "exit", { signal: controller.signal }).then(([code]) => {
      throw new Error(`El servidor de QA terminó antes de escuchar (${code}).`);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    controller.abort();
  });
}

async function run(args) {
  const data = await mkdtemp(join(tmpdir(), "vecinos-e2e-"));
  const osEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LANG)$/i.test(key),
    ),
  );
  let backend, browserTests;
  let interrupted = false;
  const cancel = () => {
    interrupted = true;
    browserTests?.kill();
    backend?.kill();
  };
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    backend = fork(script, ["--serve"], {
      execArgv: [],
      env: {
        ...osEnv,
        HOST: "127.0.0.1",
        PORT: "0",
        NODE_ENV: "development",
        APP_DEMO_DATA: "true",
        APP_DEMO_PROFILES: "true",
        APP_DATA_DIR: data,
        APP_UPLOADS_DIR: join(data, "uploads"),
        // Las pruebas no deben abrir conexiones SMTP reales; la cola queda
        // pendiente para que la UI muestre el estado de la invitación.
        APP_INVITATIONS_MAIL_MANUAL: "1",
      },
    });
    const baseURL = await waitForServer(backend);
    if (interrupted) return 130;
    browserTests = spawn(
      process.execPath,
      [require.resolve("@playwright/test/cli"), "test", "--config", config, ...args],
      { stdio: "inherit", env: { ...process.env, QA_BASE_URL: baseURL, QA_DATA_DIR: data } },
    );
    const [exitCode] = await once(browserTests, "exit");
    return interrupted ? 130 : (exitCode ?? 1);
  } finally {
    try {
      if (backend?.pid && backend.exitCode === null && backend.signalCode === null) {
        const closed = once(backend, "exit");
        backend.kill();
        await closed;
      }
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

if (process.argv[2] === "--serve") await serve();
else process.exitCode = await run(process.argv.slice(2));
