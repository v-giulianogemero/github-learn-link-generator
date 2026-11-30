import test from "node:test";
import assert from "node:assert/strict";
import { emptyState, buildLink, createLink, validateState, parseBackup, toBackup, toCsv, mergeBackup } from "../core.mjs";
import { DEFAULT_DESIGN, validateDesign, shortCommands, normalizeShort } from "../studio.mjs";
import { createQr, contrast } from "../qr.mjs";

const draft = (changes = {}) => ({
  format: 2, options: { formatting: "underscore", existing: "legacy" },
  destination: "https://example.com/?lang=en#/route?view=full", source: "Example Source", medium: "Learning Path",
  campaign: "Example Campaign", content: "Hero Button", term: "Example Segment", campaignId: "Campaign 42",
  ...changes,
});
test("advanced links work without initiatives or titles and preserve exact query/hash/IDs", () => {
  const state = emptyState();
  const link = buildLink(draft({ custom: [{ key: "team", value: "Example Team" }], linkId: { key: "placement_id", value: "My ID-42" } }), state, "record-id");
  assert.equal(link.initiativeId, "");
  assert.equal(link.title, "example_campaign / learning_path");
  const url = new URL(link.url);
  assert.equal(url.hash, "#/route?view=full");
  assert.equal(url.searchParams.get("placement_id"), "My ID-42");
  assert.equal(url.searchParams.get("team"), "example_team");
  assert.equal(url.searchParams.get("utm_id"), "campaign_42");
  assert.equal(url.searchParams.has("learn_link_id"), false);
  assert.equal(link.id, "record-id");
});
test("all four formatting modes and disabled ID are explicit", () => {
  for (const [mode, expected] of [["underscore", "my_value"], ["hyphen", "my-value"], ["trim", "My Value"], ["none", " My Value "]]) {
    const link = buildLink(draft({ source: " My Value ", options: { formatting: mode, existing: "legacy" }, linkId: null }), emptyState(), "id");
    assert.equal(new URL(link.url).searchParams.get("utm_source"), expected);
    assert.equal(new URL(link.url).searchParams.has("learn_link_id"), false);
  }
});
test("all existing-label policies match their defined semantics and preserve full routes", () => {
  const input = draft({ destination: "https://example.com/?utm_source=old&utm_content=old&utm_custom=extra&tag=a&tag=b#/route?utm_source=inside", content: "" });
  for (const mode of ["legacy", "replace", "keep", "strip"]) {
    const url = new URL(buildLink({ ...input, options: { formatting: "underscore", existing: mode } }, emptyState(), "id").url);
    assert.equal(url.searchParams.get("utm_source"), mode === "keep" ? "old" : "example_source");
    assert.equal(url.searchParams.get("utm_content"), ["keep", "replace"].includes(mode) ? "old" : null);
    assert.equal(url.searchParams.has("utm_custom"), mode !== "strip");
    assert.deepEqual(url.searchParams.getAll("tag"), ["a", "b"]);
    assert.equal(url.hash, "#/route?utm_source=inside");
  }
});
test("custom key collisions, unsafe destinations and invalid saved data fail explicitly", () => {
  for (const custom of [[{ key: "utm_source", value: "x" }], [{ key: "learn_link_id", value: "x" }], [{ key: "x", value: "a" }, { key: "x", value: "b" }]]) assert.throws(() => buildLink(draft({ custom }), emptyState()), /unique|separate/);
  for (const destination of ["http://example.com", "https://user@example.com", "https://example.com:8443", "javascript:alert(1)"]) assert.throws(() => buildLink(draft({ destination }), emptyState()), /HTTPS/);
  assert.throws(() => parseBackup(JSON.stringify({ app: "utm-qr-studio", version: 1 })), /not supported/);
  const state = emptyState(); createLink(state, draft());
  state.links[0].url += "tampered";
  assert.throws(() => validateState(state), /does not match/);
});
test("stable record IDs deduplicate repeated saves but conflict on changed payloads", () => {
  const state = emptyState();
  const input = draft({ recordId: "stable-id" });
  const first = createLink(state, input);
  assert.deepEqual(createLink(state, input), first);
  assert.equal(state.links.length, 1);
  assert.throws(() => createLink(state, { ...input, content: "changed" }), /conflict/);
});
test("new backup preserves styles, presets, preferences and CSV options", () => {
  const state = emptyState();
  state.settings.theme = "dark";
  state.presets.push({ id: "preset-id", name: "Example", design: { ...DEFAULT_DESIGN, modules: "dots" } });
  createLink(state, draft({ short: "https://gh.io/example/demo", design: { ...DEFAULT_DESIGN, payload: "short", modules: "rounded" } }));
  const restored = parseBackup(toBackup(state));
  assert.deepEqual(restored, state);
  const target = emptyState(); mergeBackup(target, restored);
  assert.deepEqual(target.links, restored.links);
  assert.deepEqual(target.settings, restored.settings);
  assert.deepEqual(target.presets, restored.presets);
  assert.match(toCsv(state), /https:\/\/gh.io\/example\/demo/);
  assert.match(toCsv(state), /""payload"":""short""/);
  assert.match(toCsv(state), /No initiative/);
  const conflict = structuredClone(restored);
  conflict.presets[0].design.modules = "square";
  assert.throws(() => mergeBackup(structuredClone(target), conflict), /presets ID conflict/);
  conflict.presets[0].id = "green";
  assert.throws(() => validateState(conflict), /reserved/);
});
test("short-link normalization and observed Slack syntax, without service execution", () => {
  assert.equal(normalizeShort("https://gh.io/example/path"), "example/path");
  const url = "https://example.com/?x=1#route";
  assert.deepEqual(shortCommands("example/path", url, "2026-11-01", "2026-11-30", true), {
    short: "https://gh.io/example/path",
    create: `.shorten ${url} to example/path`,
    edit: `.shorten edit https://gh.io/example/path to ${url}`,
    report: ".shorten report https://gh.io/example/path between 2026-11-01 and 2026-11-30 --datewise",
  });
  assert.equal(shortCommands("example", "").report, ".shorten report https://gh.io/example");
  for (const input of ["https://evil.example/slug", "a//b", "../x", "a?b", "a b", "https://gh.io/a#b"]) assert.throws(() => normalizeShort(input));
  for (const dates of [["2026-11-01", ""], ["2026-11-30", "2026-11-01"], ["2026-02-31", "2026-03-01"]]) assert.throws(() => shortCommands("example", url, ...dates));
});
test("QR controls validate colors, shapes, bounds and forced capacity without shrinking URLs", () => {
  for (const modules of ["square", "rounded", "extra-rounded", "dots", "classy", "classy-rounded"]) {
    const result = createQr("https://example.com/", { ...DEFAULT_DESIGN, modules, finder: "circle", center: "circle" });
    assert.match(result.svg, /<svg/);
  }
  for (const correction of ["L", "M", "Q", "H"]) assert.equal(createQr("https://example.com/", { ...DEFAULT_DESIGN, correction }).correction, correction);
  const long = "https://example.com/".padEnd(2200, "a");
  assert.equal(createQr(long).correction, "M");
  assert.throws(() => createQr(long, { ...DEFAULT_DESIGN, correction: "H" }), /capacity/);
  for (const change of [{ colors: { ...DEFAULT_DESIGN.colors, data: '"><script>' } }, { quiet: -1 }, { logoSize: 1 }, { outputSize: 100000 }]) assert.throws(() => validateDesign({ ...DEFAULT_DESIGN, ...change }));
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#ffffff", "#ffffff"), 1);
});
