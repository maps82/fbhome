// Client for the FRITZ!Box smart home interface (AHA HTTP interface).
// Docs: https://fritz.com/fileadmin/user_upload/Global/Service/Schnittstellen/AHA-HTTP-Interface.pdf

/** FRITZ!Box setpoints are in 0.5 °C steps: 16..56 = 8..28 °C, 253 = OFF, 254 = ON */
export const HKR_OFF = 253;
export const HKR_ON = 254;
export const MIN_C = 8;
export const MAX_C = 28;

export class FritzError extends Error {}

// The SID is cached per worker instance so that not every request has to log in again.
// Important: the FRITZ!Box closes ALL sessions when it is repeatedly accessed with an invalid SID.
// Cloudflare runs several worker instances in parallel, each with its own SID.
// A cached SID is therefore checked via login_sid.lua before use, unless it was used successfully
// within the last minute (saves one slow box request per request).
let cachedSid = null; // { key, sid, created, lastOk }

/** Reuse without checking if the session worked this recently (ms) */
export const RECENT_OK_MS = 60_000;
/** Delay before the 2nd and 3rd attempt after a rejection (ms) */
export const RETRY_DELAYS_MS = [1000, 3000];

/** How long the device list is reused (ms); the FRITZ!Box takes 2–4 s per fetch */
export const LIST_MAX_AGE_MS = 10_000;
let listCache = null; // { key, at, data: { thermostats, sensors } }
let listInflight = null; // { key, promise }: concurrent requests share one fetch
let loginInflight = null; // { key, promise }: concurrent requests share one login
const pendingSets = new Map(); // ain → { value, promise }: setpoint still waiting to be sent
const runningSets = new Map(); // ain → latest send chain for this thermostat

function log(level, msg) {
  console[level](msg);
}

const secondsAgo = (t) => (t ? `${Math.round((Date.now() - t) / 1000)} s` : "never");

export class FritzClient {
  /**
   * @param {{url: string, user: string, password: string, legacyLogin?: boolean, tempSensors?: string}} cfg
   *   url e.g. https://abc123.myfritz.net:44312
   *   legacyLogin: use the old MD5 login instead of PBKDF2 (saves CPU time in the worker)
   *   store: optional persistent storage (Durable Object storage) for session and device list,
   *     so both survive a Durable Object restart. get(key) / put(key, value)
   *   listMaxAge: how long the device list is reused (ms), default LIST_MAX_AGE_MS
   *   tempSensors: take the room temperature from another device, e.g. a FRITZ!Smart Control 440:
   *     "Living Room=Smart Control Living Room; Bath=09995 0000123" (left thermostat/group, right sensor,
   *     each by name or AIN)
   */
  constructor(cfg) {
    this.cfg = cfg;
    this.base = cfg.url.replace(/\/+$/, "");
    this.cacheKey = `${this.base}|${cfg.user}`;
    this.loginUrl = `${this.base}/login_sid.lua${cfg.legacyLogin ? "" : "?version=2"}`;
    this.sessionSid = null; // SID already checked during this request
    this.sidSource = ""; // where this request's SID came from (for the log)
    this.retryDelays = cfg.retryDelays ?? RETRY_DELAYS_MS;
    this.listMaxAge = cfg.listMaxAge ?? LIST_MAX_AGE_MS;
    this.storeSidKey = `sid:${this.cacheKey}`;
    this.listKey = `${this.cacheKey}|${cfg.tempSensors ?? ""}`;
  }

  /**
   * Logs in again. If a login is already running in this instance, its result is shared;
   * the box handles requests one at a time, so parallel logins would only slow each other down.
   */
  async login(info) {
    if (loginInflight?.key === this.cacheKey) {
      const sid = await loginInflight.promise;
      this.sessionSid = sid;
      this.sidSource = "login of a parallel request";
      return sid;
    }
    const promise = this.doLogin(info);
    loginInflight = { key: this.cacheKey, promise };
    try {
      return await promise;
    } finally {
      if (loginInflight?.promise === promise) loginInflight = null;
    }
  }

