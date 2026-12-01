import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = promisify(execFile);

test("asset fingerprints cascade through imports, are idempotent, and reject stale release references", async () => {
  const root = await mkdtemp(join(tmpdir(), "learn-asset-test-"));
  try {
    await mkdir(join(root, "scripts"));
    const script = join(root, "scripts/version-assets.mjs");
    await writeFile(script, await readFile(new URL("../scripts/version-assets.mjs", import.meta.url)));
    await writeFile(join(root, "index.html"), '<link rel="stylesheet" href="./styles.css"><script type="module" src="./app.mjs"></script>');
    await writeFile(join(root, "styles.css"), "body { color: black; }");
    await writeFile(join(root, "app.mjs"), 'import { value } from "./core.mjs"; console.log(value);');
    await writeFile(join(root, "core.mjs"), 'export { value } from "./value.mjs";');
    await writeFile(join(root, "value.mjs"), "export const value = 1;");
    await assert.rejects(run(process.execPath, [script, "--check"]), /Outdated asset URLs/);
    await run(process.execPath, [script]);
    const firstHtml = await readFile(join(root, "index.html"), "utf8");
    const firstApp = await readFile(join(root, "app.mjs"), "utf8");
    const firstCore = await readFile(join(root, "core.mjs"), "utf8");
    assert.match(firstHtml, /app\.mjs\?v=[a-f0-9]{12}/);
    assert.match(firstApp, /core\.mjs\?v=[a-f0-9]{12}/);
    assert.match(firstCore, /value\.mjs\?v=[a-f0-9]{12}/);
    await run(process.execPath, [script, "--check"]);
    assert.match((await run(process.execPath, [script])).stdout, /0 files/);
    await writeFile(join(root, "value.mjs"), "export const value = 2;");
    await assert.rejects(run(process.execPath, [script, "--check"]), /Outdated asset URLs/);
    assert.equal(await readFile(join(root, "index.html"), "utf8"), firstHtml);
    await run(process.execPath, [script]);
    assert.notEqual(await readFile(join(root, "index.html"), "utf8"), firstHtml);
    assert.notEqual(await readFile(join(root, "app.mjs"), "utf8"), firstApp);
    assert.notEqual(await readFile(join(root, "core.mjs"), "utf8"), firstCore);
    await run(process.execPath, [script, "--check"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
