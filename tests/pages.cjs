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
  async "trophies, and what happens at a time"(b, n) {
    const game = { path: "/dev_hdd0/game/BLES00001", id: "BLES00001", title: "My Game", version: "01.00", kind: "game", modified: "20261201100000" };
    const cup = (id, more = {}) => ({ id, grade: "bronze", hidden: false, name: `Cup ${id}`, detail: `Do ${id}`, earned: false, at: null, picture: `/t/${id}.PNG`, ...more });
    let list = [];
    const { page, is, button, errors } = await open(b, n, "games?game=/dev_hdd0/game/BLES00001", {
      games: [game], game: { ...game, needs: null, category: "HG", content_id: null, starts: true, background: false }, picture: () => NO("none", 404), played: [],
      trophies: [{ user: "00000001", title: "My Game", trophies: [cup(0, { grade: "platinum" }), cup(1, { hidden: true }), cup(2, { earned: true, at: 1798000000000 }), ...[3, 4, 5, 6, 7].map((i) => cup(i))] }],
      tasks: ({ method, body }) => (method === "GET" ? list : (list = [{ id: "x", what: body.what, at: body.at, days: body.days }])),
    });
    is("how many", await see(page.getByText("1 of 8 earned (12 %)")), true);
    const rows = page.locator("li", { hasText: /^(Cup|A secret)/ });
    is("the earned one first, a secret stays one", [(await rows.first().innerText()).split("\n")[0], await page.getByText("A secret trophy").count(), await page.getByText("Cup 1").count()], ["Cup 2", 1, 0]);
    await button("Show all 8").click();
    is("all of them", await page.getByText("Cup 7").count(), 1);
    await page.evaluate(() => (location.hash = "#/console"));
    await button("Add a time").click();
    await page.getByLabel("Time", { exact: true }).fill("02:30");
    await page.getByLabel("What to do").selectOption("off");
    await button("Fri").click();
    await button("Add").click();
    is("a time", [await see(page.getByText("02:30")), list, errors], [true, [{ id: "x", what: "off", at: 150, days: [4] }], []]);
  },
  async "sound with no picture across repeated Remote Play sessions"(b, n) {
    const { page, is, button, errors } = await open(b, n, "play", {
      "remote-play/pairing": { slots: [], paired: 1, free: 5, missing: 0 },
    });
    let send;
    await page.routeWebSocket(/\/play\?/, (ws) => {
      send = () => {
        for (let i = 0; i < 210; i++) ws.send(Buffer.from([7, 0, 0, 0, 0, 0]));
        ws.send(JSON.stringify({ type: "reset" }));
      };
      ws.send(JSON.stringify({ type: "ready", picture: true, why: null }));
    });
    await button("Remote Play").click();
    await see(page.getByText("Waiting for the picture..."));
    send();
    await wait(250);
    is("one reset during startup is normal", await button("Remote Play").count(), 0);
    send();
    send();
    is("after repeated sound alone it explains the TV option", [await see(page.getByText(/may send sound without video/)), errors], [true, []]);
    await page.context().close();
  },
  async "remote play while a game runs"(b, n) {
    const game = { path: "/dev_hdd0/game/BLES00001", id: "BLES00001", title: "My Game", version: "01.00", kind: "game", modified: "20261201100000" };
    let running = { state: "game", id: "BLES00001", title: "My Game" };
    const { page, is, asked, errors, dialog } = await open(b, n, "play", {
      status: () => ({ ...status(), running }), games: [game], picture: () => NO("none", 404), "remote-play/pairing": { slots: [], paired: 1, free: 5, missing: 0 },
      close: () => ((running = { state: "menu", id: null, title: null }), {}),
    });
    const wants = [];
    await page.routeWebSocket(/\/play\?/, (ws) => (wants.push(/picture=true/.test(ws.url())), ws.send(JSON.stringify({ type: "ready", picture: true, why: null }))));
    await see(page.getByText("Ready for Remote Play, with sound."));
    await wait(600);
    await page.getByRole("button", { name: "Remote Play", exact: true }).click();
    is("it says what is in the way", [await see(dialog.getByText("My Game is running already")), wants.length], [true, 0]);
    await dialog.getByRole("button", { name: "Close it and start it here" }).click();
    for (let i = 0; i < 30 && !asked.some(([what]) => what === "start"); i++) await wait(100);
    is("closed, then Remote Play, then the game", [asked.filter(([what]) => ["close", "start"].includes(what)).map(([what]) => what), wants, errors], [["close", "start"], [true], []]);
  },
  async "messages to a phone, and a look into files"(b, n) {
    let now = { channels: [], events: { done: true, failed: true, hot: true } };
    const { page, is, button, dialog, errors, asked } = await open(b, n, "settings", {
      alerts: ({ method, body }) => (method === "GET" ? now : (now = { ...now, events: body })),
      "alerts/channels": ({ body }) => (now = { ...now, channels: [{ id: "x", service: body.service, at: "ntfy.sh/…opic" }] }),
      files: ({ path }) => folder(path, file("a.txt"), file("b.bin")), text: { text: "Hello\nfrom the PS3", whole: false },
      log: { lines: ["2026 one thing", "2026 another"] },
    });
    await button("Add a service").click();
    await dialog.getByLabel("Address").fill("https://ntfy.sh/my-topic");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    is("it is on the list without its secret", await see(page.getByText("ntfy.sh/…opic")), true);
    await page.getByRole("switch", { name: "The PS3 is too warm" }).click();
    await wait(300);
    is("about what", now.events, { done: true, failed: true, hot: false });
    await button("Send a test message: ntfy").click();
    is("a test", [await see(page.getByText("The test message was sent")), asked.at(-1)[0]], [true, "alerts/channels/x"]);
    await page.getByLabel("Text size").selectOption("125");
    is("larger", await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "20px");
    await page.evaluate(() => (location.hash = "#/files"));
    await page.getByRole("button", { name: /a\.txt/ }).first().click();
    is("a text", [await see(dialog.getByText("from the PS3")), await see(dialog.getByText("Only the beginning is shown."))], [true, true]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.evaluate(() => (location.hash = "#/bug-report"));
    await button("Show it").click();
    await page.getByRole("searchbox", { name: "Search in it" }).fill("ANOTHER");
    is("what happened", await page.locator("main pre").innerText(), "2026 another");
    is("no errors", errors, []);
  },
  async "sending: first, slower, and off at the end"(b, n) {
    const job = (id, status, more = {}) => ({ id, kind: "upload", console: "a", source: `/x/${id}.pkg`, dest: `/dev_hdd0/packages/${id}.pkg`, options: {}, status, message: null, created: 1, finished: null, turn: 0, files_total: 1, files_done: 0, skipped: 0, links: 0, bytes_total: 10, bytes_done: 1, current: null, bytes_per_second: 1, ...more });
    const jobs = [job("one", "running"), job("two", "queued"), job("three", "queued")];
    let [pace, off] = [{ limit: null, awake: true }, false];
    const { page, is, errors, all } = await open(b, n, "activity", {
      transfers: () => jobs, pace: ({ method, body }) => (method === "GET" ? pace : (pace = { ...pace, ...body })), "off-when-done": ({ method, body }) => ({ on: method === "GET" ? off : (off = body.on) }),
      "transfers/three/first": () => ((jobs[2].turn = -1), jobs[2]),
    });
    await page.getByRole("button", { name: "Send next: three.pkg" }).click();
    await page.getByRole("button", { name: "Send next: two.pkg" }).waitFor();
    is("it is before the other", await page.getByRole("button", { name: "Send next: three.pkg" }).count(), 0);
    await page.getByLabel("Speed limit").selectOption("1");
    await page.getByRole("switch", { name: /Turn the PS3 off/ }).click();
    is("what was chosen", [await see(page.getByText(/A minute after the last one/)), pace, off, errors], [true, { limit: 1000000, awake: true }, true, []]);
  },
  async "saves: an older state goes back"(b, n) {
    const save = (name, title) => ({ path: `/dev_hdd0/home/00000001/savedata/${name}`, user: "00000001", name, title, detail: "Level 3", modified: "20261224201500" });
    const state = (name, at) => ({ path: `/b/${at}/${name}`, at });
    const { page, is, asked, dialog, errors, all } = await open(b, n, "saves", {
      saves: { users: ["00000001"], saves: [save("A-1", "My Game")] }, picture: () => NO("none", 404), "saves/auto": null,
      "saves/kept": [
        { name: "A-1", user: "00000001", title: "My Game", detail: "Level 3", states: [state("A-1", "20261224201500"), state("A-1", "20261201120000")] },
        { name: "B-1", user: "00000001", title: "Deleted Game", detail: null, states: [state("B-1", "20261101120000")] },
      ],
      "saves/restore": ({ body }) => ((all.sent = body), { transfer: {} }),
    });
    is("when it was backed up", await see(page.getByText("Backed up: 2026-12-24 20:15")), true);
    is("also what is gone from the PS3", await see(page.getByText("Deleted Game")), true);
    await page.getByRole("button", { name: "Older states of My Game" }).click();
    await dialog.getByRole("radio", { name: /2026-12-01/ }).check();
    await dialog.locator("button").last().click();
    await wait(300);
    is("that one goes back, to its user", [all.sent, errors], [{ source: "/b/20261201120000/A-1", user: "00000001" }, []]);
  },
  async "files: names for people, search, sort, all at once"(b, n) {
    const one = (name, size, modified, dir = false) => ({ name, dir, size, modified, can_change: true });
    const { page, is, errors } = await open(b, n, "files", {
      files: ({ path }) => (path === "/" ? folder("/", file("dev_hdd0", true), file("dev_usb000", true)) : folder(path, one("PS3ISO", 0, "20260101000000", true), one("a.txt", 9, "20260101000000"), one("b.txt", 5, "20261201000000"))),
    });
    const rows = () => page.locator("main ul.card > li").evaluateAll((all) => all.map((li) => li.querySelector("[title]").title));
    await page.getByText("Disc images: PS3").waitFor();
    is("folders first", await rows(), ["PS3ISO", "a.txt", "b.txt"]);
    await page.getByRole("combobox", { name: "Sort" }).or(page.locator("main select")).first().selectOption("date");
    is("the newest first", await rows(), ["PS3ISO", "b.txt", "a.txt"]);
    await page.locator("main").getByRole("searchbox").fill("A.T");
    is("only what has the words", await rows(), ["a.txt"]);
    await page.getByRole("checkbox", { name: "Choose all" }).check();
    is("all that are shown are chosen", await see(page.getByText(/^1 (chosen|selected)/)), true);
    await page.getByRole("button", { name: "Drives" }).click();
    is("drives have names", [await see(page.getByText("Internal drive").last()), await see(page.getByText("USB drive 1"))], [true, true]);
    is("no errors", errors, []);
  },
  async "home: the newest games"(b, n) {
    const game = (i) => ({ path: `/dev_hdd0/game/BLES0000${i}`, id: `BLES0000${i}`, title: `Game ${i}`, version: "01.00", kind: "game", modified: `2026120${i}000000` });
    const { page, is, asked, errors } = await open(b, n, "home", { games: [1, 2, 3, 4, 5].map(game), picture: () => NO("none", 404) });
    const shelf = page.getByRole("region", { name: "Your games" });
    await shelf.getByText("Game 2").waitFor();
    is("four, the newest first", await shelf.locator("li p").allInnerTexts(), ["Game 5", "Game 4", "Game 3", "Game 2"]);
    await shelf.getByRole("button", { name: "Start: Game 5" }).click({ force: true });
    await page.locator("dialog[open]").getByRole("button", { name: "On the TV" }).click();
    await wait(300);
    is("and one press starts one", asked.filter(([what]) => what === "start").map(([, path]) => path), ["/dev_hdd0/game/BLES00005"]);
    is("no errors", errors, []);
  },
  async "saves by themselves, and choosing a folder"(b, n) {
    let plan = null;
    const inside = { "/home/me": ["Games", "Photos"], "/home/me/Games": ["PS3"], "/home/me/Games/New one": [] };
    const at = (p) => ({ path: p, parent: p.replace(/\/[^/]+$/, "") || "/", entries: inside[p].map((name, i) => ({ name, path: `${p}/${name}`, dir: true, size: 0, changed: 1798680000000 + i * 1e9 })) });
    const { page, is, button, dialog, errors, all } = await open(b, n, "saves", {
      places: [{ kind: "home", name: "me", path: "/home/me" }, { kind: "drive", name: "Stick", path: "/media/Stick" }],
      local: ({ path }) => at(path || "/home/me"),
      "local/mkdir": ({ body }) => ((inside[`${body.path}/${body.name}`] ??= []), { name: body.name, path: `${body.path}/${body.name}`, dir: true, size: 0 }),
      "saves/auto": ({ method, body }) => (method === "GET" ? plan : ((plan = body.folder && { folder: body.folder, looked: null, problem: null }), { plan, started: 2 })),
    });
    await button("Turn on").click();
    is("one press is enough", await see(page.getByText("Saves that changed are copied to /home/me/PS3Upload saves.")), true);
    await button("Back up now").click();
    is("and again when wanted", await see(page.getByText("2 saves are being copied")), true);
    await button("Choose a folder…").click();
    const where = dialog.getByText(/^Chosen folder/);
    await dialog.getByRole("button", { name: /^Photos/ }).waitFor();
    await dialog.getByRole("searchbox").fill("gam");
    is("only what has the words", [await dialog.getByRole("button", { name: /^Games/ }).count(), await dialog.getByRole("button", { name: /^Photos/ }).count()], [1, 0]);
    await dialog.getByRole("button", { name: /^Games/ }).click();
    await dialog.getByRole("button", { name: /^PS3/ }).waitFor();
    is("the words are gone in the next folder", [await dialog.getByRole("searchbox").inputValue(), await where.innerText()], ["", "Chosen folder: /home/me/Games"]);
    await dialog.getByRole("button", { name: "New folder", exact: true }).click();
    await dialog.getByRole("textbox", { name: "New folder" }).fill("New one");
    await page.keyboard.press("Enter");
    is("a new folder opens", await see(dialog.getByText("Chosen folder: /home/me/Games/New one")), true);
    await dialog.getByRole("navigation").getByRole("button", { name: "Games" }).click();
    is("the way leads back", await see(dialog.getByText("Chosen folder: /home/me/Games", { exact: true })), true);
    await dialog.getByRole("button", { name: /You can type another one/ }).click();
    await page.keyboard.press("Escape");
    is("Esc leaves the path, not the window", await dialog.count(), 1);
    await dialog.getByRole("button", { name: "Back up here" }).click();
    is("it goes there", await see(page.getByText("Saves that changed are copied to /home/me/Games.")), true);
    await button("Choose a folder…").click();
    is("and is offered the next time", await see(dialog.getByRole("button", { name: "Games", exact: true })), true);
    is("no errors", errors, []);
  },
  async "staying in the menu bar"(b, n) {
    let now = { can: true, available: true, mac: true, close: false, minimize: false, show: "", quit: "" };
    const { page, is, errors } = await open(b, n, "settings", { window: ({ method, body }) => (method === "GET" ? now : (now = { ...now, ...body })) });
    await page.getByRole("switch", { name: /menu bar/ }).click();
    await wait(300);
    is("it is asked for, with the menu's words", [now.close, now.show, now.quit], [true, "Show PS3Upload", "Quit PS3Upload"]);
    now = { ...now, can: false };
    await page.reload();
    await page.getByRole("heading", { name: "Appearance" }).waitFor();
    await wait(300);
    is("only in the desktop app", [await page.getByRole("switch", { name: /menu bar/ }).count(), errors], [0, []]);
  },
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
  async "a disc that can send sound alone offers the TV before starting"(b, n) {
    const path = "/dev_hdd0/PS3ISO/BCUS98362.iso";
    const disc = { path, name: "a", system: "ps3", size: 5, modified: "2026-12-01 10:00", files: [path] };
    const { page, is, button, dialog, asked } = await open(b, n, "games", {
      games: [], discs: [disc], picture: () => NO("none", 404),
      disc: { system: "ps3", id: "BCUS98362", title: "My Disc", version: "01.00", encrypted: false },
    });
    await button("My Disc").click();
    await button("Start and play here").click();
    is("the warning appears before launch", [await see(dialog.getByText(/may send sound without video/)), asked.some(([what]) => what === "start")], [true, false]);
    await dialog.getByRole("button", { name: "On the TV" }).click();
    await wait(300);
    is("the TV choice starts that disc", asked.filter(([what]) => what === "start").map(([, p]) => p), [path]);
    await page.context().close();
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
    await dialog.getByText("USB drive 1").click();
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
    is("nothing of the first one is there", [await page.getByText("This one says no").count(), await page.locator("main nav").textContent()], [0, "DrivesInternal drive"]);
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
