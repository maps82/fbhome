// End-to-end test: starts a simulated FRITZ!Box and the worker (wrangler dev),
// runs through Google account linking and sends SYNC/QUERY/EXECUTE.
//   npm test

import { test, before, after } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";

const BOX_PORT = 8798;
// Service account for Report State: key pair only for the test; the test box simulates the Google endpoints
const SA_KEYS = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SERVICE_ACCOUNT = {
  type: "service_account",
  client_email: "fbhome@fbhome-test.iam.gserviceaccount.com",
  private_key_id: "test-key",
  private_key: SA_KEYS.privateKey.export({ type: "pkcs8", format: "pem" }),
  token_uri: `http://127.0.0.1:${BOX_PORT}/oauth2/token`,
};
const WORKER_PORT = 8799;
const W = `http://127.0.0.1:${WORKER_PORT}`;
const ENV = {
  FRITZ_URL: `http://127.0.0.1:${BOX_PORT}`,
  FRITZ_USER: "smarthome",
  FRITZ_PASSWORD: "geheim-äöü",
  GOOGLE_CLIENT_ID: "google-client",
  GOOGLE_CLIENT_SECRET: "google-secret",
  TOKEN_SECRET: "token-secret-for-tests",
  LINK_PASSWORD: "link-pass",
  GOOGLE_PROJECT_ID: "fbhome-test",
  TEMP_SENSORS: "Wohnzimmer=Smart Control Wohnzimmer",
  LIST_CACHE_MS: "0", // most tests change the box directly and need fresh data
  STALE_LIST_MS: "0",
  GOOGLE_SERVICE_ACCOUNT: JSON.stringify(SERVICE_ACCOUNT),
  HOMEGRAPH_URL: `http://127.0.0.1:${BOX_PORT}`,
  // FRITZ_LEGACY_LOGIN=1 npm test  → tests the old MD5 login
  ...(process.env.FRITZ_LEGACY_LOGIN ? { FRITZ_LEGACY_LOGIN: process.env.FRITZ_LEGACY_LOGIN } : {}),
};
const REDIRECT = "https://oauth-redirect.googleusercontent.com/r/fbhome-test";
const nextYear = new Date().getUTCFullYear() + 1;
const winterSwitch = Date.UTC(nextYear, 0, 15, 17, 30) / 1000;
const summerSwitch = Date.UTC(nextYear, 6, 15, 17, 30) / 1000;

// ---------- simulated FRITZ!Box ----------

// What fbhome reported to Google (Report State)
const google = { tokens: 0, reports: [], badJwt: 0, syncRequests: [] };

