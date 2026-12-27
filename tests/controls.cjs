// Plays with keys, made-up controllers, fingers and the mouse on the real page in Chrome, and looks at what is sent to the
// PS3. No engine and no PS3: this file answers for them. About 20 seconds.
//
//     (cd client && npm run build) && NODE_PATH=<node_modules with playwright> node tests/controls.cjs [FOLDER for pictures]
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const DIST = path.join(__dirname, "../client/dist");
const [out] = process.argv.slice(2);
const ORIGIN = "http://localhost:5311"; // nothing listens there: every answer is made below
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const REST = "0,0,0,128,128,128,128";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const is = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${what}${ok ? "" : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
};

function answer(route) {
  const { pathname } = new URL(route.request().url());
  if (pathname.startsWith("/api/")) {
    const what = pathname.slice(5);
    if (what === "version") return route.fulfill({ json: { version: "0.0.1", private: false } });
    if (what === "transfers") return route.fulfill({ json: [] });
    if (what === "consoles") return route.fulfill({ json: [{ id: "a", name: "Living room", host: "ps3.test", ftp_port: 21, http_port: 80, has_password: false }] });
    if (what.endsWith("/pairing")) return route.fulfill({ json: { slots: [], paired: 1, free: 5, missing: 0 } });
    return route.fulfill({ json: { volumes: [], running: null, helper: true } });
  }
  let file = path.join(DIST, pathname);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, "index.html");
  return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] ?? "application/octet-stream" });
}

async function open(browser, { width = 1280, height = 1400, touch = false, controls = null, play = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, colorScheme: "dark", reducedMotion: "reduce" });
  await context.addInitScript((controls) => {
    localStorage.setItem("ps3upload.language", "en");
    if (controls) localStorage.setItem("ps3upload.controls", JSON.stringify(controls));
    window.pads = [];
    navigator.getGamepads = () => window.pads;
    window.plug = (id, mapping) =>
      (window.pads = [{ id, index: 0, connected: true, mapping, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }]);
    window.set = (button, on) => (window.pads[0].buttons[button] = { pressed: on, value: on ? 1 : 0 });
  }, controls);
  const page = await context.newPage();
  page.on("pageerror", (e) => is("no error on the page", e.message, ""));
  const sent = [];
  // The page looks for a new version by itself.
  await page.route((u) => u.origin !== ORIGIN, (route) => route.fulfill({ json: { tag_name: "v0.0.1" } }));
  await page.route(`${ORIGIN}/**`, answer);
  await page.routeWebSocket(/\/play\?/, (ws) => {
    ws.onMessage((m) => typeof m !== "string" && sent.push([...m].join()));
    setTimeout(() => ws.send(JSON.stringify({ type: "ready", picture: false })), 50);
  });
  await page.goto(`${ORIGIN}/#/play`);
  await page.waitForSelector("details");
  if (play) {
    await page.getByRole("button", { name: "Control only" }).click();
    await wait(400);
  }
  const now = async (what, want) => {
    await wait(50);
    is(what, sent.at(-1), want);
  };
  const cdp = touch && (await context.newCDPSession(page));
  const fingers = (type, ...at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  const shot = (name) => out && page.screenshot({ path: path.join(out, `${name}.png`) });
  return { page, sent, now, fingers, shot };
}
const middle = async (locator) => {
  const b = await locator.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};

