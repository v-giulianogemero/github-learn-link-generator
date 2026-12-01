import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function start(page) {
  await page.goto("./");
  await expect(page.locator("#title")).toBeEnabled();
}
async function state(page) { return page.evaluate(async () => new (await import("./storage.mjs")).Store().read()); }
async function fill(page) {
  await page.locator("#campaign").fill("Example Campaign");
  await page.locator("#destination").fill("https://example.com/?lang=en#/route?tab=overview");
  await expect(page.locator("#qr-result")).toBeEnabled();
}
async function download(page, selector) {
  const pending = page.waitForEvent("download");
  await page.locator(selector).click();
  const result = await pending;
  return { bytes: await readFile(await result.path()), name: result.suggestedFilename() };
}
async function decodedSvg(page, bytes, size = 800) {
  return page.evaluate(async ({ svg, size }) => {
    const { svgCanvas, decodeCanvas } = await import("./images.mjs");
    return decodeCanvas(await svgCanvas(svg, size));
  }, { svg: bytes.toString(), size });
}
async function png(page, color = "#c22", mime = "image/png") {
  return Buffer.from(await page.evaluate(({ color, mime }) => {
    const c = document.createElement("canvas"); c.width = c.height = 100;
    const ctx = c.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(25, 25, 50, 50);
    return c.toDataURL(mime).split(",")[1];
  }, { color, mime }), "base64");
}
async function confirm(page) {
  await page.locator("#action-confirm").click();
  await expect(page.locator("#action-dialog")).not.toBeVisible();
}
async function backup(page, data) {
  await page.locator("#backup-file").setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
}