  /** info: already fetched login_sid.lua response (saves a request). */
  async doLogin(info) {
    const started = Date.now();
    info ??= await this.fetchText(this.loginUrl);
    const challenge = xmlTag(info, "Challenge");
    const blockTime = Number(xmlTag(info, "BlockTime") ?? "0");
    if (!challenge) throw new FritzError("No login challenge received from the FRITZ!Box");
    if (blockTime > 0) {
      throw new FritzError(`FRITZ!Box is blocking logins for another ${blockTime} s (too many failed attempts)`);
    }

    const response = challenge.startsWith("2$")
      ? await pbkdf2Response(challenge, this.cfg.password)
      : await md5Response(challenge, this.cfg.password);

    const result = await this.fetchText(this.loginUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: this.cfg.user, response }),
    });
    const sid = xmlTag(result, "SID");
    if (!sid || /^0+$/.test(sid)) {
      throw new FritzError("FRITZ!Box login failed (check user/password)");
    }
    cachedSid = { key: this.cacheKey, sid, created: Date.now(), lastOk: 0 };
    this.sessionSid = sid;
    this.sidSource = "new login";
    log("log", `FRITZ!Box login: ${Date.now() - started} ms`);
    await this.storePut(this.storeSidKey, { sid, created: cachedSid.created });
    return sid;
  }

  /** Valid SID: already checked in this request, cached and still valid, or from a new login. */
  async sid() {
    if (this.sessionSid) return this.sessionSid;
    let fromStore = false;
    if (cachedSid?.key !== this.cacheKey) {
      // After a restart: check the stored session instead of a slow new login
      const saved = await this.storeGet(this.storeSidKey);
      if (saved?.sid) {
        cachedSid = { key: this.cacheKey, sid: saved.sid, created: saved.created, lastOk: 0 };
        fromStore = true;
      }
    }
    if (cachedSid?.key === this.cacheKey && Date.now() - cachedSid.lastOk < RECENT_OK_MS) {
      this.sidSource = "cached, recently successful";
      return (this.sessionSid = cachedSid.sid);
    }
    if (cachedSid?.key === this.cacheKey) {
      // login_sid.lua with an sid parameter returns the same SID if it is still valid,
      // otherwise a new challenge that can be used to log in right away.
      const sep = this.loginUrl.includes("?") ? "&" : "?";
      const info = await this.fetchText(`${this.loginUrl}${sep}sid=${encodeURIComponent(cachedSid.sid)}`);
      if (xmlTag(info, "SID") === cachedSid.sid) {
        this.sidSource = fromStore ? "stored, checked" : "cached, checked";
        return (this.sessionSid = cachedSid.sid);
      }
      log("log", `Cached session expired (age ${secondsAgo(cachedSid.created)}), new login`);
      cachedSid = null;
      return this.login(info);
    }
    return this.login();
  }

  /** Runs an AHA command; if the session is rejected, logs in again and retries. */
  async command(cmd, params = {}) {
    for (let attempt = 0; attempt <= this.retryDelays.length; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, this.retryDelays[attempt - 1]));
      const sid = attempt === 0 ? await this.sid() : await this.login();
      const qs = new URLSearchParams({ switchcmd: cmd, sid, ...params });
      let res;
      try {
        res = await fetch(`${this.base}/webservices/homeautoswitch.lua?${qs}`);
      } catch (e) {
        throw new FritzError(`FRITZ!Box not reachable (${e.message})`);
      }
      if (res.status === 403) {
        log(
          "warn",
          `FRITZ!Box rejected session (403) on ${cmd}, attempt ${attempt + 1} – ` +
            `session: ${this.sidSource}, age ${secondsAgo(cachedSid?.created)}, ` +
            `last success ${secondsAgo(cachedSid?.lastOk)} ago`,
        );
        cachedSid = null;
        this.sessionSid = null;
        continue;
      }
      if (!res.ok) throw new FritzError(`FRITZ!Box responded with HTTP ${res.status} to ${cmd}`);
      if (cachedSid?.sid === sid) cachedSid.lastOk = Date.now();
      return (await res.text()).trim();
    }
    throw new FritzError(
      "FRITZ!Box rejects the session despite a new login. Is the user missing the \"Smart Home\" permission, " +
        "or is another program accessing the box with an invalid session?",
    );
  }

  /**
   * Thermostats/groups and temperature sensors from a single device list fetch.
   *  maxAge:   a result younger than this is reused without contacting the box
   *  staleFor: if the result is older than maxAge but younger than staleFor, it is returned
   *            immediately and refreshed in the background (background(promise) keeps the work alive)
   * If a fetch is already running, the request waits for it instead of asking the box again.
   */
  async overview({ maxAge = this.listMaxAge, staleFor = 0, background } = {}) {
    const key = this.listKey;
    if (listCache?.key !== key) {
      const saved = await this.storeGet(`list:${key}`);
      if (saved?.data) listCache = { key, at: saved.at, data: saved.data };
    }
    const age = listCache?.key === key ? Date.now() - listCache.at : Infinity;
    if (maxAge > 0 && age < maxAge) return listCache.data;
    if (background && age < staleFor) {
      background(this.refreshList().catch((e) => log("warn", `Device list in background: ${e.message}`)));
      return listCache.data;
    }
    return this.refreshList();
  }

  /** Fetch the device list from the box again (concurrent calls share one fetch). */
  async refreshList() {
    const key = this.listKey;
    if (listInflight?.key === key) return listInflight.promise;
    const promise = (async () => {
      const xml = await this.command("getdevicelistinfos");
      const thermostats = parseDeviceList(xml);
      const sensors = parseSensors(xml);
      if (this.cfg.tempSensors) applyTempSensors(thermostats, sensors, this.cfg.tempSensors);
      const data = { thermostats, sensors };
      listCache = { key, at: Date.now(), data };
      // Don't let the box's old state overwrite setpoints not yet sent
      for (const [ain, entry] of pendingSets) this.applyToCache(ain, entry.value);
      await this.storePut(`list:${key}`, listCache);
      return data;
    })();
    listInflight = { key, promise };
    try {
      return await promise;
    } finally {
      if (listInflight?.promise === promise) listInflight = null;
    }
  }

  async storeGet(key) {
    if (!this.cfg.store) return null;
    try {
      return (await this.cfg.store.get(key)) ?? null;
    } catch (e) {
      log("warn", `Storage read (${key.split(":")[0]}): ${e.message}`);
      return null;
    }
  }

  async storePut(key, value) {
    if (!this.cfg.store) return;
    try {
      await this.cfg.store.put(key, value);
    } catch (e) {
      log("warn", `Storage write (${key.split(":")[0]}): ${e.message}`);
    }
  }

  async thermostats(opts) {
    return (await this.overview(opts)).thermostats;
  }

  /** Thermostat/group from the cached list (without contacting the box), otherwise null. */
  cachedThermostat(ain) {
    return listCache?.data.thermostats.find((t) => t.ain === ain) ?? null;
  }

  /**
   * Like setTsoll, but rapid taps are merged: if a setpoint for this thermostat is already waiting
   * to be sent, only the value is replaced; the box only gets the last one.
   */
  queueTsoll(ain, value) {
    // Record in the list right away so a QUERY in between doesn't report the old value
    this.applyToCache(ain, value);
    const waiting = pendingSets.get(ain);
    if (waiting) {
      waiting.value = value;
      return waiting.promise;
    }
    const entry = { value };
    const previous = runningSets.get(ain) ?? Promise.resolve();
    entry.promise = previous
      .catch(() => {})
      .then(() => {
        pendingSets.delete(ain); // sending starts now; new values go into the next round
        return this.setTsoll(ain, entry.value);
      });
    pendingSets.set(ain, entry);
    runningSets.set(ain, entry.promise);
    entry.promise.finally(() => {
      if (runningSets.get(ain) === entry.promise) runningSets.delete(ain);
    }).catch(() => {});
    return entry.promise;
  }

  /** Sets the raw setpoint (16..56, 253 = OFF, 254 = ON) and updates the cached list. */
  async setTsoll(ain, value) {
    await this.command("sethkrtsoll", { ain, param: String(value) });
    this.applyToCache(ain, value);
  }

  applyToCache(ain, value) {
    const list = listCache?.data.thermostats ?? [];
    const target = list.find((t) => t.ain === ain);
    if (!target) return;
    target.tsoll = value;
    // For a group, the box also changes all members
    for (const t of list) if (target.isGroup && target.memberIds.includes(t.id)) t.tsoll = value;
  }

  async fetchText(url, init) {
    let res;
    try {
      res = await fetch(url, init);
    } catch (e) {
      throw new FritzError(`FRITZ!Box not reachable (${e.message})`);
    }
    if (!res.ok) throw new FritzError(`FRITZ!Box responded with HTTP ${res.status}`);
    return res.text();
  }
}

