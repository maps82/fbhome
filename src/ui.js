// Shared look of the HTML pages (home page, account linking, check page).

import { HKR_OFF, HKR_ON, tsollToCelsius } from "./fritz.js";

// Icon: white radiator with heat waves on an orange circle (like branding/icon.svg)
const LOGO = `<svg viewBox="0 0 144 144" aria-hidden="true"><circle cx="72" cy="72" r="72" fill="#F26A2E"/>
<g fill="none" stroke="#fff" stroke-width="5.5" stroke-linecap="round" opacity=".92">
<path d="M53 54C47 48 59 42 53 36S59 24 53 20"/><path d="M72 54C66 48 78 42 72 36S78 24 72 20"/>
<path d="M91 54C85 48 97 42 91 36S97 24 91 20"/></g><g fill="#fff">
<rect x="38" y="62" width="13" height="42" rx="6.5"/><rect x="55" y="62" width="13" height="42" rx="6.5"/>
<rect x="72" y="62" width="13" height="42" rx="6.5"/><rect x="89" y="62" width="13" height="42" rx="6.5"/>
<rect x="34" y="99" width="76" height="7" rx="3.5"/><rect x="41" y="108" width="7" height="9" rx="2"/>
<rect x="92" y="108" width="7" height="9" rx="2"/></g></svg>`;

const FAVICON = `data:image/svg+xml,${encodeURIComponent(LOGO.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" '))}`;

