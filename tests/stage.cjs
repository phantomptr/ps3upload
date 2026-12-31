// Plays a small film through the real Play page, in Chrome and in Safari's engine: the settings beside the picture, the small window
// on other screens, a connection that breaks, a picture and a clip. No engine and no PS3: this file answers for them. About 20 seconds.
//
//     (cd client && npm run build) && NODE_PATH=<node_modules with playwright> node tests/stage.cjs [FOLDER for pictures]
const { chromium, webkit } = require("playwright");
const fs = require("fs");
const path = require("path");
const DIST = path.join(__dirname, "../client/dist");
const FILM = fs.readFileSync(path.join(__dirname, "../client/src/fixtures/moving.m4v"));
/** A tone as the PS3 sends sound: AAC, 48 kHz, two channels. */
const TONE = (() => {
  const raw = fs.readFileSync(path.join(__dirname, "tone.aac"));
  const all = [];
  for (let i = 0; i + 7 < raw.length; ) {
    const n = ((raw[i + 3] & 3) << 11) | (raw[i + 4] << 3) | (raw[i + 5] >> 5);
    all.push(raw.subarray(i, i + n));
    i += n;
  }
  return all;
})();
const [out] = process.argv.slice(2);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const SAVED = {};

/** The film's pictures. The engine sends 6 and the time before a whole one, 5 before the others. */
const PICTURES = (() => {
  const starts = [];
  for (let i = FILM.indexOf("000001", 0, "hex"); i >= 0; i = FILM.indexOf("000001", i + 3, "hex")) starts.push(i);
  const all = [];
  let from = 0;
  for (const [n, at] of starts.entries()) {
    if (FILM[at + 3] !== 0xb6) continue;
    const end = starts[n + 1] ?? FILM.length;
    all.push({ data: FILM.subarray(from, end) });
    from = end;
  }
  return all;
})();

/** Pictures from one that counts as whole to the next: about a second, and the film begins anew there. */
const SECOND = PICTURES.length * Math.round(30 / PICTURES.length);

