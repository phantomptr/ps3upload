// The downloads, the news and the copy buttons. Releases come from GitHub when the page opens; when that fails (no
// answer, or too many visitors behind one address), from releases.json, which every deploy writes.
"use strict";

const REPO = "phantomptr/ps3upload";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const KINDS = [
  [/-ps3\.pkg$/, "ps3", "PS3Upload.pkg"],
  [/-win-x64-setup\.exe$/, "windows", "Installer"],
  [/-win-x64\.zip$/, "windows", "Without installing (.zip)"],
  [/-win-arm64-setup\.exe$/, "windows", "ARM installer"],
  [/-win-arm64\.zip$/, "windows", "ARM without installing (.zip)"],
  [/-mac-arm64\.dmg$/, "mac", "Apple silicon"],
  [/-mac-x64\.dmg$/, "mac", "Intel"],
  [/-linux-x64\.deb$/, "linux", "Debian, Ubuntu (.deb)"],
  [/-linux-x64\.rpm$/, "linux", "Fedora (.rpm)"],
  [/-linux-x64\.AppImage$/, "linux", "AppImage"],
  [/-linux-x64\.zip$/, "linux", "Without installing (.zip)"],
  [/-linux-arm64\.deb$/, "linux", "ARM Debian, Ubuntu (.deb)"],
  [/-linux-arm64\.rpm$/, "linux", "ARM Fedora (.rpm)"],
  [/-linux-arm64\.AppImage$/, "linux", "ARM AppImage"],
  [/-linux-arm64\.zip$/, "linux", "ARM without installing (.zip)"],
  [/-android\.apk$/, "android", "Phones and tablets"],
  [/-android-armv7\.apk$/, "android", "Older 32-bit phones"],
  [/-ios-unsigned\.ipa$/, "ios", "iPhone, iPad (sideload)"],
];
const OS = { ps3: "PS3 (always needed)", windows: "Windows", mac: "macOS", linux: "Linux", android: "Android", ios: "iPhone" };
const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" }) : "");

async function releases() {
  try {
    const answer = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=12`, { signal: AbortSignal.timeout(6000), headers: { Accept: "application/vnd.github+json" } });
    if (!answer.ok) throw new Error(String(answer.status));
    return normalizeReleases(await answer.json(), REPO);
  } catch {
    return normalizeReleases(await (await fetch("releases.json", { cache: "no-cache" })).json(), REPO);
  }
}

async function hints() {
  try {
    return await Promise.race([navigator.userAgentData?.getHighEntropyValues(["architecture"]), new Promise((done) => setTimeout(done, 500))]);
  } catch {
    return null;
  }
}

function downloads(release, platform) {
  const groups = {};
  for (const [kind, os, label] of KINDS) {
    for (const file of release.assets) if (kind.test(file.name)) (groups[os] ??= []).push({ ...file, label });
  }
  const order = Object.keys(OS).sort((a, b) => (b === "ps3") - (a === "ps3") || (b === platform.os) - (a === platform.os));
  $("downloads").innerHTML = order.filter((os) => groups[os]).map((os) => `<div class="card${os === platform.os || os === "ps3" ? " mine" : ""}"><h3>${OS[os]}</h3>${groups[os]
    .map((f) => `<a class="file" href="${esc(f.url)}"><span>${esc(f.label)}</span><small>${size(f.size)}</small></a>`).join("")}</div>`).join("");
  $("release-link").href = release.url;
  $("version").textContent = `${release.tag}${release.prerelease ? " · test version" : ""} · ${day(release.published)}`;
  const mine = pickFiles(groups[platform.os], platform);
  if (mine.length) {
    $("hero-download").textContent = `Download for ${OS[platform.os]}`;
    if (mine.length === 1) $("hero-download").href = mine[0].url;
    $("hero-fine").innerHTML = 'You also need <a href="#download">the file for the PS3</a>.';
  }
}

/** The start of a release's notes, without its table of files: paragraphs and points. */
function notes(text) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  const blocks = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\|/.test(line)) continue;
    if (/^- /.test(line)) blocks.push({ point: true, text: line.slice(2) });
    else if (!line.trim()) blocks.push(null);
    else if (blocks.at(-1)) blocks.at(-1).text += ` ${line.trim()}`;
    else blocks.push({ point: false, text: line.replace(/^#+\s*/, "") });
  }
  const shown = blocks.filter(Boolean).slice(0, 9);
  return shown.map((b) => (b.point ? `<li>${inline(b.text)}</li>` : `<p>${inline(b.text)}</p>`)).join("").replace(/(?:<li>[\s\S]*?<\/li>)+/g, "<ul>$&</ul>");
}

function news(list) {
  $("news-list").innerHTML = list.slice(0, 2).map((r) => `<article class="card"><h3>${esc(r.tag)}${r.prerelease ? ' <small class="tag">Test version</small>' : ""} <small>${day(r.published)}</small></h3>${notes(r.body)}<p><a href="${esc(r.url)}">All of it, and the files</a></p></article>`).join("");
}

(async () => {
  let list = [];
  try { list = await releases(); } catch { /* neither GitHub nor our copy: as with none */ }
  const { main } = chooseReleases(list);
  if (!main) {
    $("downloads").innerHTML = '<p class="card">The first version is being tested on a real PS3 and will be here soon. The <a href="https://discord.gg/fzK3xddtrM">Discord</a> hears about it first.</p>';
    $("news-list").innerHTML = '<p class="card">No release yet. The changelog says what the first one will bring.</p>';
    $("hero-download").textContent = "Coming soon";
    $("version").textContent = "Not released yet · free and open source";
    $("download-lead").textContent = "There is no release yet.";
    return;
  }
  downloads(main, detectPlatform(navigator, await hints()));
  news(list);
})();

document.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText($(button.dataset.copy).textContent);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Select and copy";
  }
  setTimeout(() => (button.textContent = "Copy"), 1600);
});

/** Everyone who gave something: a star each, and their names. */
async function thank() {
  const answer = await fetch("supporters.json");
  if (!answer.ok) return;
  const { names, anonymous } = await answer.json();
  const count = `${names.length} supporters`;
  $("thanks-names").innerHTML = names.map((n) => `<li dir="auto">${esc(n)}</li>`).join("");
  $("thanks-count").textContent = count + (anonymous ? ` · +${anonymous} anonymous` : "");
  $("thanks-anonymous").textContent = anonymous ? `…and ${anonymous} more who chose to stay anonymous. Thank you too.` : "";
  $("thanks").hidden = false;
  const { drawStarHeart } = await import("./starHeart.js");
  const heart = drawStarHeart($("thanks-heart"), { names, anonymous, rest: count, still: matchMedia("(prefers-reduced-motion: reduce)").matches });
  $("thanks-names").onpointerover = (e) => {
    const li = e.target.closest("li");
    if (li) heart.light([...li.parentElement.children].indexOf(li));
  };
  $("thanks-names").onpointerleave = () => heart.light(null);
}
void thank().catch(() => undefined);
