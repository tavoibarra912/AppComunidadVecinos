import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyProduction } from "../verify-production.mjs";

const release = "a".repeat(40);
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const wait = async () => {};

test("verify frontend: valida sus estáticos sin consultar el HTML ni la API", async () => {
  const requested = [];
  await verifyProduction({
    url: "https://example.test",
    release,
    scope: "frontend",
    wait,
    fetchImpl: async (url) => {
      requested.push(url.pathname);
      if (url.pathname === "/release.json") return response({ release });
      if (url.pathname === "/js/main.js")
        return new Response("import './api.js';", {
          headers: { "Content-Type": "application/javascript" },
        });
      throw new Error("El backend no está disponible");
    },
  });
  assert.deepEqual(requested, ["/release.json", "/js/main.js"]);
});

test("verify frontend: rechaza una publicación antigua o un login en lugar del JavaScript", async () => {
  for (const scenario of ["old", "login"]) {
    await assert.rejects(
      verifyProduction({
        url: "https://example.test",
        release,
        scope: "frontend",
        wait,
        attempts: 1,
        fetchImpl: async (url) =>
          url.pathname === "/release.json"
            ? response({ release: scenario === "old" ? "b".repeat(40) : release })
            : new Response("Login", { headers: { "Content-Type": "text/html" } }),
      }),
      /commit esperado|JavaScript público inaccesible/,
    );
  }
});

test("verify: exige API, HTML y estáticos públicos del mismo commit", async () => {
  const replies = [
    response({ status: "ok", app: "app-comunidad-vecinos", release }),
    new Response('<script src="js/main.js?v=3"></script>'),
    response({ release }),
  ];
  await verifyProduction({
    url: "https://example.test",
    release,
    wait,
    fetchImpl: async () => replies.shift(),
  });
  assert.equal(replies.length, 0);
});

test("verify: rechaza protección por login y versiones descoordinadas", async () => {
  for (const scenario of ["401", "backend", "html", "static"]) {
    const replies = [
      response(
        {
          status: "ok",
          app: "app-comunidad-vecinos",
          release: scenario === "backend" ? "b".repeat(40) : release,
        },
        scenario === "401" ? 401 : 200,
      ),
      new Response(scenario === "html" ? "Login" : '<script src="js/main.js"></script>'),
      response({ release: "b".repeat(40) }),
    ];
    await assert.rejects(
      verifyProduction({
        url: "https://example.test",
        release,
        wait,
        attempts: 1,
        fetchImpl: async () => replies.shift(),
      }),
      /HTTP 401|commit esperado|HTML.*inaccesible/,
    );
  }
});