async function run(browser, name, server) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(6000);
  await context.addInitScript(() => localStorage.setItem("ps3upload.language", "en"));
  const page = await context.newPage();
  const is = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? "ok " : "BAD"} ${name}: ${what}${ok ? "" : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
  };
  page.on("pageerror", (e) => is("no error on the page", e.message, ""));
  let [sent, sockets, cut, wifi, say] = [[], 0, null, false, null];
  let paused = false;
  const saved = (SAVED[name] = []);
  await page.route((u) => u.origin !== server, (route) => (route.request().url().startsWith("blob:") ? route.continue() : route.fulfill({ json: { tag_name: "v0.0.1" } })));
  await page.route("**/api/**", (route) => {
    const what = new URL(route.request().url()).pathname.slice(5);
    if (what === "captures") return route.continue(); // Safari's engine does not show a test what is sent
    if (what === "version") return route.fulfill({ json: { version: "0.0.1", private: false } });
    if (what === "transfers") return route.fulfill({ json: [] });
    if (what === "consoles") return route.fulfill({ json: [{ id: "a", name: "Living room", host: "ps3.test", ftp_port: 21, http_port: 80, has_password: false }] });
    if (what.endsWith("/pairing")) return route.fulfill({ json: { slots: [], paired: 1, free: 5, missing: 0 } });
    if (/\/(games|discs)$/.test(what)) return route.fulfill({ json: [] });
    if (what.endsWith("/files")) return route.fulfill({ json: { path: "/dev_hdd0", can_add: true, entries: [] } });
    return route.fulfill({ json: { volumes: [], running: null, helper: "9.9.9", sensors: {} } });
  });
  await page.routeWebSocket(/\/play\?/, (ws) => {
    sockets++;
    ws.onMessage((m) => sent.push(typeof m === "string" ? m : [...m].join()));
    ws.send(JSON.stringify({ type: "ready", picture: true, why: null }));
    say = (type) => ws.send(JSON.stringify({ type }));
    const began = Date.now();
    let n = 0;
    const timer = setInterval(() => {
      // Over the PS3's Wi-Fi a whole picture takes long, once a second, and what comes after it waits.
      const late = () => (wifi && n % SECOND === 0 ? 140 : 0);
      for (; n * 33.37 + late() < Date.now() - began; n++) {
        if (paused) continue;
        const { data } = PICTURES[n % PICTURES.length];
        const head = Buffer.alloc(5);
        // This film has more whole ones than the PS3 sends.
        head[0] = n % SECOND === 0 ? 6 : 5;
        head.writeUInt32BE(n * 3003, 1);
        ws.send(Buffer.concat([head, data]));
      }
    }, 5);
    cut = () => (clearInterval(timer), ws.close());
    ws.onClose(() => clearInterval(timer));
  });
  const shot = (what) => out && page.screenshot({ path: path.join(out, `${name}-${what}.png`) });
  const canvas = page.locator("canvas").first();
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  const place = async () => {
    const b = await canvas.boundingBox();
    return [b.x < 700 ? "left" : "right", b.y < 475 ? "top" : "bottom", b.width < 400 ? "small" : "large"].join(" ");
  };

  await page.goto(`${server}/?${name}#/play`);
  await page.locator("button.min-h-11").first().click();
  await canvas.waitFor();
  await wait(1200);
  const lit = () =>
    canvas.evaluate((c) => {
      const g = Object.assign(document.createElement("canvas"), { width: 32, height: 18 }).getContext("2d");
      g.drawImage(c, 0, 0, 32, 18);
      return new Set(g.getImageData(0, 0, 32, 18).data).size > 8;
    });
  await page.keyboard.down("ArrowRight");
  await wait(60);
  is("a key plays", sent.at(-1), "32,0,0,128,128,128,128");
  await page.keyboard.up("ArrowRight");
  await wait(60);

  await page.mouse.move(700, 400);
  await button("Picture, sound and controls").click();
  await page.getByRole("switch", { name: "Show numbers" }).check();
  await wait(1200);
  await shot("picture");
  const numbers = await page.locator("p.tabular-nums").first().innerText();
  is("the numbers are there", /\d/.test(numbers), true);
  is("they say how large it is made", /\d+ × \d+ → \d+ × \d+/.test(numbers), true);
  // The line in the middle, and beside it.
  const line = () =>
    page.evaluate(() => {
      const c = document.querySelector("canvas");
      const g = new OffscreenCanvas(9, 1).getContext("2d");
      g.drawImage(c, Math.round(c.width / 2) - 4, Math.round(c.height / 3), 9, 1, 0, 0, 9, 1);
      const p = g.getImageData(0, 0, 9, 1).data;
      return p[4 * 4] > 250 && p[4 * 4 + 1] > 250 && p[4 * 4 + 2] > 250 && (p[0] < 245 || p[1] < 245 || p[2] < 245);
    });
  /** The longest time in which nothing on the picture changed, in the middle of some seconds: one busy moment of this computer is not it. */
  const still = () =>
    canvas.evaluate(async (c) => {
      const g = Object.assign(document.createElement("canvas"), { width: 48, height: 27 }).getContext("2d", { willReadFrequently: true });
      const seconds = [];
      let [was, since] = ["", performance.now()];
      for (let n = 0; n < 5; n++) {
        let most = 0;
        for (const end = performance.now() + 1000; performance.now() < end; ) {
          const now = await new Promise(requestAnimationFrame);
          g.drawImage(c, 0, 0, 48, 27);
          const is = g.getImageData(0, 0, 48, 27).data.join();
          if (is !== was) [was, since] = [is, now];
          most = Math.max(most, now - since);
        }
        seconds.push(most);
      }
      return seconds.toSorted((a, b) => a - b)[2];
    });
  wifi = true;
  await wait(1500);
  const longest = await still();
  wifi = false;
  is("a late whole picture does not stop the film", longest < 110 || longest, true);
  console.log(`    ${name}: stands still for ${longest.toFixed(0)} ms at most, over a slow Wi-Fi`);
  is("no line at first", await line(), false);
  await page.getByRole("switch", { name: "Compare" }).check();
  await wait(300);
  is("before and after, with a line between them", await line(), true);
  await shot("compare");
  await page.getByRole("switch", { name: "Compare" }).uncheck();
  await wait(300);
  is("and gone again", await line(), false);
  console.log(`    ${name}: ${numbers}`);
  sent = [];
  await page.keyboard.press("ArrowRight");
  await wait(60);
  is("no key plays while the settings are open", sent, []);
  await page.getByRole("tab", { name: "Controls" }).click();
  await page.getByText("Keys", { exact: true }).first().click();
  await shot("controls");
  await page.getByRole("dialog").getByRole("button", { name: /^△:/ }).click();
  await page.keyboard.press("Escape");
  is("Esc ends the question for a key, not the settings", await page.getByRole("dialog").count(), 1);
  await page.keyboard.press("Escape");
  await wait(60);
  is("then the settings", await page.getByRole("dialog").count(), 0);
  await page.keyboard.press("ArrowRight");
  await wait(60);
  is("and keys play again", sent.includes("32,0,0,128,128,128,128"), true);

  await page.evaluate(() => (location.hash = "#/files"));
  await wait(500);
  is("small on another screen", [await place(), sockets], ["right bottom small", 1]);
  const b = await canvas.boundingBox();
  await page.mouse.move(b.x + 80, b.y + 60);
  await page.mouse.down();
  await page.mouse.move(300, 200, { steps: 6 });
  await page.mouse.up();
  for (let i = 0; i < 20 && (await place()) !== "left top small"; i++) await wait(100);
  is("dragged into another corner", await place(), "left top small");
  const c = await canvas.boundingBox();
  await page.mouse.click(c.x + 80, c.y + 80);
  await wait(500);
  is("a tap brings it back", [await place(), sockets], ["left top large", 1]);

  const words = (text) => page.getByText(text).first().waitFor({ timeout: 2000 }).then(() => true, () => false);
  paused = true;
  await wait(3200);
  is("a stalled stream does not leave the old frame on screen", await words("Waiting for the picture..."), true);
  say("reset");
  await wait(150);
  is("a new session alone is not a picture", await words("Waiting for the picture..."), true);
  paused = false;
  await page.getByText("Waiting for the picture...").first().waitFor({ state: "hidden", timeout: 4000 });
  is("the same picture size works again", await lit(), true);
  say("waiting");
  is("a pause of the PS3 is called one", await words(/^The PS3 stopped its picture, as it does when a game starts/), true);
  say("reset");
  await wait(300);
  is("and is over by itself", [await page.getByText(/^The PS3 stopped its picture/).count(), sockets], [0, 1]);
  say("closing");
  is("a game that is closed is a pause too", await words(/^The PS3 stopped its picture/), true);
  await wait(1700);
  is("and connects by itself after it", [sockets, await page.getByText(/^The PS3 stopped its picture/).count()], [2, 0]);
  sockets = 1;
  cut();
  is("a lost connection is called that", await words("The connection broke. Trying again…"), true);
  await wait(1100);
  is("a broken connection is made again", [sockets, await canvas.count()], [2, 1]);
  await wait(600);
  is("with a picture", await lit(), true);
  await page.mouse.move(700, 380);
  await button("Save a picture").click();
  await wait(700);
  is("a picture is saved", saved.at(-1)?.subarray(1, 4).toString(), "PNG");
  if (await button("Record a clip").count()) {
    await button("Record a clip").click();
    await wait(1500);
    await page.mouse.move(690, 390);
    await button("Stop and save the clip").click();
    await wait(1000);
    is("a clip is saved", saved.length === 2 && saved[1].length > 3000, true);
    await page.mouse.move(685, 385);
    await button("Game").click();
    await page.getByRole("switch", { name: /Instant replay/ }).check();
    await wait(1500);
    await page.getByRole("dialog").getByRole("button", { name: "Save the last moments" }).click();
    await wait(900);
    is("the last moments are saved", saved.length === 3 && saved[2].length > 3000, true);
    await shot("game");
    await page.keyboard.press("Escape");
  }
  await page.mouse.move(680, 380);
  await button("Stop").click();
  await wait(100);
  is("Stop ends it", await canvas.count(), 0);
  await context.close();
}

