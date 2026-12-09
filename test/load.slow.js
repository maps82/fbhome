// Load test: slow FRITZ!Box (timings measured on a real 7530), two worker instances,
// Google-style burst when quickly adjusting in the app.
//   npm run test:load
//
// The simulated box handles requests one at a time (like the real one); Google gives up after
// GOOGLE_TIMEOUT_MS. The test runs twice: "old" (no cache, no AIN, no KV)
// and "new". "new" is expected to run without timeouts.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GOOGLE_TIMEOUT_MS = 6000;
const LAT = { challenge: 1200, login: 2500, check: 800, list: 2500, set: 1000 }; // ms
const USER = "smarthome";
const PASSWORD = "geheim";
const REDIRECT = "https://oauth-redirect.googleusercontent.com/r/fbhome-load";

// ---------- slow box ----------

function slowBox(port) {
  const state = { sessions: new Set(), stats: { login: 0, list: 0, set: 0, check: 0, forbidden: 0 } };
  const devs = [
    { id: 18, ain: "09995 0769833", name: "Schlafzimmer", tsoll: 31, c: 170 },
    { id: 16, ain: "09995 0189657", name: "Heizung links", tsoll: 253, c: 200 },
  ];
  let queue = Promise.resolve(); // the box handles one request after another
  const serial = (ms, fn) => (queue = queue.then(() => new Promise((r) => setTimeout(r, ms))).then(fn));
  const challenge = "1234567z";
  const expected = `${challenge}-${crypto.createHash("md5").update(Buffer.from(`${challenge}-${PASSWORD}`, "utf16le")).digest("hex")}`;
  const xml = () =>
    `<devicelist>${devs
      .map(
        (d) => `<device identifier="${d.ain}" id="${d.id}" productname="FRITZ!DECT 301"><present>1</present><name>${d.name}</name>` +
          `<temperature><celsius>${d.c}</celsius></temperature><hkr><tsoll>${d.tsoll}</tsoll><komfort>42</komfort><absenk>32</absenk></hkr></device>`,
      )
      .join("")}</devicelist>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (url.pathname === "/login_sid.lua") {
        const sidParam = url.searchParams.get("sid");
        const ms = req.method === "POST" ? LAT.login : sidParam ? LAT.check : LAT.challenge;
        serial(ms, () => {
          let sid = "0000000000000000";
          if (req.method === "POST") {
            state.stats.login++;
            const p = new URLSearchParams(body);
            if (p.get("username") === USER && p.get("response") === expected) {
              sid = crypto.randomBytes(8).toString("hex");
              state.sessions.add(sid);
            }
          } else if (sidParam) {
            state.stats.check++;
            if (state.sessions.has(sidParam)) sid = sidParam;
          }
          res.end(`<SessionInfo><SID>${sid}</SID><Challenge>${challenge}</Challenge><BlockTime>0</BlockTime></SessionInfo>`);
        });
        return;
      }
      const cmd = url.searchParams.get("switchcmd");
      serial(cmd === "getdevicelistinfos" ? LAT.list : LAT.set, () => {
        if (!state.sessions.has(url.searchParams.get("sid"))) {
          state.stats.forbidden++;
          state.sessions.clear();
          res.statusCode = 403;
          return res.end();
        }
        if (cmd === "getdevicelistinfos") {
          state.stats.list++;
          return res.end(xml());
        }
        state.stats.set++;
        const d = devs.find((x) => x.ain === url.searchParams.get("ain"));
        if (d) d.tsoll = Number(url.searchParams.get("param"));
        res.end("ok\n");
      });
    });
  });
  server.listen(port, "127.0.0.1");
  state.devs = devs;
  return { state, server };
}

// ---------- Worker ----------

const procs = [];
const dirs = [];
after(() => {
  for (const p of procs) p.kill();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function startWorker(port, boxPort, vars, persistDir) {
  const env = {
    FRITZ_URL: `http://127.0.0.1:${boxPort}`,
    FRITZ_USER: USER,
    FRITZ_PASSWORD: PASSWORD,
    FRITZ_LEGACY_LOGIN: "1",
    GOOGLE_CLIENT_ID: "client",
    GOOGLE_CLIENT_SECRET: "secret",
    TOKEN_SECRET: "token-secret",
    LINK_PASSWORD: "link",
    ...vars,
  };
  const args = ["wrangler", "dev", "-c", "test/wrangler.load.toml", "--port", String(port), "--ip", "127.0.0.1",
    "--inspector-port", String(port + 1000), "--persist-to", persistDir, "--log-level", "warn",
    ...Object.entries(env).flatMap(([k, v]) => ["--var", `${k}:${v}`])];
  const p = spawn("npx", args, { stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  procs.push(p);
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return `http://127.0.0.1:${port}`;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Worker on port ${port} does not start`);
}

async function accessToken(base) {
  const res = await fetch(`${base}/auth`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: "client", redirect_uri: REDIRECT, state: "s", password: "link" }),
  });
  const code = new URL(res.headers.get("location")).searchParams.get("code");
  const tok = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: "client", client_secret: "secret" }),
  });
  return (await tok.json()).access_token;
}

/** One Google request with a time limit; returns duration and whether Google would have aborted it. */
async function google(base, token, intent, payload) {
  const started = Date.now();
  try {
    const res = await fetch(`${base}/smarthome`, {
      method: "POST",
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), inputs: [{ intent, payload }] }),
    });
    const body = await res.json();
    const failed = JSON.stringify(body).includes('"ERROR"') || JSON.stringify(body).includes("errorCode");
    return { intent, ms: Date.now() - started, ok: res.ok && !failed };
  } catch {
    return { intent, ms: Date.now() - started, ok: false, timeout: true };
  }
}

/**
 * Burst like rapidly tapping +/− in the Google Home app: one EXECUTE every 700 ms,
 * plus one QUERY every 2 s. Requests alternate between two worker instances.
 */
async function burst(bases, token, { withAin }) {
  const dev = { id: "099950769833", ...(withAin && { customData: { ain: "09995 0769833" } }) };
  const jobs = [];
  let n = 0;
  for (let i = 0; i < 8; i++) {
    const base = bases[n++ % bases.length];
    jobs.push(
      new Promise((r) => setTimeout(r, i * 700)).then(() =>
        google(base, token, "action.devices.EXECUTE", {
          commands: [{ devices: [dev], execution: [{ command: "action.devices.commands.ThermostatTemperatureSetpoint", params: { thermostatTemperatureSetpoint: 18 + i * 0.5 } }] }],
        }),
      ),
    );
    if (i % 3 === 0) {
      const qbase = bases[n++ % bases.length];
      jobs.push(
        new Promise((r) => setTimeout(r, i * 700 + 300)).then(() =>
          google(qbase, token, "action.devices.QUERY", { devices: [dev] }),
        ),
      );
    }
  }
  return Promise.all(jobs);
}

function report(label, results, stats) {
  const bad = results.filter((r) => !r.ok);
  const max = Math.max(...results.map((r) => r.ms));
  console.log(
    `${label}: ${results.length - bad.length}/${results.length} successful, ${bad.length} timeouts/errors, ` +
      `longest response ${(max / 1000).toFixed(1)} s – box: ${stats.login} logins, ${stats.list} device lists, ` +
      `${stats.set} commands, ${stats.check} session checks, ${stats.forbidden} rejections`,
  );
  for (const r of results) console.log(`   ${r.intent.padEnd(23)} ${(r.ms / 1000).toFixed(1).padStart(5)} s ${r.ok ? "ok" : r.timeout ? "TIMED OUT" : "ERROR"}`);
  return bad.length;
}

let lastTsoll = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("old: device list on every request, no AIN, each instance its own session", { timeout: 180_000 }, async () => {
  const box = slowBox(8900);
  // Two separate local workers = two instances with their own session (as previously in production)
  const vars = { LIST_CACHE_MS: "0", STALE_LIST_MS: "0", BUDGET_MS: "60000" };
  const persist = [mkdtempSync(join(tmpdir(), "fbhome-load-")), mkdtempSync(join(tmpdir(), "fbhome-load-"))];
  dirs.push(...persist);
  const bases = [await startWorker(8901, 8900, vars, persist[0]), await startWorker(8902, 8900, vars, persist[1])];
  const token = await accessToken(bases[0]);
  const bad = report("old", await burst(bases, token, { withAin: false }), box.state.stats);
  box.server.close();
  assert.ok(bad > 0, "the old flow should show timeouts under this load");
});

test("new: one Durable Object, cache, commands with AIN, time budget", { timeout: 180_000 }, async () => {
  const box = slowBox(8910);
  const persist = mkdtempSync(join(tmpdir(), "fbhome-load-"));
  dirs.push(persist);
  const base = await startWorker(8911, 8910, {}, persist);
  const token = await accessToken(base);

  // As after linking: Google fetches the devices once (SYNC), then the list is known
  const warm = await fetch(`${base}/smarthome`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "sync", inputs: [{ intent: "action.devices.SYNC" }] }),
  });
  assert.equal(warm.status, 200);
  await sleep(15_000); // list is then "old" (older than LIST_MAX_AGE_MS), session still valid
  for (const k of Object.keys(box.state.stats)) box.state.stats[k] = 0;

  const results = await burst([base], token, { withAin: true });
  await sleep(8000); // wait for background work (sending, refreshing the list)
  const bad = report("new", results, box.state.stats);
  const sent = box.state.stats.set;
  lastTsoll = box.state.devs[0].tsoll;
  box.server.close();
  assert.equal(bad, 0, "with the optimizations, Google must not abort anything");
  assert.equal(box.state.stats.forbidden, 0);
  assert.ok(sent < 8, `rapid taps are merged (${sent} instead of 8 commands to the box)`);
});

test("new: last tapped value arrives", { timeout: 60_000 }, async () => {
  // The box state from the previous test is gone; a look at the burst result is enough here:
  // checked via the box in the previous test, see lastTsoll
  assert.equal(lastTsoll, 43, "21.5 °C (last value of the burst)");
});