const CSS = `
:root{--bg:#f5f3f0;--card:#fff;--text:#1d1b19;--muted:#6f6a64;--line:#ebe7e2;--accent:#f26a2e;
--accent-soft:#fdeadf;--ok:#1f8a4c;--ok-soft:#e3f4ea;--warn:#a15c00;--warn-soft:#fdf0d9;--err:#c0352b;
--err-soft:#fbe5e2;--chip:#f0ede9;--shadow:0 1px 2px rgba(0,0,0,.04),0 4px 16px rgba(0,0,0,.05)}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;
-webkit-font-smoothing:antialiased}
main{max-width:56rem;margin:0 auto;padding:2rem 1.25rem 3rem}
main.narrow{max-width:26rem;padding-top:12vh}
header{display:flex;align-items:center;gap:.75rem;margin-bottom:1.5rem}
header svg{width:2.5rem;height:2.5rem;flex:none}
header .brand{font-weight:700;font-size:1.15rem;letter-spacing:-.01em}
header .sub{color:var(--muted);font-size:.9rem}
h1{font-size:1.5rem;letter-spacing:-.02em;margin:0 0 .35rem}
h2{font-size:1.05rem;margin:2.25rem 0 .75rem}
p{margin:.25rem 0 1rem}
.muted{color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:1.25rem}
.banner{display:flex;align-items:center;gap:.6rem;border-radius:12px;padding:.75rem 1rem;margin:1rem 0 1.5rem;font-weight:500}
.banner.ok{background:var(--ok-soft);color:var(--ok)}
.banner.err{background:var(--err-soft);color:var(--err)}
.banner .dot{width:.6rem;height:.6rem;border-radius:50%;background:currentColor;flex:none}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(15.5rem,1fr));gap:1rem}
.room{display:flex;flex-direction:column;gap:.75rem}
.room.hidden{opacity:.6}
.room .top{display:flex;justify-content:space-between;align-items:flex-start;gap:.5rem}
.room .name{font-weight:600;font-size:1.05rem}
.room .kind{color:var(--muted);font-size:.85rem}
.label{font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;font-weight:600;color:var(--muted);margin-top:.2rem}
.set{font-size:2.3rem;font-weight:650;letter-spacing:-.03em;line-height:1.05;white-space:nowrap}
.set small{font-size:1.1rem;font-weight:500;color:var(--muted);margin-left:.15rem}
.set.off{color:var(--muted)}
.now{font-size:.9rem;color:var(--muted)}
.now strong{color:var(--text);font-weight:600}
.dial{position:relative;width:9.5rem;height:9.5rem;margin:0 auto}
.dial svg{width:100%;height:100%;display:block}
.dial .center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.room .now{text-align:center;margin-top:-.5rem}
.chips{display:flex;flex-wrap:wrap;gap:.35rem}
.chip{display:inline-flex;align-items:center;gap:.3rem;border-radius:999px;padding:.2rem .6rem;font-size:.8rem;
font-weight:500;background:var(--chip);color:var(--muted);white-space:nowrap}
.chip.accent{background:var(--accent-soft);color:var(--accent)}
.chip.ok{background:var(--ok-soft);color:var(--ok)}
.chip.warn{background:var(--warn-soft);color:var(--warn)}
.chip.err{background:var(--err-soft);color:var(--err)}
.chip.next-switch{align-self:center;justify-content:center;flex-wrap:wrap;background:var(--accent-soft);
gap:.25rem;margin-top:-.25rem;padding:.125rem .45rem;font-size:.75rem;line-height:1.25;text-align:center;white-space:normal}
.next-switch time,.next-switch strong{color:var(--text);font-weight:600;white-space:nowrap}
.meta{font-size:.85rem;color:var(--muted);display:flex;flex-direction:column;gap:.15rem}
table{width:100%;border-collapse:collapse;font-size:.92rem}
th{text-align:left;font-weight:500;color:var(--muted);font-size:.8rem;text-transform:uppercase;letter-spacing:.04em}
th,td{padding:.6rem .5rem;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:0}
td.nw{white-space:nowrap}
code{font:.85em ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--chip);padding:.1rem .35rem;border-radius:6px}
form{display:flex;flex-direction:column;gap:.75rem;margin-top:1.25rem}
label{font-size:.9rem;font-weight:500}
input{font:inherit;width:100%;margin-top:.35rem;padding:.7rem .85rem;border-radius:10px;border:1px solid var(--line);
background:var(--bg);color:var(--text);outline:none}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
button,.button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:.75rem 1rem;background:var(--accent);
color:#fff;cursor:pointer;text-decoration:none;text-align:center;display:inline-block}
button:hover,.button:hover{filter:brightness(1.05)}
.err-text{color:var(--err);background:var(--err-soft);border-radius:10px;padding:.6rem .85rem;font-size:.9rem;margin:0}
footer{margin-top:2rem;color:var(--muted);font-size:.8rem;text-align:center}
`;

// ---------- Mini template engine ----------
//
//   html`<p>${name}</p>`   inserts values escaped automatically (no XSS via device names etc.).
//   Allowed are text, numbers, arrays (concatenated), nested html`…` parts and raw(…).
//   null, undefined and false render nothing – handy for ${condition && html`…`}.
// No eval/new Function, so it runs in Cloudflare Workers.