test("parity builder: optional initiative/title, final custom ID, fields, formatting, policies and one-record export", async ({ page }) => {
  await start(page); await fill(page);
  await page.locator("#advanced-settings summary").click();
  await expect(page.locator("#link-id-key")).toHaveValue("learn_link_id");
  await page.locator("#link-id-key").fill("example_id");
  await page.locator("#link-id-value").fill("Example-42");
  await page.locator("#formatting").selectOption("none");
  await page.locator("#source").fill(" Example Source ");
  await page.locator("#campaignId").fill("Campaign-ID");
  await page.locator("#add-custom").click();
  await page.getByRole("textbox", { name: "Custom parameter name", exact: true }).fill("audience");
  await page.getByRole("textbox", { name: "Custom parameter value", exact: true }).fill("Example Team");
  await expect(page.locator("#preview-url")).toContainText("example_id=Example-42");
  const preview = await page.locator("#preview-url").textContent();
  const svg = await download(page, "#qr-result");
  expect(await decodedSvg(page, svg.bytes)).toBe(preview);
  const saved = await state(page);
  expect(saved.links).toHaveLength(1);
  expect(saved.links[0].initiativeId).toBe("");
  expect(saved.links[0].title).toBe("Example Campaign / email");
  expect(saved.links[0].source).toBe(" Example Source ");
  expect(new URL(saved.links[0].url).hash).toBe("#/route?tab=overview");
  await download(page, "#download-png");
  expect((await state(page)).links).toEqual(saved.links);
  await page.locator('[data-view="history"]').click();
  await page.locator("#filter-initiative").selectOption("__none__");
  await expect(page.locator(".link-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("#preview-url")).toHaveText(preview);
  await expect(page.locator("#link-id-value")).toHaveValue("Example-42");
  await page.locator("#title").fill("Changed metadata by new draft");
  await page.locator("#save-link").click();
  await expect(page.locator("#nav-count")).toHaveText("2");
  expect((await state(page)).links[1]).toEqual(saved.links[0]);
  await page.locator("#new-link").click();
  await page.locator("#destination").fill("https://example.com/?utm_source=Old&utm_medium=email&utm_campaign=old&utm_content=Old+Content&utm_extra=x&tag=1#route");
  await page.locator("#advanced-settings summary").click();
  await page.locator("#existing-policy").selectOption("keep");
  await expect(page.locator("#preview-url")).toContainText("utm_source=Old");
  await page.locator("#move-existing").click();
  await expect(page.locator("#source")).toHaveValue("Old");
  await expect(page.locator("#campaign")).toHaveValue("old");
  await expect(page.locator("#destination")).toHaveValue("https://example.com/?utm_extra=x&tag=1#route");
  await page.locator("#existing-policy").selectOption("strip");
  await expect(page.locator("#preview-url")).not.toContainText("utm_extra");
  await page.locator("#medium-qr").check();
  await expect(page.locator("#medium")).toHaveValue("qr");
});

test("short-link management is absent from every view; gh.io remains an ordinary HTTPS destination", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await start(page); await fill(page);
  const removed = "#short-slug, #slug-suggestions, #open-short, #short-status, #short-create, #short-edit, #short-report, #copy-create-command, #copy-edit-command, #copy-report-command, #report-start, #report-end, #report-daily, #qr-payload-choice";
  await expect(page.locator(removed)).toHaveCount(0);
  const requests = [];
  page.on("request", (r) => { if (!r.url().startsWith("blob:")) requests.push(r.url()); });
  await page.locator("#destination").fill("https://gh.io/example-route?lang=en#details");
  await page.locator("#save-link").click();
  await expect(page.locator("#saved-actions")).toBeVisible();
  const link = (await state(page)).links[0];
  expect(new URL(link.url).hostname).toBe("gh.io");
  expect(new URL(link.url).searchParams.get("utm_campaign")).toBe("example_campaign");
  expect(link.design.payload).toBe("tagged");
  expect(link.short).toBe("");
  expect(await decodedSvg(page, (await download(page, "#qr-result")).bytes)).toBe(link.url);
  for (const view of ["history", "dashboard", "how-to-use", "initiatives", "builder"]) {
    await page.locator(`[data-view="${view}"]`).click();
    await expect(page.locator(`#${view}`)).not.toContainText(/Slack|shorten-chatops|Manual gh.io|Copy report|gh.io candidates|gh.io links|back-half|Retarget or report/i);
  }
  await page.locator('[data-view="dashboard"]').click();
  await page.locator("#dashboard-connect").click();
  await expect(page.locator("#tracking-dialog")).not.toContainText(/Slack|Copy report|gh.io/i);
  await page.keyboard.press("Escape");
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test("historical short QR payloads survive reload, design changes and backup restore; new links always use tagged URLs", async ({ page, browser, baseURL }) => {
  await start(page);
  const historical = await page.evaluate(async () => {
    const { emptyState, createLink } = await import("./core.mjs");
    const { DEFAULT_DESIGN } = await import("./studio.mjs");
    const state = emptyState();
    const design = { ...DEFAULT_DESIGN, payload: "short" };
    state.settings.design = design;
    state.presets.push({ id: "historical-style", name: "Historical style", design });
    createLink(state, {
      format: 2, recordId: "historical-record", title: "Historical QR",
      destination: "https://learn.github.com/?topic=example#route", source: "example",
      medium: "learning_path", campaign: "historical", short: "legacy/qr-2026", design,
    });
    return state;
  });
  const payload = "https://gh.io/legacy/qr-2026";
  const original = historical.links[0];
  expect(original.url).not.toBe(payload);
  await backup(page, historical); await page.locator("#confirm-import").click();
  await expect(page.locator("#nav-count")).toHaveText("1");
  expect((await state(page)).links).toEqual(historical.links);
  expect((await state(page)).settings).toEqual(historical.settings);
  await page.reload();
  expect((await state(page)).settings).toEqual(historical.settings);
  await page.locator('[data-view="history"]').click();
  await expect(page.locator(".link-card")).toContainText(`QR encoded URL: ${payload}`);
  await expect(page.getByRole("button", { name: "Copy report", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "QR code", exact: true }).click();
  await expect(page.locator("#dialog-qr-payload")).toHaveText(payload);
  const svg = await download(page, "#download-qr");
  expect(await decodedSvg(page, svg.bytes)).toBe(payload);
  const pngFile = await download(page, "#dialog-png");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("#preview-url")).toHaveText(original.url);
  await expect(page.locator("#qr-payload")).toHaveText(payload);
  await page.locator("#checker-file").setInputFiles({ name: "historical.png", mimeType: "image/png", buffer: pngFile.bytes });
  await expect(page.locator("#checker-payload")).toHaveText(payload);
  expect((await download(page, "#qr-result")).bytes).toEqual(svg.bytes);
  expect((await state(page)).links).toEqual(historical.links);
  await page.locator("#qr-preset").selectOption("mono");
  await expect(page.locator("#qr-payload")).toHaveText(payload);
  await page.locator("#save-design").click();
  await expect(page.locator("#notice")).toContainText("QR design updated");
  const updated = (await state(page)).links[0];
  expect(updated).toMatchObject({ ...original, design: { ...original.design, colors: { data: "#000000", finder: "#000000", center: "#000000", background: "#ffffff" } } });
  expect(await decodedSvg(page, (await download(page, "#qr-result")).bytes)).toBe(payload);
  const exported = JSON.parse((await download(page, "#download-backup")).bytes);
  await page.locator('[data-view="history"]').click();
  const csv = (await download(page, "#export-csv")).bytes.toString();
  expect(csv).toContain(original.url);
  expect(csv).toContain(payload);
  expect(csv).toContain('"unverified"');
  const other = await browser.newContext({ baseURL });
  try {
    const target = await other.newPage(); await start(target); await backup(target, exported);
    await target.locator("#confirm-import").click();
    await expect(target.locator("#nav-count")).toHaveText("1");
    expect((await state(target)).links).toEqual(exported.links);
    expect((await state(target)).presets).toEqual(exported.presets);
    await target.reload(); await target.locator('[data-view="history"]').click();
    await target.getByRole("button", { name: "QR code", exact: true }).click();
    expect(await decodedSvg(target, (await download(target, "#download-qr")).bytes)).toBe(payload);
  } finally { await other.close(); }
  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  const duplicated = await download(page, "#qr-result");
  const copy = (await state(page)).links[0];
  expect(copy.design.payload).toBe("tagged"); expect(copy.short).toBe("");
  expect(copy.id).not.toBe(original.id);
  expect(await decodedSvg(page, duplicated.bytes)).toBe(copy.url);
  await page.locator("#new-link").click(); await fill(page);
  await page.locator("#qr-preset").selectOption("historical-style");
  const newSvg = await download(page, "#qr-result");
  const fresh = (await state(page)).links[0];
  expect(fresh.design.payload).toBe("tagged"); expect(fresh.short).toBe("");
  expect(await decodedSvg(page, newSvg.bytes)).toBe(fresh.url);
  expect((await state(page)).links.find((item) => item.id === original.id)).toEqual(updated);
});

test("QR styles, themes, output sizes, saved presets, PNG/SVG equality and image clipboard errors", async ({ page }) => {
  test.setTimeout(120000);
  await start(page); await fill(page);
  const payload = await page.locator("#preview-url").textContent();
  await page.locator("#app-theme").selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(13, 17, 23)");
  await expect(page.locator("#qr-theme")).toHaveValue("light");
  for (const shape of ["square", "rounded", "extra-rounded", "dots", "classy", "classy-rounded"]) {
    await page.locator("#qr-modules").selectOption(shape);
    const svg = await download(page, "#qr-result");
    const decoded = await decodedSvg(page, svg.bytes);
    if (["square", "rounded"].includes(shape)) expect(decoded).toBe(payload);
    await expect(page.locator("#qr-quality")).toContainText(`800px: ${decoded === payload ? "decoded exactly" : "not decoded"}`);
    expect((await state(page)).links[0].design.modules).toBe(shape);
  }
  await page.locator("#qr-modules").selectOption("square");
  for (const shape of ["square", "rounded", "circle"]) {
    await page.locator("#qr-finder").selectOption(shape);
    await page.locator("#qr-center").selectOption("circle");
    const decoded = await decodedSvg(page, (await download(page, "#qr-result")).bytes);
    await expect(page.locator("#qr-quality")).toContainText(`800px: ${decoded === payload ? "decoded exactly" : "not decoded"}`);
    expect((await state(page)).links[0].design).toMatchObject({ finder: shape, center: "circle" });
  }
  await page.locator("#qr-preset").selectOption("contrast");
  await expect(page.locator("#color-data")).toHaveValue("#14532d");
  await page.locator("#qr-preset").selectOption("mono");
  await expect(page.locator("#color-data")).toHaveValue("#000000");
  await page.locator("#qr-theme").selectOption("dark");
  await expect(page.locator("#palette-label")).toContainText("dark");
  await page.locator("#qr-theme").selectOption("light");
  for (const size of [512, 800, 1024, 2048]) {
    await page.locator("#qr-outputSize").selectOption(String(size));
    const file = await download(page, "#download-png");
    expect(file.name).toMatch(/\.png$/);
    expect(file.bytes.readUInt32BE(16)).toBe(size);
    expect(file.bytes.readUInt32BE(20)).toBe(size);
    await page.locator("#checker-file").setInputFiles({ name: "qr.png", mimeType: "image/png", buffer: file.bytes });
    await expect(page.locator("#checker-payload")).toHaveText(payload);
  }
  await page.locator("#save-preset").click();
  await page.locator('#action-fields input[name="name"]').fill("Example mono");
  await confirm(page);
  const saved = await state(page);
  expect(saved.presets).toHaveLength(1); expect(saved.links).toHaveLength(1);
  await page.reload();
  await expect(page.locator("#app-theme")).toHaveValue("dark");
  await expect(page.locator("#qr-outputSize")).toHaveValue("2048");
  await page.locator("#qr-preset").selectOption(saved.presets[0].id);
  await page.locator("#delete-preset").click(); await confirm(page);
  expect((await state(page)).presets).toHaveLength(0);
  await page.locator('[data-view="history"]').click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write: async () => { throw new Error("Denied"); } } }); });
  await page.locator("#copy-image").click();
  await expect(page.locator("#error")).toContainText("clipboard");
  expect((await state(page)).links).toHaveLength(1);
});