// ---------- Conversion ----------

export function celsiusToTsoll(c) {
  const clamped = Math.min(MAX_C, Math.max(MIN_C, c));
  return Math.round(clamped * 2);
}

export function tsollToCelsius(v) {
  return v >= 16 && v <= 56 ? v / 2 : null;
}

// ---------- XML ----------

/**
 * Reads all thermostats and thermostat groups from the getdevicelistinfos response.
 * Groups (created in the FRITZ!Box under Smart Home → Groups) have isGroup = true and
 * memberIds = internal IDs of their thermostats. Commands to a group's AIN apply to all members.
 */
export function parseDeviceList(xml) {
  const out = [];
  for (const m of xml.matchAll(/<(device|group)\s([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const [, kind, attrs, body] = m;
    const hkr = /<hkr>([\s\S]*?)<\/hkr>/.exec(body)?.[1];
    if (hkr === undefined) continue; // not a thermostat
    const nextChange = xmlTag(hkr, "nextchange") ?? "";

    const tempBlock = /<temperature>([\s\S]*?)<\/temperature>/.exec(body)?.[1] ?? "";
    const celsius = num(xmlTag(tempBlock, "celsius"));
    const tist = num(xmlTag(hkr, "tist"));
    let ambient = null;
    if (celsius !== null) ambient = celsius / 10;
    else if (tist !== null && tist >= 0 && tist <= 120) ambient = tist / 2;

    const isGroup = kind === "group";
    const members = isGroup ? xmlTag(body, "members") ?? "" : "";
    out.push({
      ain: xmlAttr(attrs, "identifier") ?? "",
      id: xmlAttr(attrs, "id") ?? "",
      isGroup,
      memberIds: members.split(",").map((s) => s.trim()).filter(Boolean),
      name: xmlTag(body, "name") ?? "Thermostat",
      present: xmlTag(body, "present") === "1",
      manufacturer: xmlAttr(attrs, "manufacturer") || "AVM",
      productName: xmlAttr(attrs, "productname") || (isGroup ? "FRITZ! group" : "FRITZ!DECT"),
      fwVersion: xmlAttr(attrs, "fwversion") ?? "",
      ambient,
      tsoll: num(xmlTag(hkr, "tsoll")) ?? HKR_OFF,
      komfort: num(xmlTag(hkr, "komfort")) ?? 42,
      absenk: num(xmlTag(hkr, "absenk")) ?? 32,
      battery: num(xmlTag(hkr, "battery") ?? xmlTag(body, "battery")),
      batteryLow: (xmlTag(hkr, "batterylow") ?? xmlTag(body, "batterylow")) === "1",
      windowOpen: xmlTag(hkr, "windowopenactiv") === "1",
      boostActive: xmlTag(hkr, "boostactive") === "1",
      boostEnd: num(xmlTag(hkr, "boostactiveendtime")) || null, // Unix time in seconds
      nextSwitch: num(xmlTag(nextChange, "endperiod")) || null, // Unix time in seconds
      nextSwitchSetpoint: num(xmlTag(nextChange, "tchange")),
      summerActive: xmlTag(hkr, "summeractive") === "1",
      holidayActive: xmlTag(hkr, "holidayactive") === "1",
    });
  }

  // Groups usually have no temperature of their own: average of their reachable thermostats
  const byId = new Map(out.filter((t) => !t.isGroup).map((t) => [t.id, t]));
  for (const g of out.filter((t) => t.isGroup && t.ambient === null)) {
    const temps = g.memberIds
      .map((id) => byId.get(id))
      .filter((t) => t?.present && t.ambient !== null)
      .map((t) => t.ambient);
    if (temps.length) g.ambient = Math.round((temps.reduce((a, b) => a + b, 0) / temps.length) * 10) / 10;
  }
  // Groups have no battery of their own: the weakest reachable thermostat counts
  for (const g of out.filter((t) => t.isGroup && t.battery === null)) {
    const members = g.memberIds.map((id) => byId.get(id)).filter((t) => t?.present && t.battery !== null);
    if (!members.length) continue;
    g.battery = Math.min(...members.map((t) => t.battery));
    g.batteryLow = members.some((t) => t.batteryLow);
  }
  return out;
}

/** All devices with a temperature sensor (thermostats, FRITZ!Smart Control 440, smart plugs …). */
export function parseSensors(xml) {
  const out = [];
  for (const m of xml.matchAll(/<device\s([^>]*)>([\s\S]*?)<\/device>/g)) {
    const [, attrs, body] = m;
    const tempBlock = /<temperature>([\s\S]*?)<\/temperature>/.exec(body)?.[1];
    if (tempBlock === undefined) continue;
    const celsius = num(xmlTag(tempBlock, "celsius"));
    out.push({
      ain: xmlAttr(attrs, "identifier") ?? "",
      name: xmlTag(body, "name") ?? "",
      present: xmlTag(body, "present") === "1",
      celsius: celsius === null ? null : celsius / 10,
    });
  }
  return out;
}

/** Replaces the room temperature per mapping "thermostat=sensor; …" (name or AIN, case-insensitive). */
export function applyTempSensors(list, sensors, mapping) {
  const key = (s) => s.replace(/\s+/g, "").toLowerCase();
  const find = (items, ref) => items.find((x) => key(x.ain) === key(ref) || key(x.name) === key(ref));
  for (const pair of mapping.split(";")) {
    const [target, source] = pair.split("=").map((s) => s?.trim());
    if (!target || !source) continue;
    const t = find(list, target);
    const sensor = find(sensors, source);
    if (!t || !sensor) {
      console.warn(`TEMP_SENSORS: "${pair.trim()}" matches no device`);
      continue;
    }
    t.tempSensor = sensor.name || sensor.ain;
    t.tempSensorAin = sensor.ain;
    if (sensor.present && sensor.celsius !== null) t.ambient = sensor.celsius;
  }
}

/**
 * What Google should see: groups as one device, their members hidden.
 * With showMembers = true, the individual thermostats are shown as well.
 */
export function visibleThermostats(list, showMembers = false) {
  if (showMembers) return list;
  const grouped = new Set(list.filter((t) => t.isGroup).flatMap((t) => t.memberIds));
  return list.filter((t) => t.isGroup || !grouped.has(t.id));
}

function num(s) {
  if (s === null || s === undefined || s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function xmlTag(xml, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeEntities(m[1].trim()) : null;
}

function xmlAttr(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? decodeEntities(m[1]) : null;
}

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

// ---------- Login hashes ----------

const enc = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(s) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

// The first PBKDF2 step depends only on password and salt1. Caching it saves a lot of CPU time.
let hash1Cache = null; // { key, hash1 }

/** Login from FRITZ!OS 7.24: challenge "2$<iter1>$<salt1>$<iter2>$<salt2>" */
export async function pbkdf2Response(challenge, password) {
  const [, iter1, salt1, iter2, salt2] = challenge.split("$");
  const key = `${iter1}$${salt1}$${password}`;
  let hash1 = hash1Cache?.key === key ? hash1Cache.hash1 : null;
  if (!hash1) {
    hash1 = await pbkdf2(enc.encode(password), fromHex(salt1), Number(iter1));
    hash1Cache = { key, hash1 };
  }
  const hash2 = await pbkdf2(new Uint8Array(hash1), fromHex(salt2), Number(iter2));
  return `${salt2}$${hex(hash2)}`;
}

/** Old login: MD5 over UTF-16LE of "<challenge>-<password>" */
export async function md5Response(challenge, password) {
  const s = `${challenge}-${password}`;
  const buf = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c > 255) c = 0x2e; // AVM replaces characters > 255 with "."
    buf[i * 2] = c;
    buf[i * 2 + 1] = 0;
  }
  const digest = await crypto.subtle.digest("MD5", buf); // MD5 is available in Cloudflare Workers
  return `${challenge}-${hex(digest)}`;
}
