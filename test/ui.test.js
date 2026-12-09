// Unit tests for the mini template engine and page rendering
//   node --test test/ui.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { html, raw, fmtC, passwordPage } from "../src/ui.js";

test("values are escaped", () => {
  const name = `<script>alert("x")</script> & 'Bad'`;
  assert.equal(
    String(html`<p title="${name}">${name}</p>`),
    `<p title="&#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62; &#38; &#39;Bad&#39;">&#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62; &#38; &#39;Bad&#39;</p>`,
  );
});

test("nested parts, arrays and raw stay unchanged", () => {
  const items = ["a<b", "c"].map((x) => html`<li>${x}</li>`);
  assert.equal(String(html`<ul>${items}</ul>${raw("<hr>")}`), "<ul><li>a&#60;b</li><li>c</li></ul><hr>");
});

test("null, undefined and false render nothing, 0 stays", () => {
  assert.equal(String(html`[${null}][${undefined}][${false}][${0}][${""}]`), "[][][][0][]");
  assert.equal(String(html`${false && html`<b>never</b>`}${true && html`<b>yes</b>`}`), "<b>yes</b>");
});

test("temperatures with decimal point", () => {
  assert.equal(fmtC(20.5), "20.5 °C");
  assert.equal(fmtC(17), "17 °C");
  assert.equal(fmtC(20.25), "20.3 °C");
  assert.equal(fmtC(null), "–");
});

test("password page escapes hidden fields and error message", async () => {
  const body = await passwordPage({
    title: "Test",
    intro: "Intro",
    button: "Go",
    hidden: { state: `"><script>` },
    error: "<b>Error</b>",
  }).text();
  assert.match(body, /value="&#34;&#62;&#60;script&#62;"/);
  assert.match(body, /&#60;b&#62;Error&#60;\/b&#62;/);
  assert.doesNotMatch(body, /<script>/);
});
