// Google smart home fulfillment (cloud-to-cloud): SYNC, QUERY, EXECUTE, DISCONNECT
// https://developers.home.google.com/cloud-to-cloud/traits/temperaturesetting

import {
  FritzError,
  HKR_OFF,
  HKR_ON,
  MAX_C,
  MIN_C,
  celsiusToTsoll,
  tsollToCelsius,
  visibleThermostats,
} from "./fritz.js";

const TRAIT = "action.devices.traits.TemperatureSetting";
const BATTERY = "action.devices.traits.EnergyStorage";


/** fbhome answers Google within this time at the latest (Google gives up after a few seconds). */
export const BUDGET_MS = 4500;
/** Maximum device list age for answering immediately when the box is slow. */
export const STALE_FOR_MS = 10 * 60_000;

const TIMEOUT = Symbol("timeout");

/** Waits at most ms for promise; otherwise returns TIMEOUT (promise keeps running). */
async function withBudget(promise, ms) {
  let timer;
  const timeout = new Promise((r) => (timer = setTimeout(() => r(TIMEOUT), Math.max(0, ms))));
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
export const AGENT_USER_ID = "fbhome-user";

/**
 * options.showGroupMembers: also show thermostats in FRITZ! groups individually
 * options.background(promise): keeps work alive after the response (e.g. ctx.waitUntil)
 * options.budgetMs: respond within this time at the latest
 * options.willReportState: fbhome actively reports changes to Google (Report State)
 * options.reportState(states): called after an executed command, states = { deviceId: state }
 */
export async function handleSmartHome(req, fritz, options = {}) {
  options = {
    budgetMs: BUDGET_MS,
    staleFor: STALE_FOR_MS,
    background: (p) => p.catch(() => {}),
    ...options,
  };
  options.deadline = Date.now() + options.budgetMs;
  const input = req.inputs?.[0];
  const requestId = req.requestId;
  switch (input?.intent) {
    case "action.devices.SYNC":
      return { requestId, payload: await sync(fritz, options) };
    case "action.devices.QUERY":
      return { requestId, payload: await query(fritz, input.payload?.devices ?? [], options) };
    case "action.devices.EXECUTE":
      return { requestId, payload: await execute(fritz, input.payload?.commands ?? [], options) };
    case "action.devices.DISCONNECT":
      return {};
    default:
      return { requestId, payload: { errorCode: "notSupported" } };
  }
}

/** Google device ID: AIN without spaces */
export function deviceId(t) {
  return t.ain.replace(/\s+/g, "");
}

async function sync(fritz, options) {
  const all = await fritz.thermostats({ staleFor: options.staleFor, background: options.background });
  const list = visibleThermostats(all, options.showGroupMembers);
  return {
    agentUserId: AGENT_USER_ID,
    devices: list.map((t) => ({
      id: deviceId(t),
      type: "action.devices.types.THERMOSTAT",
      traits: [TRAIT, ...(t.battery !== null ? [BATTERY] : [])],
      name: { name: t.name, defaultNames: [t.productName] },
      willReportState: Boolean(options.willReportState),
      attributes: {
        availableThermostatModes: ["off", "heat", "on"],
        thermostatTemperatureUnit: "C",
        thermostatTemperatureRange: { minThresholdCelsius: MIN_C, maxThresholdCelsius: MAX_C },
        ...(t.battery !== null && { queryOnlyEnergyStorage: true, isRechargeable: false }),
      },
      deviceInfo: { manufacturer: t.manufacturer, model: t.productName, swVersion: t.fwVersion },
      // Google sends customData back with QUERY/EXECUTE, so commands don't need the device list
      customData: { ain: t.ain },
    })),
  };
}

/** A thermostat's state in Google format (without "status"). */
export function stateOf(t) {
  if (!t.present) return { online: false };
  const state = { online: true };
  if (t.tsoll === HKR_OFF) state.thermostatMode = "off";
  else if (t.tsoll === HKR_ON) state.thermostatMode = "on";
  else state.thermostatMode = "heat";
  const setpoint = tsollToCelsius(t.tsoll);
  if (setpoint !== null) state.thermostatTemperatureSetpoint = setpoint;
  if (t.ambient !== null && t.ambient !== undefined) state.thermostatTemperatureAmbient = t.ambient;
  if (t.battery !== null && t.battery !== undefined) {
    state.descriptiveCapacityRemaining = batteryLevel(t.battery, t.batteryLow);
    state.capacityRemaining = [{ rawValue: t.battery, unit: "PERCENTAGE" }];
  }
  return state;
}

/** Battery level in Google's levels (CRITICALLY_LOW … FULL). */
export function batteryLevel(percent, low) {
  let level;
  if (percent <= 10) level = "CRITICALLY_LOW";
  else if (percent <= 25) level = "LOW";
  else if (percent <= 60) level = "MEDIUM";
  else if (percent <= 90) level = "HIGH";
  else level = "FULL";
  // If the box reports "battery low", never show better than LOW
  if (low && (level === "MEDIUM" || level === "HIGH" || level === "FULL")) level = "LOW";
  return level;
}

async function query(fritz, devices, options) {
  // If the list is stale, the last state is returned immediately and refreshed in the background
  const pending = fritz.thermostats({ staleFor: options.staleFor, background: options.background });
  const list = await withBudget(pending, options.deadline - Date.now());
  if (list === TIMEOUT) {
    options.background(pending); // the list will be there next time
    const result = {};
    for (const d of devices) result[d.id] = { status: "ERROR", errorCode: "transientError" };
    return { devices: result };
  }
  const byId = new Map(list.map((t) => [deviceId(t), t]));
  const result = {};
  for (const d of devices) {
    const t = byId.get(d.id);
    if (!t) result[d.id] = { status: "ERROR", errorCode: "deviceNotFound" };
    else if (!t.present) result[d.id] = { online: false, status: "OFFLINE", errorCode: "deviceOffline" };
    else result[d.id] = { ...stateOf(t), status: "SUCCESS" };
  }
  return { devices: result };
}

/** Does this command need the current state (relative change, "on")? Absolute values don't. */
function needsCurrentState(ex) {
  if (ex.command === "action.devices.commands.ThermostatTemperatureSetpoint") return false;
  if (ex.command === "action.devices.commands.ThermostatSetMode" && ex.params?.thermostatMode === "off") return false;
  return true;
}

async function execute(fritz, commands, options) {
  // The FRITZ!Box takes 2–4 s for the device list. It is only fetched if a command needs the current
  // state or Google doesn't send the AIN (customData); otherwise a single request is enough.
  let listPromise = null;
  const lookup = async (id) => {
    listPromise ??= fritz.thermostats({ maxAge: 60_000, staleFor: options.staleFor, background: options.background });
    const list = await listPromise;
    return list.find((t) => deviceId(t) === id);
  };

  const jobs = [];
  for (const cmd of commands) {
    const execution = cmd.execution ?? [];
    for (const d of cmd.devices ?? []) jobs.push(executeOne(fritz, d, execution, lookup, options));
  }
  return { commands: await Promise.all(jobs) };
}

async function executeOne(fritz, d, execution, lookup, options) {
  const ids = [d.id];
  try {
    const ain = d.customData?.ain;
    const needsList = !ain || execution.some(needsCurrentState);
    let t = ain ? fritz.cachedThermostat(ain) : null;
    if (!t && needsList) {
      const found = await withBudget(lookup(d.id), options.deadline - Date.now());
      if (found === TIMEOUT) return { ids, status: "ERROR", errorCode: "transientError" };
      t = found;
    }
    if (!t && !needsList) t = { ain, present: true, tsoll: null, komfort: 42, ambient: null }; // without list
    if (!t) return { ids, status: "ERROR", errorCode: "deviceNotFound" };
    if (!t.present) return { ids, status: "OFFLINE", errorCode: "deviceOffline" };

    // Compute the target right away; sending goes through the queue, which merges rapid taps
    const intended = { ...t };
    for (const ex of execution) intended.tsoll = targetTsoll(intended, ex.command, ex.params ?? {});
    // Once the command reached the box, actively report the new state to Google (Report State)
    const sending = fritz.queueTsoll(t.ain, intended.tsoll).then(() => {
      if (!options.reportState) return;
      // State from the list: complete (with room temperature) and, for merged taps, always
      // the last chosen value; without a list, the intended state
      options.background(options.reportState({ [d.id]: stateOf(fritz.cachedThermostat(t.ain) ?? intended) }));
    });
    const done = await withBudget(sending, options.deadline - Date.now());
    if (done === TIMEOUT) {
      // Box is still busy: Google gets "pending", sending continues in the background
      options.background(sending);
      return { ids, status: "PENDING", states: stateOf(intended) };
    }
    return { ids, status: "SUCCESS", states: stateOf(intended) };
  } catch (e) {
    if (e instanceof UnsupportedCommand) return { ids, status: "ERROR", errorCode: "functionNotSupported" };
    if (!(e instanceof FritzError)) console.error(e);
    return { ids, status: "ERROR", errorCode: "transientError" };
  }
}

class UnsupportedCommand extends Error {}

/** Converts a Google command into the new FRITZ!Box setpoint. */
export function targetTsoll(t, command, params) {
  switch (command) {
    case "action.devices.commands.ThermostatTemperatureSetpoint":
      return celsiusToTsoll(Number(params.thermostatTemperatureSetpoint));

    case "action.devices.commands.TemperatureRelative": {
      // "Make it 2 degrees warmer in the bedroom" / "a bit warmer"
      const current = tsollToCelsius(t.tsoll) ?? tsollToCelsius(t.komfort) ?? 21;
      const delta =
        params.thermostatTemperatureRelativeDegree ?? (params.thermostatTemperatureRelativeWeight ?? 0) * 0.5;
      return celsiusToTsoll(current + Number(delta));
    }

    case "action.devices.commands.ThermostatSetMode":
      switch (params.thermostatMode) {
        case "off":
          return HKR_OFF;
        case "on":
        case "heat":
          // "Heating on": keep the current setpoint, otherwise comfort temperature (instead of constant full power)
          if (tsollToCelsius(t.tsoll) !== null) return t.tsoll;
          return tsollToCelsius(t.komfort) !== null ? t.komfort : 42;
        default:
          throw new UnsupportedCommand(String(params.thermostatMode));
      }

    default:
      throw new UnsupportedCommand(command);
  }
}