async function keys(browser) {
  const { page, sent, now, shot } = await open(browser, { play: false });
  await page.getByText("Keys").first().click();
  // By the keyboard alone.
  await page.getByRole("button", { name: /^△:/ }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  is("△ is on the space bar", await page.getByRole("button", { name: /^△:/ }).getAttribute("aria-label"), "△: Space. Change it");
  await shot("keys");
  await page.getByRole("button", { name: "Control only" }).click();
  await wait(400);
  await now("at rest", REST);
  await page.keyboard.down("Space");
  await now("the new key", "0,16,0,128,128,128,128");
  await page.keyboard.up("Space");
  await page.keyboard.down("KeyW");
  await now("a stick", "0,0,0,128,0,128,128");
  await page.keyboard.down("Control");
  await page.keyboard.up("KeyW");
  await now("let go while Ctrl is held", REST);
  await page.keyboard.up("Control");
  await page.keyboard.down("KeyX");
  await page.keyboard.down("Meta");
  await now("Cmd lets everything go", REST);
  await page.keyboard.up("Meta");
  await page.keyboard.up("KeyX");
  await page.keyboard.down("KeyD");
  await page.keyboard.press("ControlOrMeta+k");
  await now("at rest under the search", REST);
  const before = sent.length;
  await page.keyboard.up("KeyD");
  await page.keyboard.type("wasd x");
  is("typed into the search, not into the game", [await page.locator("dialog[open] input").inputValue(), sent.length - before], ["wasd x", 0]);
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window.plug("Good pad (STANDARD GAMEPAD)", "standard"), window.set(0, true)));
  await now("a controller", "0,64,0,128,128,128,128");
  await page.evaluate(() => (window.pads = [null]));
  await now("it is pulled out", REST);
  // To Stop and back by the keyboard alone.
  await page.keyboard.press("Shift+Tab");
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  is("Shift and Tab reach Stop", await focused(), "Stop");
  await page.keyboard.press("Shift+Tab");
  is("and the one before", await focused(), "PS");
  await page.keyboard.down("KeyW");
  await now("meanwhile no key plays", REST);
  await page.keyboard.up("KeyW");
  await page.keyboard.press("Escape");
  await page.keyboard.down("KeyW");
  await now("Esc goes back to the game", "0,0,0,128,0,128,128");
  await page.keyboard.up("KeyW");
  await wait(50);
  const at = sent.length;
  await page.getByRole("button", { name: "PS", exact: true }).first().click();
  await wait(200);
  is("the PS button", sent.slice(at), ["0,0,1,128,128,128,128", REST]);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await wait(100);
  is("Stop by the keyboard", await page.getByRole("button", { name: "Control only" }).count(), 1);
  await page.context().close();
}

async function controller(browser) {
  const { page, now, shot } = await open(browser, { play: false });
  await page.evaluate(() => window.plug("Some USB pad (Vendor: 1234 Product: 5678)", ""));
  await page.getByText("Controllers", { exact: true }).click();
  await page.getByRole("button", { name: "Set the buttons" }).click();
  const asked = page.getByRole("status").filter({ hasText: /Press|Push/ });
  is("asks for the first", await asked.innerText(), "Press ✕");
  await wait(50);
  await page.evaluate(() => window.set(9, true));
  await wait(60);
  is("then for the next", await asked.innerText(), "Press ○");
  await page.evaluate(() => window.set(9, false));
  await shot("set-the-buttons");
  for (let i = 0; i < 20; i++) await page.getByRole("button", { name: "Skip" }).click();
  await page.getByRole("button", { name: "Dead zones" }).click();
  await page.evaluate(() => (window.pads[0].axes[0] = 0.3));
  await page.getByRole("slider", { name: "Left stick" }).fill("35");
  await wait(60);
  is("tells how far out it is", await page.getByText("Now 30 %: counts as let go").count(), 1);
  await shot("dead-zones");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Control only" }).click();
  await wait(400);
  await page.evaluate(() => window.set(9, true));
  await now("plays as it was set", "0,64,0,128,128,128,128");
  await page.evaluate(() => window.plug("Odd pad", ""));
  await wait(1200);
  await page.evaluate(() => window.set(1, true));
  await now("an unknown one plays too", "0,32,0,128,128,128,128");
  is("and the page says so", await page.getByText("PS3Upload does not know this controller").count(), 1);
  await page.context().close();
}

