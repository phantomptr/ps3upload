// The app's screens when the PS3 or the engine is slow, says no or is gone: on the real page, in Chrome and in Safari's engine.
// No engine and no PS3: this file answers for them. About 20 seconds.
//
//     (cd client && npm run build) && NODE_PATH=<node_modules with playwright> node tests/pages.cjs
const { chromium, webkit } = require("playwright");
const fs = require("fs");
const path = require("path");
const DIST = process.env.DIST ?? path.join(__dirname, "../client/dist");
const ORIGIN = "http://localhost:5312"; // nothing listens there: every answer is made below
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;

const PS3 = (id, name) => ({ id, name, host: `${id}.test`, ftp_port: 21, http_port: 80, has_password: false });
const file = (name, dir = false) => ({ name, dir, size: 5, modified: "2026-12-01 10:00", can_change: true });
const folder = (path, ...entries) => ({ path, can_add: path !== "/", entries });
const status = (cpu_c = 60) => ({
  helper: "9.9.9", webman: null, firmware: "4.93", game: null, uptime: null, runtime: null,
  sensors: { cpu_c, rsx_c: cpu_c, fan_percent: 30, fan_taken: false },
  volumes: [{ path: "/dev_hdd0", free: 5e10 }, { path: "/dev_usb000", free: 1e10 }],
  web_commands: true, can_install: true, starts_with_ps3: false, running: { state: "menu", id: null, title: null }, disc: null,
  fan: { choice: "auto", holder: "ps3", keep: null, trouble: false },
  clock: { state: "right", minutes: 0, shown: 0, world: 0, zone: 0, itself: false, mended: false, keep: false, ended: false },
});
const NO = (why = "The PS3 did not answer in time", code = 502) => ({ code, json: { error: why } });

/** `says[path]`: what the engine answers there: a value, or a function of the request, which may wait or answer `GONE`. */
const GONE = Symbol("gone");
async function open(browser, name, screen, says = {}, at = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  await context.addInitScript((at) => {
    localStorage.setItem("ps3upload.language", "en");
    for (const [k, v] of Object.entries(at)) localStorage.setItem(k, v);
  }, at);
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const is = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? "ok " : "BAD"} ${name}: ${what}${ok ? "" : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
  };
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const asked = [];
  const all = {
    version: { version: "0.0.1", private: false }, transfers: [], consoles: [PS3("a", "Living room"), PS3("b", "Bedroom")],
    status: status(), games: [], discs: [], saves: { users: ["00000001"], saves: [] }, leftovers: [], updates: null, places: [],
    local: folder("/home/me"), size: { bytes: 5, files: 1, folders: 0, whole: true }, speed: { bytes_per_second: null }, "local/size": { bytes: 5, files: 1 }, ...says,
  };
  await page.route((u) => u.origin !== ORIGIN, (route) => route.fulfill({ json: { tag_name: "v0.0.1" } }));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) {
      let served = path.join(DIST, url.pathname);
      if (!fs.existsSync(served) || fs.statSync(served).isDirectory()) served = path.join(DIST, "index.html");
      return route.fulfill({ body: fs.readFileSync(served), contentType: TYPES[path.extname(served)] ?? "application/octet-stream" });
    }
    const [, on, rest] = /^\/api\/(?:consoles\/([^/]+)\/)?(.*)$/.exec(url.pathname);
    const body = request.postData() && /json/.test(request.headers()["content-type"] ?? "") ? request.postDataJSON() : null;
    const q = { on, path: url.searchParams.get("path") ?? body?.path, method: request.method(), body };
    if (q.method !== "GET") asked.push([rest, q.path ?? body?.source ?? body?.from ?? null, ...(on ? [on] : [])]);
    const answer = typeof all[rest] === "function" ? await all[rest](q) : all[rest];
    if (answer === GONE) return route.abort().catch(() => undefined);
    return route.fulfill(answer?.code ? { status: answer.code, json: answer.json } : { json: answer === undefined ? {} : answer }).catch(() => undefined);
  });
  await page.goto(`${ORIGIN}/#/${screen}`);
  await page.waitForSelector("main h1, main .card");
  const button = (name, exact = true) => page.getByRole("button", { name, exact });
  return { page, is, asked, errors, button, dialog: page.locator("dialog[open]"), all };
}
const see = async (locator) => locator.first().waitFor({ timeout: 4000 }).then(() => true, () => false);

