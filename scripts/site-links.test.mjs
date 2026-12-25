// Every link and picture of the website names a file it has, and every #anchor an id on that page.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { page } from "./site-faq.mjs";

const site = fileURLToPath(new URL("../site/", import.meta.url));
const pages = { "index.html": readFileSync(path.join(site, "index.html"), "utf8"), "faq/index.html": page() };
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

for (const [name, html] of Object.entries(pages)) {
  test(`${name}: its links`, () => {
    const all = [...ids(html)];
    assert.equal(all.length, [...html.matchAll(/\sid="/g)].length, "an id is there twice");
    for (const [, link] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      assert.ok(!link.startsWith("/"), `${link}: the site is not at its server's root`);
      const [file, hash] = link.split("#");
      let to = file ? path.posix.join(path.posix.dirname(name), file) : name;
      if (to === "." || to.endsWith("/")) to = path.posix.join(to, "index.html");
      assert.ok(to in pages || existsSync(path.join(site, to)), `${link}: no such file`);
      if (hash) assert.ok(ids(pages[to]).has(hash), `${link}: no such place`);
    }
    for (const [, shot] of html.matchAll(/data-shot="([^"]+)"/g)) {
      for (const theme of ["light", "dark"]) assert.ok(existsSync(path.join(site, `assets/shots/${shot}-${theme}.webp`)), `${shot}-${theme}`);
    }
  });
}

test("FAQ.md cannot bring its own HTML or scripts", async () => {
  const { renderFaq } = await import("./site-faq.mjs");
  const html = renderFaq("# F\n\n## A <b>?\n\n<script>x</script> [a](javascript:x) [b](https://example.com)\n");
  assert.ok(!/<script|javascript:|<b>/i.test(html), html);
  assert.ok(html.includes('<a href="https://example.com">b</a>'));
});
