import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tidy } from "./supporters.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the app and the website thank the same people, in no order of what they gave", () => {
  const list = JSON.parse(read("client/src/data/supporters.json"));
  assert.deepEqual(JSON.parse(read("site/supporters.json")), list);
  assert.deepEqual(Object.keys(list).sort(), ["anonymous", "names"]);
  assert.deepEqual(tidy({ names: list.names.toReversed(), anonymous: list.anonymous }), list);
});

test("the website has the same heart", () => {
  for (const f of ["starHeart.js", "thanksSky.css"]) assert.equal(read(`site/${f}`), read(`client/src/thanks/${f}`), f);
});

test("something else is not taken", () => {
  assert.throws(() => tidy({ names: [], anonymous: 0 }));
  assert.deepEqual(tidy({ names: ["b", " a ", "", "b"], anonymous: 1 }), { names: ["a", "b"], anonymous: 1 });
});