function verifyJwt(jwt) {
  const [h, c, sig] = jwt.split(".");
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${c}`), SA_KEYS.publicKey, Buffer.from(sig, "base64url"));
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  return ok && claims.iss === SERVICE_ACCOUNT.client_email && claims.scope === "https://www.googleapis.com/auth/homegraph" &&
    claims.aud === SERVICE_ACCOUNT.token_uri && claims.exp > Date.now() / 1000;
}

const box = {
  // Like the real box: several valid sessions; a request with an invalid SID closes ALL of them
  sessions: new Set(),
  forbidden: 0, // how often the worker sent an invalid SID to homeautoswitch.lua
  salt1: "aa11bb22cc33dd44",
  salt2: "ee55ff6677889900",
  devices: [
    { id: 11, ain: "09995 0000001", name: "Schlafzimmer", present: 1, tsoll: 36, celsius: 195, nextSwitch: winterSwitch, nextSwitchSetpoint: 43 },
    { id: 12, ain: "09995 0000002", name: "Bad &amp; WC", present: 1, tsoll: 253, celsius: 210, nextSwitch: winterSwitch, nextSwitchSetpoint: 255 },
    { id: 13, ain: "09995 0000003", name: "Küche", present: 0, tsoll: 40, celsius: 0 },
    { id: 16, ain: "09995 0000016", name: "Wohnzimmer links", present: 1, tsoll: 40, celsius: 200, nextSwitch: summerSwitch, nextSwitchSetpoint: 254 },
    { id: 17, ain: "09995 0000017", name: "Wohnzimmer rechts", present: 1, tsoll: 40, celsius: 211 },
  ],
  // Group "Wohnzimmer" made of the two Wohnzimmer thermostats (without its own temperature, like on the FRITZ!Box)
  groups: [{ id: 900, ain: "grp303E4F-3F9EA4F2C", name: "Wohnzimmer", present: 1, tsoll: 40, members: "16,17" }],
  setCalls: [],
};

function expectedResponse(challenge) {
  if (challenge.startsWith("2$")) {
    const [, i1, s1, i2, s2] = challenge.split("$");
    const h1 = crypto.pbkdf2Sync(ENV.FRITZ_PASSWORD, Buffer.from(s1, "hex"), +i1, 32, "sha256");
    const h2 = crypto.pbkdf2Sync(h1, Buffer.from(s2, "hex"), +i2, 32, "sha256");
    return `${s2}$${h2.toString("hex")}`;
  }
  const md5 = crypto.createHash("md5").update(Buffer.from(`${challenge}-${ENV.FRITZ_PASSWORD}`, "utf16le"));
  return `${challenge}-${md5.digest("hex")}`;
}

function deviceListXml() {
  const devs = box.devices
    .map(
      (d) => `<device identifier="${d.ain}" id="${d.id}" functionbitmask="320" fwversion="05.16" manufacturer="AVM" productname="FRITZ!DECT 301">
<present>${d.present}</present><txbusy>0</txbusy><name>${d.name}</name><battery>80</battery><batterylow>0</batterylow>
<temperature><celsius>${d.celsius}</celsius><offset>0</offset></temperature>
<hkr><tist>${Math.round(d.celsius / 5)}</tist><tsoll>${d.tsoll}</tsoll><absenk>32</absenk><komfort>42</komfort><lock>0</lock><devicelock>0</devicelock><errorcode>0</errorcode><windowopenactiv>0</windowopenactiv><boostactive>${d.boost ? 1 : 0}</boostactive><boostactiveendtime>${d.boost || 0}</boostactiveendtime><batterylow>0</batterylow><battery>80</battery><summeractive>0</summeractive><holidayactive>0</holidayactive>
${d.present ? `<nextchange><endperiod>${d.nextSwitch ?? 0}</endperiod><tchange>${d.nextSwitchSetpoint ?? 255}</tchange></nextchange>` : ""}</hkr>
</device>`,
    )
    .join("");
  const plug = `<device identifier="11657 0000009" id="20" functionbitmask="35712" fwversion="04.25" manufacturer="AVM" productname="FRITZ!DECT 200"><present>1</present><name>Steckdose</name><switch><state>1</state></switch></device>`;
  const groups = box.groups
    .map(
      (g) => `<group identifier="${g.ain}" id="${g.id}" functionbitmask="4160" fwversion="1.0" manufacturer="AVM" productname="">
<present>${g.present}</present><txbusy>0</txbusy><name>${g.name}</name>
<hkr><tsoll>${g.tsoll}</tsoll><absenk>32</absenk><komfort>42</komfort><lock>0</lock><devicelock>0</devicelock><errorcode>0</errorcode><windowopenactiv>0</windowopenactiv><boostactive>${g.boost ? 1 : 0}</boostactive><summeractive>0</summeractive><holidayactive>0</holidayactive>
<nextchange><endperiod>${summerSwitch}</endperiod><tchange>253</tchange></nextchange></hkr>
<groupinfo><masterdeviceid>0</masterdeviceid><members>${g.members}</members></groupinfo></group>`,
    )
    .join("");
  // FRITZ!Smart Control 440 as temperature sensor for the Wohnzimmer
  const control = `<device identifier="09995 0000440" id="30" functionbitmask="1048864" fwversion="05.10" manufacturer="AVM" productname="FRITZ!Smart Control 440"><present>1</present><name>Smart Control Wohnzimmer</name><battery>90</battery><batterylow>0</batterylow><temperature><celsius>225</celsius><offset>0</offset></temperature><humidity><rel_humidity>45</rel_humidity></humidity><button identifier="09995 0000440-1" id="5000"><name>Smart Control Wohnzimmer: Oben rechts</name><lastpressedtimestamp></lastpressedtimestamp></button></device>`;
  return `<devicelist version="1">${devs}${plug}${control}${groups}</devicelist>`;
}

function startBox() {
  const v2Challenge = `2$1000$${box.salt1}$100$${box.salt2}`;
  const md5Challenge = "1234567z";
  return http
    .createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/login_sid.lua") {
        const challenge = url.searchParams.get("version") === "2" ? v2Challenge : md5Challenge;
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          let sid = "0000000000000000";
          const check = url.searchParams.get("sid");
          if (req.method === "GET" && check && box.sessions.has(check)) sid = check; // SID still valid
          if (req.method === "POST") {
            const p = new URLSearchParams(body);
            if (p.get("username") === ENV.FRITZ_USER && p.get("response") === expectedResponse(challenge)) {
              sid = crypto.randomBytes(8).toString("hex");
              box.sessions.add(sid);
            }
          }
          res.end(`<?xml version="1.0"?><SessionInfo><SID>${sid}</SID><Challenge>${challenge}</Challenge><BlockTime>0</BlockTime></SessionInfo>`);
        });
        return;
      }
      if (["/oauth2/token", "/v1/devices:reportStateAndNotification", "/v1/devices:requestSync"].includes(url.pathname)) {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          if (url.pathname === "/oauth2/token") {
            const p = new URLSearchParams(body);
            if (p.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer" || !verifyJwt(p.get("assertion"))) {
              google.badJwt++;
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid_grant" }));
            }
            google.tokens++;
            return res.end(JSON.stringify({ access_token: "google-access-token", expires_in: 3600 }));
          }
          if (req.headers.authorization !== "Bearer google-access-token") {
            res.statusCode = 401;
            return res.end("{}");
          }
          if (url.pathname === "/v1/devices:requestSync") {
            google.syncRequests.push(JSON.parse(body));
            return res.end("{}");
          }
          google.reports.push(JSON.parse(body));
          res.end("{}");
        });
        return;
      }
      if (url.pathname === "/webservices/homeautoswitch.lua") {
        if (!box.sessions.has(url.searchParams.get("sid"))) {
          box.forbidden++;
          box.sessions.clear();
          res.statusCode = 403;
          return res.end("Forbidden");
        }
        const cmd = url.searchParams.get("switchcmd");
        if (cmd === "getdevicelistinfos") return res.end(deviceListXml());
        if (cmd === "sethkrtsoll") {
          const ain = url.searchParams.get("ain");
          const param = Number(url.searchParams.get("param"));
          box.setCalls.push({ ain, param });
          const d = [...box.devices, ...box.groups].find((x) => x.ain === ain);
          if (d) d.tsoll = param;
          return res.end(`${param}\n`);
        }
      }
      res.statusCode = 400;
      res.end();
    })
    .listen(BOX_PORT, "127.0.0.1");
}

// ---------- Worker ----------

let boxServer, worker;

before(async () => {
  boxServer = startBox();
  const vars = Object.entries(ENV).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  worker = spawn(
    "npx",
    ["wrangler", "dev", "--port", String(WORKER_PORT), "--ip", "127.0.0.1", "--log-level", "warn",
     "--persist-to", mkdtempSync(join(tmpdir(), "fbhome-e2e-")), "--test-scheduled", ...vars],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
  let log = "";
  worker.stdout.on("data", (d) => (log += d));
  worker.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${W}/`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev does not start:\n${log}`);
});

after(() => {
  worker?.kill();
  boxServer?.close();
});

// ---------- Helpers ----------

async function linkAccount() {
  const authUrl = `${W}/auth?client_id=${ENV.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT)}&state=xyz&response_type=code`;
  const page = await fetch(authUrl);
  assert.equal(page.status, 200);
  const res = await fetch(`${W}/auth`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: ENV.GOOGLE_CLIENT_ID, redirect_uri: REDIRECT, state: "xyz", password: ENV.LINK_PASSWORD }),
  });
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get("state"), "xyz");

  const tok = await fetch(`${W}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: loc.searchParams.get("code"),
      redirect_uri: REDIRECT,
      client_id: ENV.GOOGLE_CLIENT_ID,
      client_secret: ENV.GOOGLE_CLIENT_SECRET,
    }),
  });
  assert.equal(tok.status, 200);
  return tok.json();
}