test("safe local logos trim edges, persist in backups, reject active/oversized images and support drop/paste", async ({ page, browser, baseURL }) => {
  await start(page); await fill(page);
  await page.getByText("Center image", { exact: true }).click();
  const bytes = await png(page);
  await page.locator("#logo-file").setInputFiles({ name: "example.png", mimeType: "image/png", buffer: bytes });
  await expect(page.locator("#notice")).toContainText("transparent edges trimmed");
  const image = (await state(page)).images[0];
  expect(Buffer.from(image.data.split(",")[1], "base64").readUInt32BE(16)).toBe(50);
  await page.locator("#qr-tint").selectOption("custom");
  await page.locator("#qr-tintColor").fill("#123456");
  await page.locator("#qr-backdrop").selectOption("circle");
  const svg = await download(page, "#qr-result");
  const original = await state(page);
  expect(original.links[0].design.logo).toBe(image.id);
  expect(await decodedSvg(page, svg.bytes)).toBe(original.links[0].url);
  await page.locator("#checker-file").setInputFiles({ name: "export.svg", mimeType: "image/svg+xml", buffer: svg.bytes });
  await expect(page.locator("#checker-payload")).toHaveText(original.links[0].url);
  const data = (await download(page, "#download-backup")).bytes;
  const other = await browser.newContext({ baseURL });
  try {
    const target = await other.newPage(); await start(target); await backup(target, JSON.parse(data));
    await target.locator("#confirm-import").click();
    await expect(target.locator("#notice")).toContainText("Imported 1");
    expect(await state(target)).toMatchObject({ images: original.images, presets: original.presets, links: original.links, settings: original.settings });
    await target.locator('[data-view="history"]').click();
    await target.getByRole("button", { name: "QR code", exact: true }).click();
    expect((await download(target, "#download-qr")).bytes).toEqual(svg.bytes);
  } finally { await other.close(); }
  const conflicting = structuredClone(original);
  conflicting.images.unshift({ ...image, id: "new-before-conflict" });
  conflicting.images[1].data = `data:image/png;base64,${(await png(page, "#000000")).toString("base64")}`;
  await backup(page, conflicting); await page.locator("#confirm-import").click();
  await expect(page.locator("#import-error")).toContainText("images ID conflict");
  expect(await state(page)).toEqual(original);
  await page.locator('#import-dialog [data-close]').first().click();
  const requests = [];
  page.on("request", (r) => { if (!r.url().startsWith("blob:")) requests.push(r.url()); });
  const bad = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="https://example.com/private.png"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><defs><linearGradient id="a" href="//example.com/private.svg"/></defs><rect width="10" height="10" fill="url(#a)"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"/>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="900000" height="900000"><rect width="1" height="1"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">&x;</svg>',
  ];
  for (const source of bad) {
    await page.locator("#logo-file").setInputFiles({ name: "bad.svg", mimeType: "image/svg+xml", buffer: Buffer.from(source) });
    await expect(page.locator("#error")).toBeVisible();
    expect((await state(page)).images).toEqual(original.images);
  }
  const huge = Buffer.from(bytes); huge.writeUInt32BE(100000, 16);
  await page.locator("#logo-file").setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: huge });
  await expect(page.locator("#error")).toContainText("safe limit");
  await page.locator("#remove-image").click(); await page.locator("#action-confirm").click();
  await expect(page.locator("#action-error")).toContainText("missing image");
  await page.locator('#action-dialog [data-close]').click();
  for (const kind of ["drop", "paste"]) {
    await page.locator("#logo-drop").evaluate((node, { kind, data }) => {
      const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], `example-${kind}.png`, { type: "image/png" });
      const transfer = new DataTransfer(); transfer.items.add(file);
      node.dispatchEvent(kind === "drop" ? new DragEvent("drop", { bubbles: true, dataTransfer: transfer }) : new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer }));
    }, { kind, data: bytes.toString("base64") });
    await expect.poll(async () => (await state(page)).images.length).toBe(kind === "drop" ? 2 : 3);
  }
  expect(requests).toEqual([]);
});