/** At a plain http address the browser lends no decoder: the picture and the sound come all the same. */
async function plain(browser, name, server) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  context.setDefaultTimeout(6000);
  await context.addInitScript(() => {
    localStorage.setItem("ps3upload.language", "en");
    for (const gone of ["VideoDecoder", "AudioDecoder", "EncodedVideoChunk", "EncodedAudioChunk", "AudioWorkletNode"]) delete window[gone];
    Object.defineProperty(BaseAudioContext.prototype, "audioWorklet", { value: undefined });
    // What is played, and when.
    window.played = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at) {
      window.played.push({ at, for: this.buffer.duration, loud: Math.max(...this.buffer.getChannelData(0)) });
      return start.call(this, at);
    };
  });
  const page = await context.newPage();
  const is = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? "ok " : "BAD"} ${name}, without its decoders: ${what}${ok ? "" : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
  };
  page.on("pageerror", (e) => is("no error on the page", e.message, ""));
  let old = false;
  await page.route((u) => u.origin !== server, (route) => (route.request().url().startsWith("blob:") ? route.continue() : route.fulfill({ json: { tag_name: "v0.0.1" } })));
  await page.route("**/api/**", (route) => {
    const what = new URL(route.request().url()).pathname.slice(5);
    if (what === "version") return route.fulfill({ json: { version: "0.0.1", private: false } });
    if (what === "transfers") return route.fulfill({ json: [] });
    if (what === "consoles") return route.fulfill({ json: [{ id: "a", name: "Living room", host: "ps3.test", ftp_port: 21, http_port: 80, has_password: false }] });
    if (what.endsWith("/pairing")) return route.fulfill({ json: { slots: [], paired: 1, free: 5, missing: 0 } });
    return route.fulfill({ json: { volumes: [], running: null, helper: "9.9.9", sensors: {} } });
  });
  await page.routeWebSocket(/\/play\?/, (ws) => {
    ws.send(JSON.stringify({ type: "ready", picture: true, why: null }));
    const began = Date.now();
    let [n, m] = [0, 0];
    const packet = (kind, data, time) => {
      const head = Buffer.alloc(5);
      head[0] = kind;
      head.writeUInt32BE(time, 1);
      ws.send(Buffer.concat([head, data]));
    };
    const timer = setInterval(() => {
      if (old) return packet(2, Buffer.from("0000000167", "hex"), 0);
      for (; n * 33.37 < Date.now() - began; n++) packet(n % SECOND === 0 ? 6 : 5, PICTURES[n % PICTURES.length].data, n * 3003);
      for (; m * 21.33 < Date.now() - began; m++) packet(3, TONE[m % TONE.length], m * 1920);
    }, 5);
    ws.onClose(() => clearInterval(timer));
  });
  await page.goto(`${server}/#/play`);
  await page.locator("button.min-h-11").first().click();
  await page.locator("canvas").first().waitFor();
  await wait(2500);
  is("a picture", await page.locator("canvas").count(), 1);
  // Those that follow on one another without a gap, and are not silent.
  const sound = await page.evaluate(() => window.played);
  const joined = sound.filter((s, i) => i > 0 && Math.abs(sound[i - 1].at + sound[i - 1].for - s.at) < 0.0001 && s.loud > 0.05).length;
  is("and sound, part after part", joined >= 15 || sound.slice(0, 6), true);
  old = true;
  await wait(300);
  is("and says so when the PS3 sends what it cannot show", [await page.locator("canvas").count(), await page.getByText(/shows Remote Play only at a secure|cannot show the Remote Play picture/).count()], [0, 1]);
  await context.close();
}

