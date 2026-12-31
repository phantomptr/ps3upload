// The browser's half of layout.py: node layout.cjs <engine> <folder for pictures, or ""> <languages>
const { chromium } = require("playwright");
const [base, out, langs] = process.argv.slice(2);
const SCREENS = ["home", "play", "bug-report", "games", "games?game=/dev_hdd0/game/BLES90008", "send", "saves", "photos", "files", "storage", "console", "payloads", "connection", "health", "activity", "settings", "mcp", "mcp?tab=tools", "mcp?tab=api", "mcp?tab=recent", "help", "thanks", "more"];
// A small phone, one on its side, a tablet upright, a small and a usual window. The last word: with fingers.
const SIZES = [[360, 740, true], [844, 390, true], [768, 1024, true], [1024, 700, false], [1280, 800, false]];
/** In the page: words that are cut off, shortened where nothing tells the rest, or outside of the window. */
const look = () => {
  const bad = [], vw = innerWidth;
  const name = (e) => `${e.tagName.toLowerCase()}.${String(e.className?.baseVal ?? e.className).slice(0,50)} "${(e.textContent||"").trim().slice(0,60)}"`;
  if (document.documentElement.scrollWidth > vw + 1) bad.push(`PAGE wider: ${document.documentElement.scrollWidth} > ${vw}`);
  for (const e of document.querySelectorAll("body *")) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && !["BUTTON","INPUT","SELECT"].includes(e.tagName)) continue;
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    if (!r.width || !r.height || c.visibility === "hidden" || c.opacity === "0") continue;
    if (r.width < 3) continue;
    let hidden = false, scroller = false;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p); if (s.visibility === "hidden" || s.opacity === "0") hidden = true;
      if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) scroller = true;
      if (s.position === "fixed" && (p.getBoundingClientRect().right <= 0 || p.getBoundingClientRect().left >= vw)) hidden = true;
      if (/(hidden|clip)/.test(s.overflowX) && s.textOverflow !== "ellipsis" && !hidden && !scroller) { const q = p.getBoundingClientRect(); if (q.width > 3 && (r.right > q.right + 2 || r.left < q.left - 2)) bad.push(`CUT by parent: ${name(e)}`); }
    }
    if (hidden) continue;
    if (!scroller && (r.right > vw + 1 || r.left < -1)) bad.push(`OFF the screen: ${name(e)}`);
    if (e.tagName !== "INPUT" && !e.closest("svg") && e.scrollWidth > e.clientWidth + 2 && e.clientWidth && c.display !== "inline") {
      if (c.textOverflow === "ellipsis" ) { if (e.closest("button,h1,h2,h3,nav,label") && !e.closest("[title]")) bad.push(`shortened: ${name(e)}`); }
      else if (/(hidden|clip)/.test(c.overflowX)) bad.push(`CUT: ${name(e)}`);
      else if (c.overflowX === "visible" && e.tagName !== "SELECT") bad.push(`SPILLS: ${name(e)}`);
    }
  }
  return [...new Set(bad)];
};

(async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const found = new Map();
  const jobs = langs.split(",").flatMap((lang) => SIZES.map((size) => [lang, size]));
  const work = async () => {
    while (jobs.length) {
      const [lang, [width, height, touch]] = jobs.shift();
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: "dark", isMobile: touch, hasTouch: touch });
      await context.addInitScript((l) => localStorage.setItem("ps3upload.language", l), lang);
      const page = await context.newPage();
      const say = (what) => found.set(what, [...(found.get(what) ?? []), `${lang}/${width}`]);
      page.on("pageerror", (e) => say(`error: ${e.message}`));
      await page.goto(base);
      await page.waitForTimeout(1500);
      for (const screen of SCREENS) {
        await page.evaluate((s) => (location.hash = `#/${s}`), screen);
        await page.waitForTimeout(700);
        const name = screen.startsWith("games?") ? "game-page" : screen.replace("?tab=", "-");
        for (const bad of await page.evaluate(look)) say(`${name}: ${bad}`);
        if (out) await page.screenshot({ path: `${out}/${lang}-${width}-${name}.png` });
      }
      await context.close();
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  await browser.close();
  for (const [what, where] of [...found].sort()) console.log(`${what} (${where.join(" ")})`);
  process.exit(found.size ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