test("checker distinguishes payload text, unsafe URLs, unsupported images and explicit safe loading", async ({ page }) => {
  await start(page); await fill(page);
  const svg = await download(page, "#qr-result");
  await page.locator("#checker-file").setInputFiles({ name: "example.svg", mimeType: "image/svg+xml", buffer: svg.bytes });
  const original = (await state(page)).links[0];
  await expect(page.locator("#checker-payload")).toHaveText(original.url);
  await expect(page.locator("#checker-fields")).toContainText("utm_campaign");
  await page.locator("#checker-load").click();
  await expect(page.locator("#campaign")).toHaveValue(original.campaign);
  expect((await state(page)).links).toHaveLength(1);
  for (const text of ["Not a URL", "javascript:alert(1)"]) {
    const code = await page.evaluate(async (text) => {
      const { qrcode } = await import("./vendor/qrcode.mjs"); const qr = qrcode(0, "M"); qr.addData(text); qr.make();
      return qr.createSvgTag({ cellSize: 10, margin: 40 });
    }, text);
    await page.locator("#checker-file").setInputFiles({ name: "text.svg", mimeType: "image/svg+xml", buffer: Buffer.from(code) });
    await expect(page.locator("#checker-payload")).toHaveText(text);
    await expect(page.locator("#checker-load")).not.toBeVisible();
    await expect(page.locator("#checker-status")).toContainText("not a supported safe HTTPS");
  }
  await page.locator("#checker-file").setInputFiles({ name: "blank.png", mimeType: "image/png", buffer: await png(page) });
  await expect(page.locator("#checker-status")).toContainText("No QR code decoded");
  await page.locator("#checker-file").setInputFiles({ name: "bad.txt", mimeType: "text/plain", buffer: Buffer.from("abc") });
  await expect(page.locator("#checker-status")).toContainText("Unsupported image format");
});

