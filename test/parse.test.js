// Unit tests for parsing the device list (without worker)
//   node --test test/parse.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDeviceList, parseSensors, applyTempSensors, visibleThermostats } from "../src/fritz.js";

const hkr = (tsoll, tist = "") =>
  `<hkr>${tist !== "" ? `<tist>${tist}</tist>` : ""}<tsoll>${tsoll}</tsoll><absenk>32</absenk><komfort>42</komfort></hkr>`;
const dev = (id, name, celsius, extra = hkr(40)) =>
  `<device identifier="09995 00000${id}" id="${id}" productname="FRITZ!DECT 301"><present>1</present><name>${name}</name>` +
  `<temperature><celsius>${celsius}</celsius><offset>0</offset></temperature>${extra}</device>`;
const group = (inner) =>
  `<group identifier="grp1" id="900" productname=""><present>1</present><name>Wohnzimmer</name>${inner}` +
  `<groupinfo><masterdeviceid>0</masterdeviceid><members>16,17</members></groupinfo></group>`;
const sensor = `<device identifier="09995 0000440" id="30" productname="FRITZ!Smart Control 440"><present>1</present>` +
  `<name>Smart Control WZ</name><temperature><celsius>225</celsius><offset>0</offset></temperature></device>`;

test("group without its own temperature: average of members", () => {
  const list = parseDeviceList(dev(16, "WZ links", 200) + dev(17, "WZ rechts", 211) + group(hkr(40)));
  const g = list.find((t) => t.isGroup);
  assert.equal(g.ambient, 20.6);
  assert.deepEqual(g.memberIds, ["16", "17"]);
  assert.equal(g.productName, "FRITZ! group");
});

test("group with its own actual temperature (tist) uses it", () => {
  const list = parseDeviceList(dev(16, "WZ links", 200) + dev(17, "WZ rechts", 211) + group(hkr(40, 45)));
  assert.equal(list.find((t) => t.isGroup).ambient, 22.5);
});

test("members are hidden, unless showMembers", () => {
  const list = parseDeviceList(dev(11, "Bad", 210) + dev(16, "WZ links", 200) + dev(17, "WZ rechts", 211) + group(hkr(40)));
  assert.deepEqual(visibleThermostats(list).map((t) => t.name), ["Bad", "Wohnzimmer"]);
  assert.equal(visibleThermostats(list, true).length, 4);
});

test("TEMP_SENSORS: name or AIN, ignoring spaces and case", () => {
  const xml = dev(16, "WZ links", 200) + dev(17, "WZ rechts", 211) + sensor + group(hkr(40));
  for (const mapping of ["Wohnzimmer=Smart Control WZ", "wohnzimmer = 099950000440", " grp1=09995 0000440 ;"]) {
    const list = parseDeviceList(xml);
    applyTempSensors(list, parseSensors(xml), mapping);
    const g = list.find((t) => t.isGroup);
    assert.equal(g.ambient, 22.5, mapping);
    assert.equal(g.tempSensor, "Smart Control WZ");
  }
});

test("TEMP_SENSORS with unknown device changes nothing", () => {
  const xml = dev(16, "WZ links", 200) + dev(17, "WZ rechts", 211) + group(hkr(40));
  const list = parseDeviceList(xml);
  applyTempSensors(list, parseSensors(xml), "Wohnzimmer=does not exist");
  assert.equal(list.find((t) => t.isGroup).ambient, 20.6);
});

test("Smart Control 440 is not a thermostat", () => {
  assert.equal(parseDeviceList(sensor).length, 0);
  assert.equal(parseSensors(sensor)[0].celsius, 22.5);
});

test("battery levels for Google", async () => {
  const { batteryLevel } = await import("../src/google.js");
  assert.equal(batteryLevel(5, false), "CRITICALLY_LOW");
  assert.equal(batteryLevel(20, false), "LOW");
  assert.equal(batteryLevel(50, false), "MEDIUM");
  assert.equal(batteryLevel(80, false), "HIGH");
  assert.equal(batteryLevel(100, false), "FULL");
  assert.equal(batteryLevel(80, true), "LOW", "the box's \"battery low\" takes precedence");
});