async function smarthome(token, intent, payload) {
  const res = await fetch(`${W}/smarthome`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "r1", inputs: [{ intent, payload }] }),
  });
  return { status: res.status, body: await res.json() };
}

// ---------- Tests ----------

test("account linking with wrong password fails", async () => {
  const res = await fetch(`${W}/auth`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: ENV.GOOGLE_CLIENT_ID, redirect_uri: REDIRECT, password: "falsch" }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Wrong password/);
});

test("foreign redirect_uri is rejected", async () => {
  const res = await fetch(`${W}/auth?client_id=${ENV.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent("https://evil.example/r/x")}`);
  assert.equal(res.status, 400);
});

test("fulfillment without token is rejected", async () => {
  const { status } = await smarthome("kaputt", "action.devices.SYNC");
  assert.equal(status, 401);
});

test("wrong client_secret is rejected", async () => {
  const res = await fetch(`${W}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x", client_id: ENV.GOOGLE_CLIENT_ID, client_secret: "nope" }),
  });
  assert.equal(res.status, 401);
});

test("complete flow: link, SYNC, QUERY, EXECUTE, refresh", async () => {
  const tokens = await linkAccount();
  assert.ok(tokens.access_token && tokens.refresh_token);

  // SYNC: only thermostats, no smart plug
  const sync = await smarthome(tokens.access_token, "action.devices.SYNC");
  assert.equal(sync.status, 200);
  const devices = sync.body.payload.devices;
  // Wohnzimmer thermostats are in the group and get hidden, the group appears as one device
  assert.deepEqual(devices.map((d) => d.name.name), ["Schlafzimmer", "Bad & WC", "Küche", "Wohnzimmer"]);
  assert.equal(devices[3].id, "grp303E4F-3F9EA4F2C");
  assert.equal(devices[3].type, "action.devices.types.THERMOSTAT");
  assert.equal(devices[0].id, "099950000001");
  assert.equal(devices[0].type, "action.devices.types.THERMOSTAT");

  // QUERY
  const q = await smarthome(tokens.access_token, "action.devices.QUERY", {
    devices: [{ id: "099950000001" }, { id: "099950000002" }, { id: "099950000003" }],
  });
  const st = q.body.payload.devices;
  assert.deepEqual(st["099950000001"], {
    online: true,
    status: "SUCCESS",
    thermostatMode: "heat",
    thermostatTemperatureSetpoint: 18,
    thermostatTemperatureAmbient: 19.5,
    descriptiveCapacityRemaining: "HIGH",
    capacityRemaining: [{ rawValue: 80, unit: "PERCENTAGE" }],
  });
  assert.equal(st["099950000002"].thermostatMode, "off");
  assert.equal(st["099950000003"].status, "OFFLINE");

  // Group: setpoint of the group, room temperature from the Smart Control 440 (22.5 °C instead of the average 20.6 °C)
  const qg = await smarthome(tokens.access_token, "action.devices.QUERY", { devices: [{ id: "grp303E4F-3F9EA4F2C" }] });
  assert.deepEqual(qg.body.payload.devices["grp303E4F-3F9EA4F2C"], {
    online: true,
    status: "SUCCESS",
    thermostatMode: "heat",
    thermostatTemperatureSetpoint: 20,
    thermostatTemperatureAmbient: 22.5,
    // Group: battery of the weakest thermostat
    descriptiveCapacityRemaining: "HIGH",
    capacityRemaining: [{ rawValue: 80, unit: "PERCENTAGE" }],
  });

  // "Set the living room heating to 21.5 degrees": one command to the group
  box.setCalls.length = 0;
  await smarthome(tokens.access_token, "action.devices.EXECUTE", {
    commands: [{ devices: [{ id: "grp303E4F-3F9EA4F2C" }], execution: [{ command: "action.devices.commands.ThermostatTemperatureSetpoint", params: { thermostatTemperatureSetpoint: 21.5 } }] }],
  });
  assert.deepEqual(box.setCalls, [{ ain: "grp303E4F-3F9EA4F2C", param: 43 }]);

  // EXECUTE: "Set the bedroom heating to 21.5 degrees"
  box.setCalls.length = 0;
  const ex = await smarthome(tokens.access_token, "action.devices.EXECUTE", {
    commands: [
      {
        devices: [{ id: "099950000001" }],
        execution: [{ command: "action.devices.commands.ThermostatTemperatureSetpoint", params: { thermostatTemperatureSetpoint: 21.5 } }],
      },
    ],
  });
  assert.deepEqual(box.setCalls, [{ ain: "09995 0000001", param: 43 }]);
  assert.equal(ex.body.payload.commands[0].status, "SUCCESS");
  assert.equal(ex.body.payload.commands[0].states.thermostatTemperatureSetpoint, 21.5);

  // "2 degrees warmer", "turn off bathroom" or "turn on bathroom" (→ comfort 21 °C), limit 30 °C → 28 °C
  box.setCalls.length = 0;
  await smarthome(tokens.access_token, "action.devices.EXECUTE", {
    commands: [
      { devices: [{ id: "099950000001" }], execution: [{ command: "action.devices.commands.TemperatureRelative", params: { thermostatTemperatureRelativeDegree: 2 } }] },
      { devices: [{ id: "099950000002" }], execution: [{ command: "action.devices.commands.ThermostatSetMode", params: { thermostatMode: "heat" } }] },
    ],
  });
  assert.deepEqual(box.setCalls, [
    { ain: "09995 0000001", param: 47 },
    { ain: "09995 0000002", param: 42 },
  ]);
  box.setCalls.length = 0;
  await smarthome(tokens.access_token, "action.devices.EXECUTE", {
    commands: [
      { devices: [{ id: "099950000001" }], execution: [{ command: "action.devices.commands.ThermostatTemperatureSetpoint", params: { thermostatTemperatureSetpoint: 30 } }] },
      { devices: [{ id: "099950000002" }], execution: [{ command: "action.devices.commands.ThermostatSetMode", params: { thermostatMode: "off" } }] },
    ],
  });
  assert.deepEqual(box.setCalls, [
    { ain: "09995 0000001", param: 56 },
    { ain: "09995 0000002", param: 253 },
  ]);

  // Offline device
  const off = await smarthome(tokens.access_token, "action.devices.EXECUTE", {
    commands: [{ devices: [{ id: "099950000003" }], execution: [{ command: "action.devices.commands.ThermostatTemperatureSetpoint", params: { thermostatTemperatureSetpoint: 20 } }] }],
  });
  assert.equal(off.body.payload.commands[0].status, "OFFLINE");

  // Box ends all sessions (e.g. reboot): a session that was just used successfully is
  // reused without checking (saves time), which costs exactly one rejection, then a new login and success
  for (let i = 0; i < 2; i++) {
    box.sessions.clear();
    box.forbidden = 0;
    const again = await smarthome(tokens.access_token, "action.devices.QUERY", { devices: [{ id: "099950000001" }] });
    assert.equal(again.body.payload.devices["099950000001"].status, "SUCCESS");
    assert.equal(box.forbidden, 1);
  }

  // Many requests at once: not a single one is rejected by the box
  box.forbidden = 0;
  const parallel = await Promise.all(
    Array.from({ length: 8 }, () =>
      smarthome(tokens.access_token, "action.devices.QUERY", { devices: [{ id: "099950000001" }] }),
    ),
  );
  for (const p of parallel) assert.equal(p.body.payload.devices["099950000001"].status, "SUCCESS");
  assert.equal(box.forbidden, 0, "Worker sent an invalid SID to the box");

  // Refresh token
  const refreshed = await fetch(`${W}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: ENV.GOOGLE_CLIENT_ID, client_secret: ENV.GOOGLE_CLIENT_SECRET }),
  });
  const r = await refreshed.json();
  assert.ok(r.access_token);
  assert.equal((await smarthome(r.access_token, "action.devices.SYNC")).status, 200);
});