test("library and initiative metadata, deletion confirmations, dashboard no-initiative and migration preserve URLs", async ({ page }) => {
  await start(page);
  const legacy = {
    version: 1, updatedAt: "2026-10-27T00:00:00.000Z",
    initiatives: [{ id: "legacy-group", name: "Legacy group", campaign: "legacy", notes: "", createdAt: "2026-10-27T00:00:00.000Z" }],
    links: [{ id: "legacy-id", title: "Old link", destination: "https://learn.github.com/#learn", initiativeId: "legacy-group", source: "newsletter", medium: "email", campaign: "legacy", content: "", term: "", notes: "", createdAt: "2026-10-27T00:00:00.000Z", archived: false,
      url: "https://learn.github.com/?utm_source=newsletter&utm_medium=email&utm_campaign=legacy&learn_link_id=legacy-id#learn" }],
  };
  await backup(page, legacy); await page.locator("#confirm-import").click();
  await expect(page.locator("#nav-count")).toHaveText("1");
  expect((await state(page)).links[0]).toEqual(legacy.links[0]);
  await page.locator('[data-view="initiatives"]').click();
  await page.getByRole("button", { name: "Edit details", exact: true }).click();
  await page.locator('#action-fields input[name="name"]').fill("Renamed group");
  await confirm(page);
  expect((await state(page)).initiatives[0].campaign).toBe("legacy");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.locator("#action-confirm").click();
  await expect(page.locator("#action-error")).toContainText("has saved links");
  await page.locator('#action-dialog [data-close]').click();
  await page.locator('[data-view="history"]').click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("#preview-url")).toHaveText(legacy.links[0].url);
  const svg = await download(page, "#qr-result");
  expect(await decodedSvg(page, svg.bytes)).toBe(legacy.links[0].url);
  expect((await state(page)).links[0]).toEqual(legacy.links[0]);
  await page.locator("#new-link").click(); await fill(page);
  await page.locator("#save-link").click(); await expect(page.locator("#nav-count")).toHaveText("2");
  await page.locator('[data-view="dashboard"]').click();
  await expect(page.locator("#stats")).toContainText("Active");
  await expect(page.locator("#initiative-chart")).toContainText("No initiative");
  await page.locator('[data-view="history"]').click();
  await page.locator(".link-card").first().getByRole("button", { name: "Delete", exact: true }).click();
  await page.locator('#action-dialog [data-close]').click();
  expect((await state(page)).links).toHaveLength(2);
  await page.locator("#clear-library").click(); await confirm(page);
  expect((await state(page)).links).toHaveLength(0);
  await page.locator('[data-view="initiatives"]').click();
  await page.getByRole("button", { name: "Delete", exact: true }).click(); await confirm(page);
  expect((await state(page)).initiatives).toHaveLength(0);
});

