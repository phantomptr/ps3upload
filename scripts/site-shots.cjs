// The browser's half of site-shots.py: node site-shots.cjs <engine> <folder for the pictures> <folder to send> [name...]
const { chromium } = require("playwright");
const [base, out, send, ...only] = process.argv.slice(2);
const want = (name) => !only.length || only.some((o) => name.startsWith(o));

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  const open = async (theme, options) => {
    const context = await browser.newContext({ colorScheme: theme, reducedMotion: "reduce", ...options });
    // An address like at home instead of this computer's.
    await context.route("**/api/**", async (route) => {
      if (route.request().resourceType() === "image") return route.continue();
      const answer = await route.fetch().catch(() => null);
      if (!answer) return route.abort().catch(() => {});
      const type = answer.headers()["content-type"] ?? "";
      if (!type.includes("json")) return route.fulfill({ response: answer });
      const body = (await answer.text()).replaceAll('"127.0.0.1"', '"192.168.1.30"').replaceAll('"name":"PS3"', '"name":"Living Room PS3"');
      return route.fulfill({ response: answer, body });
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };
  const go = async (page, screen, wait = 1200) => {
    await page.goto(`${base}/#/${screen}`);
    await page.waitForTimeout(wait);
  };
  const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png` });
  const play = async (page) => {
    await go(page, "play", 1500);
    await page.getByRole("button", { name: "Remote Play", exact: true }).click();
    await page.waitForSelector("canvas:not(.invisible)", { timeout: 15000 });
    await page.waitForTimeout(1500);
  };
  const stop = async (page) => {
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.waitForTimeout(500);
  };

  const wide = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 };
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const post = (path, body) => fetch(`${base}/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${await r.text()}`); return r.json(); });

  for (const theme of ["dark", "light"]) {
    const page = await open(theme, wide);
    for (const screen of ["home", "games", "saves", "console"]) {
      if (want(screen)) { await go(page, screen, screen === "games" ? 2000 : 1300); await shot(page, `${screen}-${theme}`); }
    }
    if (want("game-page")) { await go(page, "games?game=/dev_hdd0/game/BLES90008", 2500); await shot(page, `game-page-${theme}`); }
    if (want("storage")) { await go(page, "storage", 3000); await shot(page, `storage-${theme}`); }
    if (want("play")) { await play(page); await shot(page, `play-${theme}`); await stop(page); }
    await page.context().close();
    const small = await open(theme, phone);
    for (const screen of ["home", "games"]) {
      if (want(`phone-${screen}`)) { await go(small, screen, 1500); await shot(small, `phone-${screen}-${theme}`); }
    }
    await small.context().close();
  }
  if (want("phone-play")) {
    for (const [name, viewport] of [["upright", { width: 390, height: 844 }]]) {
      const small = await open("dark", { ...phone, viewport });
      await play(small);
      await small.waitForTimeout(2500); // the bar over the picture hides
      await shot(small, `phone-play-${name}`);
      await small.context().close();
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
