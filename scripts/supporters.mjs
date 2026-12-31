// Takes the names of the people who gave something from PS5Upload, the only place where that list is made, and writes them
// for the app and the website: by the alphabet, so that nobody can read an order from it. With them the two files of the
// heart, which the website has once more.
//
//   node scripts/supporters.mjs            the newest list from GitHub
//   node scripts/supporters.mjs FILE       from a file
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const FROM = "https://raw.githubusercontent.com/phantomptr/ps5upload/main/client/src/data/supporters.json";

export function tidy({ names, anonymous }) {
  const good = [...new Set(names.filter((n) => typeof n === "string").map((n) => n.trim()).filter(Boolean))];
  if (!good.length || !Number.isInteger(anonymous) || anonymous < 0) throw new Error("This is not the list of supporters");
  return { names: good.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }) || (a < b ? -1 : 1)), anonymous };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  const list = tidy(JSON.parse(file ? readFileSync(file, "utf8") : await (await fetch(FROM)).text()));
  for (const to of ["client/src/data/supporters.json", "site/supporters.json"]) writeFileSync(root(to), `${JSON.stringify(list, null, 2)}\n`);
  for (const f of ["starHeart.js", "thanksSky.css"]) copyFileSync(root(`client/src/thanks/${f}`), root(`site/${f}`));
  console.log(`${list.names.length} names, ${list.anonymous} without one`);
}
