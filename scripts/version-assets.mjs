import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { posix } from "node:path";

const root = new URL("../", import.meta.url);
const check = process.argv.includes("--check");
const planned = new Map();
const hashes = new Map();
const visiting = new Set();
const imports = /(\b(?:from\s+|import\s*)["'])(\.{1,2}\/[^"'\n]+)(["'])/g;

function target(specifier, importer) {
  const path = specifier.split("?")[0];
  const file = posix.normalize(posix.join(posix.dirname(importer), path));
  if (file.startsWith("../") || posix.isAbsolute(file)) throw new Error(`Asset is outside the site: ${specifier}`);
  return { path, file };
}

async function stamp(file) {
  if (hashes.has(file)) return hashes.get(file);
  if (visiting.has(file)) throw new Error(`Circular asset imports need explicit versioning: ${file}`);
  visiting.add(file);
  const original = await readFile(new URL(file, root), "utf8");
  let updated = original;
  if (/\.(m?js)$/.test(file)) {
    const replacements = new Map();
    for (const [, , specifier] of original.matchAll(imports)) {
      const dependency = target(specifier, file);
      replacements.set(specifier, `${dependency.path}?v=${await stamp(dependency.file)}`);
    }
    updated = original.replace(imports, (_, before, specifier, after) => `${before}${replacements.get(specifier)}${after}`);
  }
  const hash = createHash("sha256").update(updated).digest("hex").slice(0, 12);
  hashes.set(file, hash);
  visiting.delete(file);
  if (updated !== original) planned.set(file, updated);
  return hash;
}

const html = await readFile(new URL("index.html", root), "utf8");
const references = /(\b(?:src|href)=")(\.\/[^"]+)(")/g;
const replacements = new Map();
for (const [, , specifier] of html.matchAll(references)) {
  const dependency = target(specifier, "index.html");
  replacements.set(specifier, `${dependency.path}?v=${await stamp(dependency.file)}`);
}
const updated = html.replace(references, (_, before, specifier, after) => `${before}${replacements.get(specifier)}${after}`);
if (updated !== html) planned.set("index.html", updated);

if (check && planned.size) {
  throw new Error(`Outdated asset URLs in ${[...planned.keys()].join(", ")}. Run npm run version:assets and commit the results.`);
}
if (!check) {
  for (const [file, content] of planned) await writeFile(new URL(file, root), content);
}
console.log(check ? "Asset content hashes are current." : `Updated asset URLs in ${planned.size} files.`);