async function touching(browser) {
  const { page, now, fingers, shot } = await open(browser, { width: 844, height: 390, touch: true, controls: { screen: { float: true } } });
  const [x, y] = await middle(page.locator('[data-part="dpad"]'));
  await fingers("touchStart", [x, y - 40]);
  await now("up", "16,0,0,128,128,128,128");
  await fingers("touchMove", [x + 40, y - 40]);
  await now("rolls to up and right", "48,0,0,128,128,128,128");
  await fingers("touchEnd");
  await now("let go", REST);
  await fingers("touchStart", [330, 200]);
  await fingers("touchMove", [430, 200]);
  await now("the left stick is where the thumb landed", "0,0,0,255,128,128,128");
  is("and is drawn there", Math.round((await middle(page.locator('[data-part="lstick"]')))[0]), 330);
  await fingers("touchStart", [430, 200], await middle(page.getByRole("button", { name: "Cross" })));
  await now("with another finger", "0,64,0,255,128,128,128");
  await shot("sideways");
  await fingers("touchEnd");
  await now("both let go", REST);
  // The controller on the screen goes away with a finger on it.
  await fingers("touchStart", [430, 200], await middle(page.getByRole("button", { name: "Cross" })));
  await wait(50);
  await page.evaluate(() => window.plug("Good pad (STANDARD GAMEPAD)", "standard"));
  await wait(1200);
  is("a controller takes its place", await page.locator("[data-layout]").count(), 0);
  await now("and nothing stays held", REST);
  await page.context().close();
}

async function moving(browser) {
  for (const [width, height] of [[390, 844], [844, 390]]) {
    const { page, fingers, shot } = await open(browser, { width, height, touch: true, play: false });
    await page.getByText("On-screen controller").click();
    await page.getByRole("button", { name: "Move the buttons" }).click();
    const start = page.locator('[data-part="start"]');
    const [x, y] = await middle(start);
    await fingers("touchStart", [x, y]);
    await fingers("touchMove", [x - 60, y - 90]);
    await fingers("touchEnd");
    await start.press("ArrowUp");
    await wait(50);
    const [nowX, nowY] = await middle(start);
    is("moved by a finger and a key", [Math.round(nowX - x), Math.round(nowY - y)], [-60, -98]);
    await shot(`move-${width}`);
    await page.setViewportSize({ width: width - 60, height: height - 60 });
    await wait(100);
    const box = await start.boundingBox();
    is("still in a smaller window", box.x >= 0 && box.y >= 0 && box.x + box.width <= width - 60 && box.y + box.height <= height - 60, true);
    await page.context().close();
  }
}

async function mouse(browser) {
  const { page, sent, now } = await open(browser, { height: 800, controls: { mouse: { on: true }, turbo: ["cross"], rate: 10 } });
  await page.mouse.click(700, 420);
  await wait(200);
  is("a click catches the mouse", await page.evaluate(() => !!document.pointerLockElement), true);
  const at = sent.length;
  await page.mouse.move(720, 420);
  await page.mouse.move(760, 420);
  await wait(50);
  is("it pushes the right stick", sent.slice(at).some((s) => Number(s.split(",")[5]) > 140), true);
  await wait(500);
  await now("which comes back", REST);
  await page.mouse.down();
  await now("its left button is R1", "0,8,0,128,128,128,128");
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+k");
  await page.mouse.move(700, 400);
  await wait(100);
  is("a window over the game gets it back", await page.evaluate(() => !!document.pointerLockElement), false);
  await page.keyboard.press("Escape");
  const from = sent.length;
  await page.keyboard.down("Enter");
  await wait(1000);
  await page.keyboard.up("Enter");
  const presses = sent.slice(from).filter((s) => s.startsWith("0,64")).length;
  is("rapid fire", presses >= 8 && presses <= 11, true);
  await page.context().close();
}

(async () => {
  if (out) fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  for (const part of [keys, controller, touching, moving, mouse]) await part(browser);
  await browser.close();
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
