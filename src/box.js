// Durable Object: the single central place through which all Google requests access the FRITZ!Box.
//
// Cloudflare often starts several worker instances at once for Google requests. Otherwise each would
// have its own session and device list and log in by itself, but the FRITZ!Box handles everything
// one at a time and takes 3–7 s per login. This Durable Object provides exactly one session, one
// device list and one queue. Session and list are also kept in the Durable Object's storage
// and so survive a restart.

import { DurableObject } from "cloudflare:workers";
import { FritzClient, visibleThermostats } from "./fritz.js";
import { AGENT_USER_ID, deviceId, handleSmartHome, stateOf } from "./google.js";
import { HomeGraph } from "./homegraph.js";

/**
 * Increase when what fbhome reports to Google on SYNC changes (features, willReportState …):
 * fbhome then requests a sync itself on the next cron run.
 */
const SYNC_VERSION = 1;

export class FritzBox extends DurableObject {
  /** New client per request (cheap); session, list and queue live module-wide in fritz.js. */
  client() {
    const env = this.env;
    return new FritzClient({
      url: env.FRITZ_URL,
      user: env.FRITZ_USER,
      password: env.FRITZ_PASSWORD,
      legacyLogin: env.FRITZ_LEGACY_LOGIN === "1",
      tempSensors: env.TEMP_SENSORS,
      listMaxAge: env.LIST_CACHE_MS !== undefined ? Number(env.LIST_CACHE_MS) : undefined,
      store: {
        get: (key) => this.ctx.storage.get(key),
        put: (key, value) => this.ctx.storage.put(key, value),
      },
    });
  }

  /** Google smart home (SYNC/QUERY/EXECUTE), called via RPC from the worker. */
  async smartHome(body, options = {}) {
    const env = this.env;
    const intent = body.inputs?.[0]?.intent;
    // After DISCONNECT (link removed in Google Home), stop reporting to Google
    if (intent) await this.setLinked(intent !== "action.devices.DISCONNECT");
    if (intent === "action.devices.SYNC") await this.ctx.storage.delete("reported"); // Google starts over
    return handleSmartHome(body, this.client(), {
      ...options,
      willReportState: Boolean(this.homeGraph()),
      ...(this.homeGraph() && { reportState: (states) => this.report(states) }),
      ...(env.STALE_LIST_MS !== undefined && { staleFor: Number(env.STALE_LIST_MS) }),
      ...(env.BUDGET_MS !== undefined && { budgetMs: Number(env.BUDGET_MS) }),
      // Keep work after the response (sending setpoint, refreshing list) alive
      background: (p) => {
        const safe = p.catch(() => {});
        this.ctx.waitUntil?.(safe);
        return safe;
      },
    });
  }

  // ---------- Report State ----------

  /** HomeGraph client if GOOGLE_SERVICE_ACCOUNT is set, otherwise null. */
  homeGraph() {
    if (!this.env.GOOGLE_SERVICE_ACCOUNT) return null;
    this._homeGraph ??= new HomeGraph(this.env.GOOGLE_SERVICE_ACCOUNT, {
      ...(this.env.HOMEGRAPH_URL && { apiUrl: this.env.HOMEGRAPH_URL }),
    });
    return this._homeGraph;
  }

  async setLinked(linked) {
    this._linked ??= (await this.ctx.storage.get("linked")) ?? false;
    if (this._linked === linked) return;
    this._linked = linked;
    await this.ctx.storage.put("linked", linked);
  }

  /**
   * Reports states to Google, but only those that changed since the last report.
   * Returns the number of reported devices.
   */
  async report(states) {
    const homeGraph = this.homeGraph();
    if (!homeGraph) return 0;
    this._linked ??= (await this.ctx.storage.get("linked")) ?? false;
    if (!this._linked) return 0;

    const reported = (await this.ctx.storage.get("reported")) ?? {};
    const changed = {};
    for (const [id, state] of Object.entries(states)) {
      if (JSON.stringify(reported[id]) !== JSON.stringify(state)) changed[id] = state;
    }
    const ids = Object.keys(changed);
    if (!ids.length) return 0;
    try {
      await homeGraph.reportState(AGENT_USER_ID, changed);
    } catch (e) {
      console.warn(`Report State failed: ${e.message}`);
      return 0;
    }
    // Read again: a parallel report may have added other devices meanwhile
    const latest = (await this.ctx.storage.get("reported")) ?? {};
    await this.ctx.storage.put("reported", { ...latest, ...changed });
    console.log(`Report State: ${ids.map((id) => `${id} ${describe(changed[id])}`).join(", ")}`);
    return ids.length;
  }

  /**
   * Scheduled (cron): fetch a fresh device list from the box and report changes, e.g. when
   * someone turns the thermostat or the weekly schedule switches.
   */
  async reportChanges() {
    if (!this.homeGraph()) return 0;
    this._linked ??= (await this.ctx.storage.get("linked")) ?? false;
    if (!this._linked) return 0;
    await this.requestSyncIfNeeded();
    const list = visibleThermostats(await this.client().thermostats({ maxAge: 0 }), this.env.SHOW_GROUP_MEMBERS === "1");
    return this.report(Object.fromEntries(list.map((t) => [deviceId(t), stateOf(t)])));
  }

  async requestSyncIfNeeded() {
    if ((await this.ctx.storage.get("syncVersion")) === SYNC_VERSION) return;
    try {
      await this.homeGraph().requestSync(AGENT_USER_ID);
      await this.ctx.storage.put("syncVersion", SYNC_VERSION);
      console.log(`Requested sync from Google (version ${SYNC_VERSION})`);
    } catch (e) {
      console.warn(`Requesting sync failed: ${e.message}`);
    }
  }

  /** Device list for the check page (always fresh). */
  async overview() {
    return this.client().overview({ maxAge: 0 });
  }
}

const describe = (st) =>
  !st.online ? "offline" : [st.thermostatMode, st.thermostatTemperatureSetpoint !== undefined && `${st.thermostatTemperatureSetpoint} °C`].filter(Boolean).join(" ");
