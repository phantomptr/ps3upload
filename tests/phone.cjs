// A phone as the controller: the real engine, the page on the computer in one browser and the phone's page in another. 15 seconds.
//
//     (cd client && npm run build) && (cd engine && cargo build) && NODE_PATH=<node_modules with playwright> node tests/phone.cjs
const { chromium, webkit } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const PORT = 19581;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const is = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${what}${ok ? "" : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
};
const until = async (what, look) => {
  for (let i = 0; i < 50; i++, await wait(100)) if (await look()) return is(what, true, true);
  is(what, false, true);
};

(async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ps3upload-phone-"));
  // No PS3 has this address (RFC 5737); only the way there matters, and it is not left.
  const ps3 = { id: "a", name: "PS3", host: "192.0.2.1", ftp_port: 21, http_port: 80, password: null, helper_port: 0, loader_port: 0 };
  fs.writeFileSync(path.join(state, "consoles.json"), JSON.stringify({ consoles: [ps3] }));
  const engine = spawn(path.join(ROOT, "engine/target/debug/ps3upload-engine"), { cwd: ROOT, env: { ...process.env, PS3UPLOAD_PORT: `${PORT}`, PS3UPLOAD_STATE_DIR: state }, stdio: "ignore" });
  const base = `http://127.0.0.1:${PORT}`;
  const browsers = [];
  try {
    await until("the engine is there", () => fetch(`${base}/api/version`).then((r) => r.ok, () => false));
    if (!(await (await fetch(`${base}/api/consoles`)).json()).length)
      await fetch(`${base}/api/consoles`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "PS3", host: "192.0.2.1" }) });
    const [computer, phones] = [await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch()), await webkit.launch()];
    browsers.push(computer, phones);
    const context = await computer.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.addInitScript(() => localStorage.setItem("ps3upload.language", "en"));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const sent = [];
    await page.routeWebSocket(/\/play\?/, (ws) => {
      ws.onMessage((m) => sent.push([...m].join()));
      ws.send(JSON.stringify({ type: "ready", picture: false, why: null }));
    });
    await page.goto(`${base}/#/play`);
    await page.getByRole("button", { name: "Control only" }).click();
    let url;
    page.on("response", async (r) => /\/phone$/.test(r.url()) && (url = (await r.json()).url));
    await page.getByRole("button", { name: "Use a phone" }).click();
    await page.getByRole("img", { name: "The code for your phone" }).waitFor();
    await until("the phone's address is there", () => url);
    is("with a key that is not sent along", /^http:\/\/[\d.]+:\d+\/pad#[0-9a-f]{32}$/.test(url), true);

    const phone = async (address) => {
      const c = await phones.newContext({ viewport: { width: 740, height: 360 }, hasTouch: true, isMobile: true, locale: "en-US", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15" });
      const p = await c.newPage();
      p.on("pageerror", (e) => errors.push(`phone: ${e.message}`));
      await p.goto(address);
      return p;
    };
    const stranger = await phone(url.replace(/#.*/, `#${"0".repeat(32)}`));
    await until("a wrong key is refused", () => stranger.getByText(/This code is old/).count());
    is("and the person is not even asked", await page.locator("dialog[open]").count(), 0);

    const one = await phone(url);
    await until("the phone waits", () => one.getByText("Allow this phone on the computer.").count());
    await page.getByText("Let iPhone play?").waitFor();
    await page.locator("dialog[open]").getByRole("button", { name: "Allow" }).click();
    await one.getByRole("button", { name: "Cross" }).waitFor();
    await until("the window is gone", async () => (await page.locator("dialog[open]").count()) === 0);
    await wait(600);
    is("it stays in after the yes", await one.getByRole("button", { name: "Cross" }).count(), 1);
    const at = await one.getByRole("button", { name: "Cross" }).boundingBox();
    const from = sent.length;
    await one.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await until("a tap reaches the PS3's side and is let go", () => {
      const now = sent.slice(from);
      const down = now.indexOf("0,64,0,128,128,128,128");
      return down >= 0 && now.slice(down + 1).includes("0,0,0,128,128,128,128");
    });
    if (process.env.SHOTS) await one.screenshot({ path: path.join(process.env.SHOTS, "phone.png") });

    const two = await phone(url);
    await page.getByText("Let iPhone play?").waitFor();
    await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
    await until("a no sends it away", () => two.getByText("The computer ended it.").count());
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "phone-computer.png"), fullPage: true });
    await page.getByRole("button", { name: "End", exact: true }).click();
    await until("End ends it for all", () => one.getByText("The computer ended it.").count());
    const { host } = new URL(url);
    is("and the door is closed", await fetch(`http://${host}/pad`).then(() => "open", () => "closed"), "closed");
    is("no errors", errors, []);
  } catch (e) {
    bad++;
    console.log(`BAD ${e.message.split("\n").slice(0, 3).join(" ")}`);
  } finally {
    await Promise.all(browsers.map((b) => b.close()));
    engine.kill();
    fs.rmSync(state, { recursive: true, force: true });
  }
  console.log(bad ? `${bad} BAD` : "all right");
  process.exit(bad ? 1 : 0);
})();