class SafeHtml {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

/** Insert already safe HTML unchanged (only for our own constants like logo and CSS). */
export function raw(value) {
  return new SafeHtml(String(value));
}

function render(v) {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map(render).join("");
  return esc(v);
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---------- Building blocks ----------

/** Temperature formatted: 20.5 °C */
export function fmtC(v) {
  if (v === null || v === undefined) return "–";
  return `${Math.round(v * 10) / 10} °C`;
}

const chip = (text, kind = "") => html`<span class="chip ${kind}">${text}</span>`;

export function page(title, body, { status = 200, narrow = false } = {}) {
  const doc = html`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">
<title>${title} · fbhome</title><link rel="icon" href="${FAVICON}"><style>${raw(CSS)}</style></head>
<body><main${narrow && raw(' class="narrow"')}>
  <header>${raw(LOGO)}<div><div class="brand">fbhome</div><div class="sub">FRITZ!Box heating for Google Home</div></div></header>
  ${body}
</main></body></html>`;
  return new Response(String(doc), {
    status,
    headers: { "content-type": "text/html;charset=UTF-8", "cache-control": "no-store" },
  });
}

// ---------- Pages ----------

/** Small card with password field (account linking, check page). */
export function passwordPage({ title, intro, button, hidden = {}, error = "", status = 200 }) {
  return page(
    title,
    html`<div class="card">
      <h1>${title}</h1>
      <p class="muted">${intro}</p>
      <form method="post">
        ${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
        ${error && html`<p class="err-text">${error}</p>`}
        <label>Link password
          <input type="password" name="password" autocomplete="current-password" autofocus required></label>
        <button>${button}</button>
      </form>
    </div>`,
    { status, narrow: true },
  );
}

export function homePage() {
  return page(
    "Home",
    html`<div class="card">
      <h1>fbhome is running</h1>
      <p class="muted">This service connects your FRITZ!Box thermostats to Google Home.</p>
      <a class="button" href="/check">Check connection</a>
    </div>`,
    { narrow: true },
  );
}

export function errorPage(message) {
  return page(
    "Check connection",
    html`<h1>Connection to the FRITZ!Box</h1>
    <div class="banner err"><span class="dot"></span>${message}</div>
    <div class="card">
      <p><strong>What you can check</strong></p>
      <ul class="muted">
        <li>Is the FRITZ!Box reachable from the internet at <code>FRITZ_URL</code> (including port)?</li>
        <li>Are username and password correct, and does the user have the “Smart Home” and “Access from the internet” permissions?</li>
        <li>View the live log: <code>npx wrangler tail</code></li>
      </ul>
      <a class="button" href="/check">Try again</a>
    </div>`,
    { status: 502 },
  );
}

/** Setpoint as a number without unit, or "Off"/"On" */
function setpointParts(tsoll) {
  if (tsoll === HKR_OFF) return { text: "Off", off: true, value: null };
  if (tsoll === HKR_ON) return { text: "On", off: false, value: null };
  const c = tsollToCelsius(tsoll);
  return { text: c === null ? null : String(c), off: false, value: c };
}

function setpointHtml(t) {
  const sp = setpointParts(t.tsoll);
  return html`<div class="set ${sp.off && "off"}">${sp.text ?? "–"}${sp.value !== null && html`<small>°C</small>`}</div>`;
}

const nowHtml = (t) => html`<div class="now">Room <strong>${fmtC(t.ambient)}</strong></div>`;

function boostText(end) {
  if (!end) return "Boost";
  const time = new Date(end * 1000).toLocaleTimeString("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
  return `Boost until ${time}`;
}

const switchTimeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

function nextSwitchBadge(timestamp, setpoint) {
  const date = new Date(timestamp * 1000);
  if (!(date > Date.now())) return null;
  const sp = setpointParts(setpoint);
  const target = sp.value === null ? sp.text : fmtC(sp.value);
  return html`<div class="chip next-switch">Next <time datetime="${date.toISOString()}">${switchTimeFormat.format(date)}</time>${target && html` <strong>→ ${target}</strong>`}</div>`;
}

function cardParts(t, { inGoogle, groupName }) {
  const warnings = [
    !t.present && chip("Not connected", "err"),
    t.windowOpen && chip("Window open", "warn"),
    t.boostActive && chip(boostText(t.boostEnd), "accent"),
    t.batteryLow && chip("Battery low", "warn"),
    t.summerActive && chip("Summer break"),
    t.holidayActive && chip("Holiday"),
  ].filter(Boolean);
  const meta = [
    t.isGroup && `Group of ${t.memberIds.length} thermostats`,
    groupName && `Part of “${groupName}”`,
    t.tempSensor && `Temperature from “${t.tempSensor}”`,
  ].filter(Boolean);
  return {
    top: html`<div class="top">
      <div><div class="name">${t.name}</div><div class="kind">${t.isGroup ? "Group" : t.productName}</div></div>
      ${inGoogle ? chip("in Google", "ok") : chip("hidden")}
    </div>`,
    bottom: html`${warnings.length > 0 && html`<div class="chips">${warnings}</div>`}
      ${meta.length > 0 && html`<div class="meta">${meta.map((m) => html`<span>${m}</span>`)}</div>`}`,
  };
}

/** Tile as a round dial: arc from 8 to 28 °C, setpoint large in the center, room temperature below. */
function roomCard(t, opts) {
  const { top, bottom } = cardParts(t, opts);
  const sp = setpointParts(t.tsoll);
  const C = 2 * Math.PI * 52; // circumference
  const G = C * 0.75; // scale over 270°
  const frac = sp.value !== null ? (sp.value - 8) / 20 : t.tsoll === HKR_ON ? 1 : 0;
  const arc = (len, color) =>
    raw(`<circle cx="60" cy="60" r="52" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round"
      stroke-dasharray="${len.toFixed(2)} ${C.toFixed(2)}" transform="rotate(135 60 60)"/>`);
  return html`<div class="card room ${!opts.inGoogle && "hidden"}">
    ${top}
    <div class="dial">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        ${arc(G, "var(--line)")}
        ${frac > 0 && arc(Math.max(0.01, Math.min(1, frac)) * G, "var(--accent)")}
        ${raw(`<text x="22" y="116" font-size="8" fill="var(--muted)" text-anchor="middle">8</text>
        <text x="98" y="116" font-size="8" fill="var(--muted)" text-anchor="middle">28</text>`)}
      </svg>
      <div class="center">${setpointHtml(t)}<div class="label">Set to</div></div>
    </div>
    ${nowHtml(t)}
    ${nextSwitchBadge(t.nextSwitch, t.nextSwitchSetpoint)}
    ${bottom}
  </div>`;
}

/** Check page: rooms as tiles, temperature sensors below. */
export function overviewPage({ list, sensors, visible, tempSensorsConfigured }) {
  const groupOf = new Map(list.filter((t) => t.isGroup).flatMap((g) => g.memberIds.map((id) => [id, g.name])));
  const devices = list.filter((t) => !t.isGroup).length;
  const groups = list.length - devices;
  // What Google sees first, hidden group members after
  const ordered = [...list.filter((t) => visible.has(t)), ...list.filter((t) => !visible.has(t))];
  const time = new Date().toLocaleTimeString("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

  return page(
    "Check connection",
    html`<h1>Connection to the FRITZ!Box</h1>
    <div class="banner ok"><span class="dot"></span>
      Connection OK – found ${devices} ${devices === 1 ? "thermostat" : "thermostats"} and ${groups} ${groups === 1 ? "group" : "groups"}.</div>

    <div class="grid">
      ${ordered.map((t) =>
        roomCard(t, { inGoogle: visible.has(t), groupName: !t.isGroup && groupOf.get(t.id) }),
      )}
    </div>

    <h2>Temperature sensors</h2>
    ${!tempSensorsConfigured &&
    html`<p class="muted">A sensor can be assigned with <code>TEMP_SENSORS</code>,
      e.g. <code>Living room=Name of the sensor</code>.</p>`}
    <div class="card" style="padding:.5rem 1rem"><table>
      <tr><th>Name</th><th>AIN</th><th>Temperature</th><th>Room temperature for</th></tr>
      ${sensors.map((x) => {
        const usedFor = list.filter((t) => t.tempSensorAin === x.ain).map((t) => t.name);
        return html`<tr>
          <td>${x.name}</td><td class="nw"><code>${x.ain}</code></td><td class="nw">${fmtC(x.celsius)}</td>
          <td>${usedFor.length > 0 ? chip(usedFor.join(", "), "accent") : html`<span class="muted">–</span>`}</td>
        </tr>`;
      })}
    </table></div>

    <footer>Updated ${time}</footer>`,
  );
}