(async () => {
  if (out) fs.mkdirSync(out, { recursive: true });
  // The worker and the sound's program do not come through what a test answers for a page: a small server has the files.
  const server = require("http").createServer((q, a) => {
    if (q.url === "/api/captures") {
      const parts = [];
      q.on("data", (d) => parts.push(d)).on("end", () => {
        SAVED[new URL(q.headers.referer).search.slice(1)]?.push(Buffer.concat(parts));
        a.writeHead(200, { "content-type": "application/json" }).end('{"path":"/x/y"}');
      });
      return;
    }
    let file = path.join(DIST, new URL(q.url, "http://x").pathname);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, "index.html");
    a.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const browsers = await Promise.all([chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--autoplay-policy=no-user-gesture-required"] }), webkit.launch()]);
  const only = process.env.ONLY;
  await Promise.all(
    browsers.map((b, i) => (!only || only === (i ? "Safari" : "Chrome")) && run(b, i ? "Safari" : "Chrome", at).then(() => plain(b, i ? "Safari" : "Chrome", at)).catch((e) => (bad++, console.log(`BAD ${i ? "Safari" : "Chrome"}: ${e.message.split("\n").slice(0, 4).join(" ")}`)))),
  );
  await Promise.all(browsers.map((b) => b.close()));
  console.log(bad ? `${bad} BAD` : "all right");
  process.exit(bad ? 1 : 0);
})();