test("stale render cannot export earlier payload; forced capacity and low-quality styles surface errors", async ({ page }) => {
  await start(page); await fill(page);
  await page.evaluate(() => {
    window.realDecode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return window.realDecode.call(this);
    };
  });
  await page.locator("#content").fill("old");
  await page.locator("#content").fill("latest");
  await expect(page.locator("#qr-result")).toBeEnabled();
  const svg = await download(page, "#qr-result");
  const saved = (await state(page)).links[0];
  expect(saved.content).toBe("latest");
  expect(await decodedSvg(page, svg.bytes)).toBe(saved.url);
  await page.evaluate(() => { HTMLImageElement.prototype.decode = window.realDecode; });
  await page.locator("#destination").fill(`https://example.com/?q=${"a".repeat(1500)}`);
  await page.locator("#qr-correction").selectOption("H");
  await expect(page.locator("#qr-status")).toContainText("capacity");
  await expect(page.locator("#qr-result")).toBeDisabled();
  await page.locator("#qr-correction").selectOption("auto");
  await expect(page.locator("#qr-result")).toBeEnabled();
  await page.locator("#color-data").fill("#ffffff");
  await expect(page.locator("#saved-qr-help")).toContainText("Low contrast");
  await expect(page.locator("#qr-quality")).toContainText("not decoded");
  await page.locator("#high-contrast").click();
  await expect(page.locator("#color-data")).toHaveValue("#14532d");
});

test("in-place v1 migration is read-only until a successful atomic write; concurrent settings/assets survive", async ({ page, context }) => {
  await start(page);
  const legacy = await page.evaluate(async () => {
    const { emptyState, createInitiative, createLink } = await import("./core.mjs");
    const state = emptyState();
    const group = createInitiative(state, { name: "Migration example", campaign: "migration" });
    createLink(state, { title: "Existing URL", destination: "https://learn.github.com/#learn", initiativeId: group.id, source: "newsletter", medium: "email" });
    const legacy = { version: 1, initiatives: state.initiatives, links: state.links, updatedAt: new Date().toISOString() };
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("learn-campaign-links", 1);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("library", "readwrite");
        tx.objectStore("library").put(legacy, "state");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    return legacy;
  });
  const raw = () => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("learn-campaign-links", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction("library", "readonly"), get = tx.objectStore("library").get("state");
      tx.oncomplete = () => { db.close(); resolve(get.result); };
    };
  }));
  await page.reload(); await expect(page.locator("#nav-count")).toHaveText("1");
  expect(await raw()).toEqual(legacy);
  expect((await state(page)).links).toEqual(legacy.links);
  await page.evaluate(() => {
    window.realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => { throw new DOMException("Synthetic quota", "QuotaExceededError"); };
  });
  await page.locator("#app-theme").selectOption("dark");
  await expect(page.locator("#error")).toContainText("No existing data was overwritten");
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
  expect(await raw()).toEqual(legacy);
  const other = await context.newPage(); await start(other);
  const image = (await png(page)).toString("base64");
  await Promise.all([
    page.evaluate(async () => new (await import("./storage.mjs")).Store().settings({ theme: "dark" })),
    other.evaluate(async (data) => new (await import("./storage.mjs")).Store().addAsset("images", { id: "concurrent-image", name: "Example image", data: `data:image/png;base64,${data}` }), image),
  ]);
  const current = await raw();
  expect(current.version).toBe(2); expect(current.settings.theme).toBe("dark");
  expect(current.links).toEqual(legacy.links); expect(current.images).toHaveLength(1);
  await other.close();
  await page.reload();
  await page.locator('[data-view="history"]').click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  expect(await decodedSvg(page, (await download(page, "#qr-result")).bytes)).toBe(legacy.links[0].url);
  expect((await state(page)).links).toEqual(legacy.links);
});

