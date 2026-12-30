#!/usr/bin/env node
// Whether installed apps believe a release's list of updates when it comes from SourceForge (engine: newest.rs):
//
//   verify-list.mjs <latest.json> <latest.json.sig> <X.Y.Z>
//
// It has to be signed with the key whose public half is in client/src-tauri/tauri.conf.json, as latest.json, for this version.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const [list, signature, version] = process.argv.slice(2);
if (!version) {
  console.error("usage: verify-list.mjs <latest.json> <latest.json.sig> <X.Y.Z>");
  process.exit(2);
}
const lines = (encoded) => Buffer.from(encoded, "base64").toString().split("\n");
const bytes = (line) => Buffer.from(line ?? "", "base64");
const config = path.join(import.meta.dirname, "../../client/src-tauri/tauri.conf.json");

function wrong() {
  const data = readFileSync(list);
  // Two bytes for the kind, eight that name the key, then the key (32) or the signature (64).
  const key = bytes(lines(JSON.parse(readFileSync(config, "utf8")).plugins.updater.pubkey)[1]);
  const [, first, comment, second] = lines(readFileSync(signature, "utf8").trim());
  const sig = bytes(first);
  if (key.length !== 42 || sig.length !== 74 || !comment?.startsWith("trusted comment: ")) return "not a signature";
  if (!sig.subarray(2, 10).equals(key.subarray(2, 10))) return "signed with another key than the app's";
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]);
  const ours = createPublicKey({ key: der, format: "der", type: "spki" });
  const says = comment.slice("trusted comment: ".length);
  if (sig.subarray(0, 2).toString() !== "ED") return "signed in an old way";
  if (!verify(null, createHash("blake2b512").update(data).digest(), ours, sig.subarray(10))) return "changed after it was signed";
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(says)]), ours, bytes(second))) return "its comment is not ours";
  const fields = says.split("\t");
  if (!fields.includes("file:latest.json") || !fields.includes(`version:${version}`)) return `not signed as the list of ${version}`;
  if (JSON.parse(data).version !== version) return `not the list of ${version}`;
  return null;
}

let why;
try {
  why = wrong();
} catch (e) {
  why = e.message;
}
if (why) {
  console.error(`::error::latest.json: ${why}`);
  process.exit(1);
}
console.log(`latest.json: signed for ${version}`);