const TESTS = {
  async "plugins: what was started last, one used before, a new one"(b, n) {
    const mine = { name: "mine.sprx", path: "/home/me/mine.sprx" };
    let known = { last: null, used: [mine] };
    let refuse = false;
    const { page, is, asked, button, dialog, errors } = await open(b, n, "payloads", {
      run: ({ method, path }) => {
        if (method === "GET") return known;
        if (refuse) return ((known = { ...known, last: null }), NO("The PS3 did not start it (0x80010004)", 502));
        known = { ...known, last: path ? { name: path.split("/").pop(), path, at: 1798680000000 } : null };
        return {};
      },
      inbox: { name: "dropped.sprx", dir: false, size: 1, path: "/inbox/dropped.sprx" },
      local: folder("/home/me", { ...file("new.sprx"), path: "/home/me/new.sprx" }, { ...file("other.txt"), path: "/home/me/other.txt" }),
    });
    is("nothing was started", await see(page.getByText("No plugin was started from here.")), true);
    is("nothing to stop", await button("Stop").count(), 0);
    await button("Run: mine.sprx").click();
    is("it says what runs", await see(page.getByText("mine.sprx runs on the PS3.")), true);
    is("since when", await see(page.getByText(/^Started .*It runs until the PS3 restarts/)), true);
    await button("Stop").click();
    is("stopped", await see(page.getByText("No plugin was started from here.")), true);
    await button("Choose a file…").click();
    is("only plugins", await dialog.getByText("other.txt").count(), 0);
    await dialog.getByLabel("new.sprx").check();
    refuse = true;
    await dialog.getByRole("button", { name: "Run", exact: true }).click();
    is("why it failed is in the window", await see(dialog.getByText(/0x80010004/)), true);
    refuse = false;
    await dialog.getByRole("button", { name: "Run", exact: true }).click();
    is("the window closes", await dialog.waitFor({ state: "detached" }).then(() => true, () => false), true);
    is("what was asked for", asked.map(([, path]) => path), [mine.path, null, "/home/me/new.sprx", "/home/me/new.sprx"]);
    await page.evaluate(() => {
      const files = new DataTransfer();
      files.items.add(new File(["x"], "dropped.sprx"));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: files, cancelable: true }));
    });
    is("a dropped one is asked about first", await see(dialog.getByText("Run dropped.sprx on the PS3?")), true);
    is("no errors", errors, []);
  },
  async "a background that cannot be shown"(b, n) {
    const game = { path: "/dev_hdd0/game/BLES00001", id: "BLES00001", title: "My Game", version: "01.00", kind: "game", modified: "2026-12-01 10:00" };
    const data = { ...game, path: "/dev_hdd0/game/BLES00001DATA", id: "BLES00001DATA", title: "My Data", kind: "data" };
    const { page, is, errors } = await open(b, n, "games", {
      games: [game, data], game: { ...game, needs: null, category: "HG", content_id: null, starts: true, background: true }, picture: () => NO("none", 404),
    });
    await page.getByRole("button", { name: "My Game", exact: true }).click();
    await page.getByRole("heading", { name: "My Game" }).waitFor();
    await wait(500);
    await page.getByRole("button", { name: /My Data/ }).click();
    await wait(300);
    is("the page is still there", [await page.getByRole("heading", { name: "My Data" }).count(), errors], [1, []]);
  },
  async "start and play here"(b, n) {
    const game = { path: "/dev_hdd0/game/BLES00001", id: "BLES00001", title: "My Game", version: "01.00", kind: "game", modified: "2026-12-01 10:00" };
    for (const picture of [true, false]) {
      const { page, is, asked, button } = await open(b, n, "games", {
        games: [game], game: { ...game, needs: null, category: "HG", content_id: null, starts: true, background: false }, picture: () => NO("none", 404),
      });
      let tell;
      await page.routeWebSocket(/\/play\?/, (ws) => (tell = (m) => ws.send(JSON.stringify(m))));
      const started = () => asked.filter(([what]) => what === "start").map(([, path]) => path);
      await button("My Game").click();
      await button("Start and play here").click();
      await wait(500);
      is("nothing starts before Remote Play is there", [started(), new URL(page.url()).hash], [[], "#/play"]);
      tell({ type: "ready", picture, why: picture ? null : "Not paired yet" });
      await wait(500);
      if (picture) is("then the game starts", started(), [game.path]);
      else is("without it the game does not start, and it says why", [started(), await see(page.getByText("Not paired yet"))], [[], true]);
      await page.context().close();
    }
  },
  async "an update starts the disc it belongs to"(b, n) {
    const data = { path: "/dev_hdd0/game/BLES00001", id: "BLES00001", title: "My Update", version: "01.84", kind: "data", modified: "2026-12-01 10:00" };
    const disc = { path: "/dev_hdd0/PS3ISO/a.iso", name: "a", system: "ps3", size: 5, modified: "2026-12-01 10:00", files: ["/dev_hdd0/PS3ISO/a.iso"] };
    const { page, is, asked, button } = await open(b, n, "games", {
      games: [data], discs: [disc], game: { ...data, needs: null, category: "GD", content_id: null, starts: false, background: false }, picture: () => NO("none", 404),
      disc: ({ method }) => (method === "GET" ? { system: "ps3", id: "BLES00001", title: "My Disc", version: "01.00", encrypted: false } : {}),
    });
    await page.getByRole("button", { name: "My Disc", exact: true }).waitFor();
    const update = page.getByRole("button", { name: /^My Update/ });
    is("All shows the playable disc without a second card for its update", await update.count(), 0);
    is("and no list of its own", await page.getByRole("button", { name: /^Updates and data/ }).count(), 0);
    is("with the version that plays", await see(page.getByText(/^BLES00001 · v/)), true);
    await page.getByRole("button", { name: "My Disc", exact: true }).click();
    await update.first().click();
    await button("Start").click();
    await wait(300);
    is("the disc is asked for", asked.filter(([what]) => what === "start").map(([, path]) => path), [disc.path]);
  },
  async "the engine is gone"(b, n) {
    let gone = false;
    const { page, is, button, dialog } = await open(b, n, "files", { files: ({ path }) => (gone ? GONE : folder(path, file("x"), file("y", true))), delete: () => GONE });
    await button("More for x").click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    is("a failed delete says so", await see(dialog.getByRole("alert").getByText("engine does not answer")), true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    gone = true;
    await page.locator("main li button", { hasText: "y" }).first().click();
    is("a folder that does not open says so", await see(button("Try again")), true);
  },
  async "a slow folder where something is copied to"(b, n) {
    const { page, is, dialog } = await open(b, n, "files", {
      files: async ({ path }) => {
        if (path === "/") return folder("/", file("dev_hdd0", true), file("dev_usb000", true));
        if (path === "/dev_usb000/slow") return await wait(900), folder(path, file("other"));
        return path === "/dev_usb000" ? folder(path, file("slow", true), file("x")) : folder(path, file("x"));
      },
    });
    await page.getByRole("button", { name: "More for x" }).click();
    await page.getByRole("menuitem", { name: "Copy on the PS3" }).click();
    await dialog.getByText("dev_usb000").click();
    await dialog.getByText("slow").click();
    await dialog.getByRole("button", { name: /up/i }).click();
    await wait(1300);
    is("it still knows what is in the open one", await dialog.locator("footer, div").last().getByRole("button").last().textContent(), "Replace");
  },
  async "nobody knows what is there already"(b, n) {
    const { is, asked, dialog, page } = await open(b, n, "send", { files: () => NO(), local: { path: "/home/me", entries: [{ name: "a.pkg", path: "/home/me/a.pkg", dir: false, size: 5 }] } });
    await page.goto(`${ORIGIN}/#/send?open=package`);
    if (!(await dialog.count())) await page.getByRole("button", { name: /package/i }).first().click();
    await dialog.getByText("a.pkg").click();
    await dialog.locator("button", { hasText: "Send" }).last().click();
    is("it is not sent, and says why", [await see(dialog.getByRole("alert")), asked.filter(([what]) => what === "transfers")], [true, []]);
  },
  async "one of three cannot be deleted"(b, n) {
    let there = ["x", "y", "z"];
    const { page, is, asked, dialog, button } = await open(b, n, "files", {
      files: ({ path }) => folder(path, ...there.map((f) => file(f))),
      delete: ({ path }) => (path.endsWith("y") && asked.length < 3 ? NO() : ((there = there.filter((f) => !path.endsWith(f))), {})),
    });
    for (const f of there) await page.getByRole("checkbox", { name: new RegExp(` ${f}$|^${f}`) }).or(page.locator("main li", { hasText: f }).getByRole("checkbox")).first().check();
    await button("Delete").click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    is("it says so", await see(dialog.getByRole("alert")), true);
    await dialog.getByRole("button", { name: "Delete" }).click();
    await dialog.waitFor({ state: "detached" });
    is("again takes only what is left", asked.map(([, p]) => p.at(-1)).join(""), "xyyz");
  },
  async "cancel while it deletes"(b, n) {
    const { page, is, dialog, button } = await open(b, n, "files", { files: ({ path }) => folder(path, file("x")), delete: async () => (await wait(700), {}) });
    // By the keyboard: Safari gives a button no focus when it is clicked.
    await button("More for x").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await wait(100);
    await page.keyboard.press("Escape");
    is("it stays until it is done", [await dialog.count(), await dialog.getByRole("button", { name: "Cancel" }).isDisabled()], [1, true]);
    await dialog.waitFor({ state: "detached" });
    is("and the focus is where it was", await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "More for x");
  },
  async "a folder with 5000 files"(b, n) {
    const { page, is } = await open(b, n, "files", { files: ({ path }) => folder(path, ...Array.from({ length: 5000 }, (_, i) => file(`f${`${i}`.padStart(4, "0")}`))) });
    await page.getByText("f0000").waitFor();
    const nodes = await page.evaluate(() => document.querySelectorAll("*").length);
    is("the page stays small", nodes < 9000 || nodes, true);
    for (let i = 0; i < 60 && !(await page.getByText("f4999").count()); i++) {
      await page.evaluate(() => document.querySelector("main").scrollTo(0, 1e9));
      await wait(40);
    }
    is("and gets to its end", await page.getByText("f4999").count(), 1);
  },
  async "sizes nobody can tell"(b, n) {
    const { page, is } = await open(b, n, "storage", { size: ({ path }) => (path === "/dev_hdd0/game" ? { bytes: 7e9, files: 1, folders: 1, whole: true } : path === "/dev_hdd0/video" ? NO("This folder is not there: /dev_hdd0/video", 404) : NO()) });
    await wait(700);
    const of = (name) => page.locator("main li button", { hasText: name }).first().locator("bdi").textContent();
    is("– is not 0 B", [await of("Games"), await of("Video"), await of("Music")], ["7.0 GB", "0 B", "–"]);
  },
  async "tidying up fails"(b, n) {
    const left = [{ kind: "package", path: "/dev_hdd0/packages/a.pkg", name: "a.pkg", size: 5, modified: "2026-12-01 10:00" }];
    const { page, is, dialog } = await open(b, n, "storage", { leftovers: ({ method }) => (method === "GET" ? left : NO()) });
    await page.getByText("a.pkg").click();
    await page.locator("main button", { hasText: "Delete" }).last().click();
    const title = await dialog.locator("h1").textContent();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await see(dialog.getByRole("alert"));
    await wait(300);
    is("the question stays the same", await dialog.locator("h1").textContent(), title);
  },
  async "another PS3 is chosen"(b, n) {
    const { page, is } = await open(b, n, "files", {
      files: ({ path, on }) => folder(path, file(`${on}.pkg`), file("deep", true)),
      install: async () => (await wait(500), NO("This one says no")),
      status: ({ on }) => status(on === "a" ? 77 : 44),
    });
    await page.locator("main li button", { hasText: "deep" }).click();
    await page.getByRole("button", { name: "Install: a.pkg" }).click();
    await page.getByRole("button", { name: /Bedroom/ }).last().click();
    await page.getByText("b.pkg").waitFor();
    await wait(700);
    is("nothing of the first one is there", [await page.getByText("This one says no").count(), await page.locator("main nav").textContent()], [0, "Drivesdev_hdd0"]);
  },
  async "the list of PS3s closes"(b, n) {
    const { page, is } = await open(b, n, "home");
    const open_ = page.locator("aside button[aria-expanded]").first();
    await open_.click();
    await page.keyboard.press("Escape");
    const first = await open_.getAttribute("aria-expanded");
    await open_.click();
    await page.locator("main h1").first().click();
    is("by Esc and by a click elsewhere", [first, await open_.getAttribute("aria-expanded")], ["false", "false"]);
  },
  async "a Russian keyboard"(b, n) {
    const { page, is, dialog } = await open(b, n, "home");
    await page.evaluate(() => {
      const mac = /Mac/.test(navigator.platform);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "л", code: "KeyK", metaKey: mac, ctrlKey: !mac }));
    });
    is("finds the search too", await see(dialog), true);
  },
  async "an update found yesterday"(b, n) {
    const { page, is } = await open(b, n, "home", {}, { "ps3upload.update": `${Date.now() - 1000}`, "ps3upload.update.found": "0.0.9" });
    is("is still told", await see(page.locator("aside [role=img]")), true);
  },
};

(async () => {
  const only = process.argv[2];
  const browsers = await Promise.all([chromium.launch({ channel: "chrome" }), webkit.launch()]);
  await Promise.all(
    browsers.map(async (browser, i) => {
      for (const [name, test] of Object.entries(TESTS)) {
        if (only && !name.includes(only)) continue;
        await test(browser, `${i ? "Safari" : "Chrome"}, ${name}`).catch((e) => (bad++, console.log(`BAD ${i ? "Safari" : "Chrome"}, ${name}: ${e.message.split("\n").slice(0, 3).join(" ")}`)));
      }
      await browser.close();
    }),
  );
  console.log(bad ? `${bad} BAD` : "all right");
  process.exit(bad ? 1 : 0);
})();