test("image formats, local SVG bounds, unused-image removal, and corrupted backup image rejection", async ({ page }) => {
  await start(page); await fill(page);
  await page.getByText("Center image", { exact: true }).click();
  for (const [name, mimeType, buffer] of [
    ["example.jpg", "image/jpeg", await png(page, "#163", "image/jpeg")],
    ["example.webp", "image/webp", Buffer.from("UklGRjIAAABXRUJQVlA4ICYAAABwAQCdASoQABAAAUAmJZgCdAF1AAD+934sYsPDa//AfxL+wLEAAA==", "base64")],
    ["example.svg", "image/svg+xml", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="25" y="25" width="50" height="50" fill="#163"/></svg>')],
  ]) {
    const before = (await state(page)).images.length;
    await page.locator("#logo-file").setInputFiles({ name, mimeType, buffer });
    await expect.poll(async () => (await state(page)).images.length).toBe(before + 1);
    await page.locator("#remove-image").click(); await confirm(page);
    expect((await state(page)).images).toHaveLength(before);
  }
  const malicious = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="u\\72l(//example.com/test)"/></svg>';
  await page.locator("#logo-file").setInputFiles({ name: "escaped.svg", mimeType: "image/svg+xml", buffer: Buffer.from(malicious) });
  await expect(page.locator("#error")).toContainText("unescaped");
  await page.locator("#logo-file").setInputFiles({ name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(page.locator("#error")).toContainText("10 MB");
  const data = await state(page);
  const truncated = (await png(page)).subarray(0, 33);
  await backup(page, { ...data, images: [{ id: "broken", name: "Broken", data: `data:image/png;base64,${truncated.toString("base64")}` }] });
  await expect(page.locator("#error")).toContainText("cannot be decoded");
  await expect(page.locator("#import-dialog")).not.toBeVisible();
  expect(await state(page)).toEqual(data);
  const gif = await page.evaluate(async () => {
    const { qrcode } = await import("./vendor/qrcode.mjs"), qr = qrcode(0, "M");
    qr.addData("https://learn.github.com/?utm_source=example"); qr.make();
    return qr.createDataURL(8, 32).split(",")[1];
  });
  await page.locator("#checker-file").setInputFiles({ name: "example.gif", mimeType: "image/gif", buffer: Buffer.from(gif, "base64") });
  await expect(page.locator("#checker-payload")).toHaveText("https://learn.github.com/?utm_source=example");
  const jpeg = await page.evaluate(async () => {
    const { createQr } = await import("./qr.mjs"), { svgCanvas } = await import("./images.mjs");
    return (await svgCanvas(createQr("https://learn.github.com/").svg, 800)).toDataURL("image/jpeg").split(",")[1];
  });
  await page.locator("#checker-file").setInputFiles({ name: "example.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpeg, "base64") });
  await expect(page.locator("#checker-payload")).toHaveText("https://learn.github.com/");
});

test("design controls and copy-image bytes persist exactly; invalid style cannot export an older QR", async ({ page }) => {
  await start(page); await fill(page);
  await page.getByText("Center image", { exact: true }).click();
  const payload = await page.locator("#preview-url").textContent();
  for (const backdrop of ["none", "rounded", "square", "circle"]) {
    await page.locator("#qr-backdrop").selectOption(backdrop);
    await page.locator("#qr-tint").selectOption(backdrop === "none" ? "original" : backdrop === "rounded" ? "white" : backdrop === "square" ? "black" : "custom");
    await page.locator("#qr-tintColor").fill("#143a24");
    await page.locator("#qr-backdropColor").fill("#eeeeee");
    await page.locator("#qr-padding").fill("0.12");
    await page.locator("#qr-logoSize").fill("0.10");
    const svg = await download(page, "#qr-result");
    expect(await decodedSvg(page, svg.bytes)).toBe(payload);
    expect((await state(page)).links[0].design).toMatchObject({ backdrop, padding: 0.12, logoSize: 0.1, backdropColor: "#eeeeee" });
  }
  await page.locator("#qr-theme").selectOption("system");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("#palette-label")).toContainText("dark");
  await page.locator("#app-theme").selectOption("light");
  await expect(page.locator("#palette-label")).toContainText("dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.locator("#app-theme").selectOption("system");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(13, 17, 23)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("#palette-label")).toContainText("light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      write: async ([item]) => {
        const blob = await item.getType("image/png");
        const { fileCanvas, decodeCanvas } = await import("./images.mjs");
        window.copiedImage = decodeCanvas(await fileCanvas(new File([blob], "copied.png", { type: "image/png" }), true));
      },
    } });
  });
  await page.locator("#copy-image").click();
  await expect(page.locator("#notice")).toContainText("QR image copied");
  expect(await page.evaluate(() => window.copiedImage)).toBe(payload);
  expect((await state(page)).links).toHaveLength(1);
  await page.locator("#qr-quiet").fill("-1");
  await expect(page.locator("#error")).toContainText("quiet zone");
  await expect(page.locator("#qr-result")).toBeDisabled();
  await page.locator("#qr-quiet").fill("0");
  await expect(page.locator("#saved-qr-help")).toContainText("at least 4");
  await page.locator("#high-contrast").click();
  await expect(page.locator("#qr-quiet")).toHaveValue("4");
});

