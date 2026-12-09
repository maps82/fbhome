// fbhome – control FRITZ!Box thermostats via Google Home.
//
// Endpoints:
//   GET  /            Health check
//   GET  /auth        OAuth authorization (Google account linking)
//   POST /token       OAuth token exchange
//   POST /smarthome   Google Smart Home fulfillment
//   GET  /check       Test page: does the worker reach the FRITZ!Box? (link password required)

import { FritzError, visibleThermostats } from "./fritz.js";

export { FritzBox } from "./box.js";
import { handleAuth, handleToken, isAuthorized, json, safeEqual } from "./oauth.js";
import { errorPage, homePage, overviewPage, passwordPage } from "./ui.js";

const REQUIRED = [
  "FRITZ_URL",
  "FRITZ_USER",
  "FRITZ_PASSWORD",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "TOKEN_SECRET",
  "LINK_PASSWORD",
];

export default {
  // Every 5 minutes (wrangler.toml, [triggers]): report changes on the box to Google (Report State)
  async scheduled(event, env, ctx) {
    if (!env.GOOGLE_SERVICE_ACCOUNT || REQUIRED.some((k) => !env[k])) return;
    ctx.waitUntil(
      box(env)
        .reportChanges()
        .catch((e) => console.warn(`Report State (scheduled): ${e.message}`)),
    );
  },

  async fetch(request, env) {
    const missing = REQUIRED.filter((k) => !env[k]);
    if (missing.length) {
      return new Response(`Configuration incomplete, missing: ${missing.join(", ")}`, { status: 500 });
    }

    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/") return homePage();
      if (pathname === "/auth" && ["GET", "POST"].includes(request.method)) return handleAuth(request, env);
      if (pathname === "/token" && request.method === "POST") return handleToken(request, env);
      if (pathname === "/smarthome" && request.method === "POST") return smartHome(request, env);
      if (pathname === "/check" && ["GET", "POST"].includes(request.method)) return check(request, env);
      return new Response("Not found", { status: 404 });
    } catch (e) {
      console.error(e);
      return new Response("Internal error", { status: 500 });
    }
  },
};

function box(env) {
  return env.BOX.get(env.BOX.idFromName("fritzbox"));
}

/** Summary for the log: what Google asked for and what fbhome answered (without tokens). */
function summary(body, result) {
  const state = (st) =>
    !st ? "" : [st.thermostatMode, st.thermostatTemperatureSetpoint !== undefined && `${st.thermostatTemperatureSetpoint} °C`].filter(Boolean).join(" ");
  try {
    const p = result.payload ?? {};
    if (p.devices && !Array.isArray(p.devices)) {
      return " – " + Object.entries(p.devices).map(([id, st]) => `${id}: ${st.status} ${state(st)}`.trim()).join(", ");
    }
    if (p.commands) {
      const asked = (body.inputs?.[0]?.payload?.commands ?? [])
        .flatMap((c) => c.execution ?? [])
        .map((ex) => `${ex.command.split(".").pop()} ${JSON.stringify(ex.params ?? {})}`)
        .join(", ");
      return ` – ${asked} → ` + p.commands.map((c) => `${c.ids.join(",")}: ${c.status} ${state(c.states)}`.trim()).join(", ");
    }
  } catch {}
  return "";
}

async function smartHome(request, env) {
  if (!(await isAuthorized(request, env))) {
    console.warn("Google request with invalid or expired access token");
    return json({ error: "invalid_token" }, 401);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const intent = body.inputs?.[0]?.intent ?? "?";
  const started = Date.now();
  try {
    // All access to the box goes through the single Durable Object (see src/box.js)
    const result = await box(env).smartHome(body, { showGroupMembers: env.SHOW_GROUP_MEMBERS === "1" });
    console.log(`Google: ${intent} answered in ${Date.now() - started} ms${summary(body, result)}`);
    return json(result);
  } catch (e) {
    console.warn(`Google: ${intent} failed after ${Date.now() - started} ms`);
    // FRITZ!Box unreachable or similar: Google then reports "device unreachable"
    console.error(e);
    const errorCode = e instanceof FritzError ? "deviceOffline" : "transientError";
    return json({ requestId: body.requestId, payload: { errorCode, debugString: String(e.message) } });
  }
}

async function check(request, env) {
  const form = (error = "", status = 200) =>
    passwordPage({
      title: "Check connection",
      intro: "Shows whether fbhome reaches your FRITZ!Box and which thermostats Google sees.",
      button: "Check",
      error,
      status,
    });
  if (request.method === "GET") return form();

  const params = new URLSearchParams(await request.text());
  if (!(await safeEqual(params.get("password") ?? "", env.LINK_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 1000));
    return form("Wrong password.", 403);
  }

  try {
    const { thermostats: list, sensors } = await box(env).overview();
    const visible = new Set(visibleThermostats(list, env.SHOW_GROUP_MEMBERS === "1"));
    return overviewPage({ list, sensors, visible, tempSensorsConfigured: !!env.TEMP_SENSORS });
  } catch (e) {
    return errorPage(e.message);
  }
}
