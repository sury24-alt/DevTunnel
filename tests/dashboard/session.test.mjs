// From the repo root after building apps/dashboard: node --test tests/dashboard/session.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const origin = "https://dashboard.example";
const credentials = JSON.stringify({ email: "test@example.org", password: "test-only" });

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function dashboard(t, settings) {
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, [".next/standalone/server.js"], {
    cwd: new URL("../../apps/dashboard/", import.meta.url),
    env: { HOSTNAME: "127.0.0.1", PORT: String(port), NEXT_TELEMETRY_DISABLED: "1", ...settings },
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(() => child.kill());
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    const response = await fetch(url + "/login").catch(() => null);
    if (response?.ok) return url;
    await delay(100);
  }
  assert.fail("dashboard did not start");
}

function signIn(url, body = credentials, from = origin) {
  return fetch(url + "/api/session", {
    method: "POST", body, headers: { origin: from, "content-type": "application/json" },
  });
}

test("Vercel preview pins its branch origin and reports an unset backend", async t => {
  const url = await dashboard(t, {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "dashboard.example",
    VERCEL_PROJECT_PRODUCTION_URL: "production.example",
  });
  assert.equal((await signIn(url, credentials, "https://production.example")).status, 403);
  const response = await signIn(url);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /DEVTUNNEL_API_URL/);
});

test("Vercel production rejects insecure API URLs and handles invalid settings", async t => {
  const hosted = { VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "dashboard.example" };
  const url = await dashboard(t, { ...hosted, DEVTUNNEL_API_URL: "http://127.0.0.1:8000" });
  assert.equal((await signIn(url)).status, 503);
  const invalid = await dashboard(t, { ...hosted, DEVTUNNEL_DASHBOARD_URL: "bad setting" });
  const response = await signIn(invalid);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /DEVTUNNEL_DASHBOARD_URL/);
});

test("session routes validate backend replies and keep tokens in cookies", async t => {
  const session = { access_token: "access", refresh_token: "refresh", expires_in: 3600 };
  const api = createServer((req, res) => {
    if (req.headers["x-devtunnel-dashboard-token"] !== "test-proxy-key") return res.writeHead(403).end();
    if (req.url === "/api/v1/auth/signup") return res.end('{"session":null}');
    if (req.url === "/api/v1/auth/login") return res.end(JSON.stringify(session));
    if (req.url === "/api/v1/me" && req.headers.authorization === "Bearer access") return res.end('{"id":"ok"}');
    res.writeHead(404).end();
  });
  const port = await listen(api);
  t.after(() => api.close());
  const url = await dashboard(t, {
    DEVTUNNEL_API_TOKEN: "test-proxy-key",
    DEVTUNNEL_DASHBOARD_URL: origin, DEVTUNNEL_API_URL: `http://127.0.0.1:${port}/api/v1/`,
  });
  assert.equal((await signIn(url, "{")).status, 400);
  assert.equal((await signIn(url, credentials, "https://other.example")).status, 403);
  const signup = await signIn(url, JSON.stringify({ ...JSON.parse(credentials), signup: true }));
  assert.deepEqual(await signup.json(), { confirm: true });
  const login = await signIn(url);
  assert.deepEqual(await login.json(), { confirm: false });
  const cookies = login.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  for (const cookie of cookies) {
    assert.match(cookie, /^__Host-devtunnel_/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Secure/i);
  }
  const cookie = cookies.map(value => value.split(";")[0]).join("; ");
  const me = await fetch(url + "/api/v1/me", { headers: { cookie } });
  assert.deepEqual(await me.json(), { id: "ok" });
  api.removeAllListeners("request");
  api.on("request", (_req, res) => res.writeHead(307, { location: "/login" }).end());
  const redirect = await signIn(url);
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.has("set-cookie"), false);
  api.removeAllListeners("request");
  api.on("request", (_req, res) => res.end("<html>Wrong upstream</html>"));
  for (const response of [
    await signIn(url),
    await signIn(url, JSON.stringify({ ...JSON.parse(credentials), signup: true })),
    await fetch(url + "/api/v1/me", { headers: { cookie: "__Host-devtunnel_refresh=refresh" } }),
  ]) {
    assert.equal(response.status, 502);
    assert.equal(response.headers.has("set-cookie"), false);
  }
});
