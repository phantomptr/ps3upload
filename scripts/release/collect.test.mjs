// A whole release from made-up files: collect.sh, gen-latest.py and expected-assets.sh together.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const V = "7.8.9";
const list = (...args) => execFileSync(path.join(root, "scripts/release/expected-assets.sh"), [...args, V], { encoding: "utf8" }).trim().split("\n");
const MADE = ["LICENSE", "SHA256SUMS", "latest.json", "latest.json.sig", `PS3Upload-${V}-ps3.pkg`];
const SIGNED = /-setup\.exe$|\.AppImage$|\.deb$|\.rpm$|\.app\.tar\.gz$/;

const b64 = (s) => Buffer.from(s).toString("base64");
const KEY = "ourkey00";
const pair = generateKeyPairSync("ed25519");
const PUBLIC = pair.publicKey.export({ type: "spki", format: "der" }).subarray(12);
/** What `tauri signer sign` writes beside the list. */
const TAURI = `#!/usr/bin/env node
const { createHash, sign } = require("node:crypto"), fs = require("node:fs");
const [, , , , , version, file] = process.argv, b64 = (b) => Buffer.from(b).toString("base64");
const key = process.env.TEST_KEY, s = sign(null, createHash("blake2b512").update(fs.readFileSync(file)).digest(), key);
const says = "timestamp:1\\tfile:latest.json\\tversion:" + (process.env.TEST_VERSION || version);
fs.writeFileSync(file + ".sig", b64("untrusted comment: x\\n" + b64(Buffer.concat([Buffer.from("ED${KEY}"), s])) + "\\ntrusted comment: " + says + "\\n" + b64(sign(null, Buffer.concat([s, Buffer.from(says)]), key)) + "\\n"));
`;
const signature = (name, key = KEY, version = V) => b64(`untrusted comment: x\n${b64(`ED${key}${"s".repeat(64)}`)}\ntrusted comment: timestamp:1\tfile:${name}\tversion:${version}\n${b64("g".repeat(64))}\n`);

function collect(change = () => {}, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "ps3upload-collect-"));
  try {
    cpSync(path.join(root, "scripts/release"), path.join(dir, "scripts/release"), { recursive: true });
    writeFileSync(path.join(dir, "VERSION"), `${V}\n`);
    writeFileSync(path.join(dir, "LICENSE"), "x");
    writeFileSync(path.join(dir, "CHANGELOG.md"), `# C\n\n## ${V}\n\n- New here\n\n## 1.0.0\n\n- Old\n`);
    mkdirSync(path.join(dir, "client/src-tauri"), { recursive: true });
    const pubkey = b64(`untrusted comment: key\n${b64(Buffer.concat([Buffer.from(`Ed${KEY}`), PUBLIC]))}\n`);
    writeFileSync(path.join(dir, "client/src-tauri/tauri.conf.json"), JSON.stringify({ plugins: { updater: { pubkey } } }));
    // Nothing from the network; sha256sum is not on every Mac.
    mkdirSync(path.join(dir, "bin"));
    writeFileSync(path.join(dir, "bin/curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
    writeFileSync(path.join(dir, "bin/sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n', { mode: 0o755 });
    writeFileSync(path.join(dir, "bin/tauri"), TAURI, { mode: 0o755 });
    mkdirSync(path.join(dir, "from/ps3"), { recursive: true });
    mkdirSync(path.join(dir, "from/apps"));
    writeFileSync(path.join(dir, "from/ps3/PS3Upload.pkg"), "pkg");
    writeFileSync(path.join(dir, "from/ps3/helper.sprx"), "no file of its own");
    for (const name of list().filter((n) => !MADE.includes(n))) {
      writeFileSync(path.join(dir, "from/apps", name), name);
      if (SIGNED.test(name)) writeFileSync(path.join(dir, "from/apps", `${name}.sig`), `${signature(name)}\n`);
    }
    change(path.join(dir, "from/apps"));
    const run = spawnSync("bash", ["scripts/release/collect.sh", "from", "out", "notes.md"], { cwd: dir, encoding: "utf8", env: { ...process.env, TAURI: path.join(dir, "bin/tauri"), TEST_KEY: pair.privateKey.export({ type: "pkcs8", format: "pem" }), ...env, PATH: `${dir}/bin:${process.env.PATH}` } });
    const read = (f) => readFileSync(path.join(dir, f), "utf8");
    return run.status === 0
      ? { run, files: readdirSync(path.join(dir, "out")).sort(), latest: JSON.parse(read("out/latest.json")), sums: read("out/SHA256SUMS"), notes: read("notes.md") }
      : { run };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("every file is there, named in SHA256SUMS, and updates find theirs", () => {
  const { run, files, latest, sums, notes } = collect();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(files, list().sort());
  for (const f of files) if (f !== "SHA256SUMS") assert.ok(sums.includes(`  ${f}\n`), f);
  assert.ok(notes.includes("- New here") && !notes.includes("- Old"));
  assert.equal(latest.version, V);
  assert.equal(Object.keys(latest.platforms).length, 16);
  for (const { url, signature: theirs } of Object.values(latest.platforms)) {
    const name = url.slice(`https://github.com/phantomptr/ps3upload/releases/download/v${V}/`.length);
    assert.ok(files.includes(name), url);
    assert.equal(theirs, signature(name));
  }
});

test("no release without a file or a signature", () => {
  assert.notEqual(collect((d) => rmSync(path.join(d, `PS3Upload-${V}-linux-x64.deb`))).run.status, 0);
  const unsigned = collect((d) => rmSync(path.join(d, `PS3Upload-${V}-win-x64-setup.exe.sig`))).run;
  assert.notEqual(unsigned.status, 0);
  assert.match(unsigned.stdout + unsigned.stderr, /not signed for updates.*win-x64-setup\.exe/);
});

test("no release that installed apps would refuse", () => {
  const swap = (...args) => collect((d) => writeFileSync(path.join(d, `PS3Upload-${V}-mac-arm64.app.tar.gz.sig`), signature("x", ...args))).run;
  assert.match(swap("another0").stderr, /another key/);
  assert.match(swap(KEY, "7.8.8").stderr, /not signed for 7\.8\.9/);
  assert.equal(swap().status, 0);
});

test("no release whose list installed apps would not believe from SourceForge", () => {
  const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  assert.match(collect(undefined, { TEST_KEY: other }).run.stderr, /changed after it was signed/);
  assert.match(collect(undefined, { TEST_VERSION: "7.8.8" }).run.stderr, /not signed as the list of 7\.8\.9/);
  assert.notEqual(collect(undefined, { TAURI: "false" }).run.status, 0);
});