test("HTTPS conversion, custom-ID removal, paginated filters and backup conflicts preserve local records", async ({ page }) => {
  await start(page); await fill(page);
  await page.locator("#destination").fill("http://example.com/?lang=en#/route?tab=overview");
  await expect(page.locator("#preview-message")).toContainText("HTTPS");
  await page.locator("#use-https").click();
  await expect(page.locator("#destination")).toHaveValue("https://example.com/?lang=en#/route?tab=overview");
  await page.locator("#advanced-settings summary").click();
  const firstId = await page.locator("#link-id-value").inputValue();
  await page.locator("#new-id").click();
  await expect(page.locator("#link-id-value")).not.toHaveValue(firstId);
  await page.locator("#link-id-on").uncheck();
  await page.locator("#add-custom").click();
  await page.locator("#custom-parameters button").click();
  await expect(page.locator("#custom-parameters input")).toHaveCount(0);
  await page.locator("#save-link").click();
  await expect(page.locator("#nav-count")).toHaveText("1");
  const saved = await state(page);
  expect(new URL(saved.links[0].url).searchParams.has("learn_link_id")).toBe(false);
  await page.evaluate(async () => {
    const { Store } = await import("./storage.mjs"), store = new Store();
    const original = (await store.read()).links[0];
    await store.transact((state) => {
      for (let i = 1; i < 53; i++) state.links.push({ ...original, id: `page-${i}`, title: `Example ${i}`, archived: i === 52 });
    });
  });
  await page.reload(); await page.locator('[data-view="history"]').click();
  await expect(page.locator(".link-card")).toHaveCount(50);
  await page.locator("#load-more").click(); await expect(page.locator(".link-card")).toHaveCount(52);
  await page.locator("#search").fill("Example 51"); await expect(page.locator(".link-card")).toHaveCount(1);
  await page.locator("#include-archived").check();
  await page.locator("#clear-filters").click();
  await expect(page.locator(".link-card")).toHaveCount(50);
  await expect(page.locator("#include-archived")).not.toBeChecked();
  const original = await state(page);
  const incoming = structuredClone(original);
  incoming.links[0].design.modules = "rounded";
  await backup(page, incoming); await page.locator("#confirm-import").click();
  await expect(page.locator("#import-error")).toContainText("design conflict");
  expect(await state(page)).toEqual(original);
});