test("battery and modes", async () => {
  const { access_token: token } = await linkAccount();
  const sync = await smarthome(token, "action.devices.SYNC");
  const bed = sync.body.payload.devices.find((d) => d.id === "099950000001");
  assert.deepEqual(bed.traits, [
    "action.devices.traits.TemperatureSetting",
    "action.devices.traits.EnergyStorage",
  ]);
  assert.deepEqual(bed.attributes.availableThermostatModes, ["off", "heat", "on"]);
  assert.equal(bed.attributes.availableToggles, undefined);
  assert.equal(bed.attributes.queryOnlyEnergyStorage, true);
  assert.ok(bed.customData.ain);
});

/** Waits until a report to Google containing the device arrives and returns its reported state. */
async function reportedState(id, from) {
  for (let i = 0; i < 50; i++) {
    const r = google.reports.slice(from).findLast((x) => x.payload.devices.states[id]);
    if (r) return r.payload.devices.states[id];
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

test("Report State: after commands and scheduled, only changes", async () => {
  const { access_token: token } = await linkAccount();
  const sync = await smarthome(token, "action.devices.SYNC");
  const bed = sync.body.payload.devices.find((d) => d.id === "099950000001");
  assert.equal(bed.willReportState, true);
  const ain = bed.customData.ain;

  // Command → Google gets the new state reported
  let from = google.reports.length;
  await smarthome(token, "action.devices.EXECUTE", {
    commands: [{ devices: [{ id: bed.id, customData: { ain } }], execution: [{ command: "action.devices.commands.ThermostatSetMode", params: { thermostatMode: "off" } }] }],
  });
  let st = await reportedState(bed.id, from);
  assert.equal(st?.thermostatMode, "off");
  assert.equal(google.badJwt, 0);
  assert.ok(google.tokens >= 1);

  // Scheduled: value is changed on the thermostat → report with new setpoint
  box.devices.find((d) => d.ain === ain).tsoll = 44; // 22 °C
  from = google.reports.length;
  assert.equal((await fetch(`${W}/__scheduled?cron=*/5+*+*+*+*`)).status, 200);
  st = await reportedState(bed.id, from);
  assert.equal(st?.thermostatMode, "heat");
  assert.equal(st?.thermostatTemperatureSetpoint, 22);

  // On the first cron run fbhome triggers a sync once by itself, not afterwards
  assert.deepEqual(google.syncRequests, [{ agentUserId: "fbhome-user", async: true }]);

  // Nothing changed → no further report for this device
  from = google.reports.length;
  await fetch(`${W}/__scheduled?cron=*/5+*+*+*+*`);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(google.reports.slice(from).filter((x) => x.payload.devices.states[bed.id]).length, 0);

  assert.equal(google.syncRequests.length, 1);
  // One token is enough for many reports
  assert.equal(google.tokens, 1);

  // After DISCONNECT fbhome reports nothing anymore
  await smarthome(token, "action.devices.DISCONNECT");
  box.devices.find((d) => d.ain === ain).tsoll = 40;
  from = google.reports.length;
  await fetch(`${W}/__scheduled?cron=*/5+*+*+*+*`);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(google.reports.length, from);
  await smarthome(token, "action.devices.SYNC"); // linked again for the following tests
});

test("check page shows the thermostats and their next switching times", async () => {
  const res = await fetch(`${W}/check`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: ENV.LINK_PASSWORD }),
  });
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.match(text, /found 5 thermostats and 1 group/);
  assert.match(text, /Part of “Wohnzimmer”/);
  assert.match(text, /Temperature from “Smart Control Wohnzimmer”/);
  assert.match(text, /09995 0000440/);
  assert.match(text, /Room temperature for/);
  assert.doesNotMatch(text, /can be assigned with/); // hint only without TEMP_SENSORS
  assert.match(text, /Bad &#38; WC/);
  const switches = [...text.matchAll(/class="chip next-switch">Next <time[^>]+>([^<]+)<\/time>(?: <strong>→ ([^<]+)<\/strong>)?<\/div>/g)];
  assert.equal(switches.length, 4);
  assert.match(switches[0][1], /15 Jan.*18:30/);
  assert.match(switches[2][1], /15 Jul.*19:30/);
  assert.deepEqual(switches.map((match) => match[2]), ["21.5 °C", undefined, "Off", "On"]);
});
