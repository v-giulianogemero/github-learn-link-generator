import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { loadedModuleUrl } from "./browser-modules.mjs";

const prefix = "/github-learn-link-generator/";
const unversioned = (source) => source.replace(/\?v=[a-f0-9]{12}/g, "");

// The old preset contract, served at its original cacheable URL. Other modules
// are also cached without versions, matching the pre-fix Pages deployment.
const legacyApp = `
import { Store } from "./storage.mjs";
import "./qr.mjs";
import "./images.mjs";
const presets = {
  email: ["newsletter", "email"], qr: ["event", "qr"], event: ["event", "event"],
  social: ["linkedin", "social"], partner: ["partner", "referral"],
  learning_path: ["learning_path", "learning_path"],
};
const library = await new Store().read();
document.getElementById("nav-count").textContent = library.links.length;
document.getElementById("link-fields").disabled = false;
document.querySelectorAll("[data-preset]").forEach(button => {
  button.addEventListener("click", () => {
    [document.getElementById("source").value, document.getElementById("medium").value] = presets[button.dataset.preset];
  });
});
try {
  for (const button of document.querySelectorAll("[data-preset]")) {
    button.setAttribute("aria-pressed", String(presets[button.dataset.preset][1] === document.getElementById("medium").value));
  }
} catch (error) {
  document.getElementById("error").textContent = error.message;
  document.getElementById("error").hidden = false;
}
`;

async function state(page) {
  return page.evaluate(async (url) => new (await import(url)).Store().read(), await loadedModuleUrl(page, "storage.mjs"));
}

async function download(page, selector) {
  const pending = page.waitForEvent("download");
  await page.locator(selector).click();
  return readFile(await (await pending).path(), "utf8");
}

async function decode(page, svg) {
  return page.evaluate(async ({ source, url }) => {
    const { svgCanvas, decodeCanvas } = await import(url);
    return decodeCanvas(await svgCanvas(source, 512));
  }, { source: svg, url: await loadedModuleUrl(page, "images.mjs") });
}

test("warm cached pre-Skills assets reproduce the error and recover without losing 12 records", async ({ page, request, browserName }) => {
  const files = new Set(["index.html", "app.mjs", "core.mjs", "storage.mjs", "studio.mjs", "images.mjs", "qr.mjs", "styles.css", "favicon.svg", "vendor/qrcode.mjs", "vendor/github-mark.mjs", "vendor/jsqr.js"]);
  const contents = new Map();
  for (const file of files) {
    if (process.env.SITE_URL) {
      const response = await request.get(new URL(file, process.env.SITE_URL).href);
      expect(response.ok(), file).toBe(true);
      contents.set(file, await response.text());
    } else contents.set(file, await readFile(new URL(`../${file}`, import.meta.url), "utf8"));
  }
  let phase = "old";
  const requests = [], errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const file = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) || "index.html" : "";
    if (!files.has(file)) { res.writeHead(404).end("Not found"); return; }
    requests.push({ phase, file, query: url.search });
    let content = contents.get(file);
    if (phase !== "fixed") {
      content = file === "app.mjs" ? legacyApp : unversioned(content);
      if (phase === "old" && file === "index.html") content = content.replace(/<button\b[^>]*data-preset="skills"[^>]*>Skills<\/button>/, "");
    }
    const type = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "text/javascript";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "max-age=600" });
    res.end(content);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}${prefix}`;
    await page.goto(url);
    await expect(page.locator("#title")).toBeEnabled();
    await page.evaluate(async () => {
      const store = new (await import("./storage.mjs")).Store();
      for (let i = 0; i < 12; i++) {
        await store.createLink({
          format: 2, recordId: `upgrade-example-${i}`, title: i ? `Earlier email ${i}` : "Earlier Social",
          destination: "https://learn.github.com/?lang=en#example", campaign: "upgrade_example",
          source: i ? "newsletter" : "linkedin", medium: i ? "email" : "social",
        });
      }
    });
    const original = (await state(page)).links;
    phase = "broken";
    await page.goto(`${url}?release=mixed`);
    await expect(page.locator("#nav-count")).toHaveText("12");
    await expect(page.locator("#error")).toContainText("undefined");
    if (browserName === "chromium") await expect(page.locator("#error")).toHaveText("Cannot read properties of undefined (reading '1')");
    await page.getByRole("button", { name: "Skills", exact: true }).click();
    await expect.poll(() => errors.length).toBe(1);
    await expect(page.locator("#source")).toHaveValue("newsletter");
    await expect(page.locator("#medium")).toHaveValue("email");
    expect(requests.filter((entry) => entry.phase === "broken" && entry.file === "app.mjs")).toEqual([]);
    expect((await state(page)).links).toEqual(original);

    phase = "fixed";
    errors.length = 0;
    await page.goto(`${url}?release=fixed`);
    await expect(page.locator("#title")).toBeEnabled();
    await expect(page.locator("#nav-count")).toHaveText("12");
    await expect(page.locator("#error")).not.toBeVisible();
    expect((await state(page)).links).toEqual(original);
    for (const file of ["app.mjs", "core.mjs", "storage.mjs", "studio.mjs", "images.mjs", "qr.mjs", "vendor/qrcode.mjs", "vendor/github-mark.mjs", "vendor/jsqr.js", "styles.css"]) {
      expect(requests.some((entry) => entry.phase === "fixed" && entry.file === file && /^\?v=[a-f0-9]{12}$/.test(entry.query)), file).toBe(true);
    }

    await page.locator("#campaign").fill("Upgrade example");
    for (const [name, source, medium] of [["Skills", "skills", "skills"], ["Social", "social", "linkedin"]]) {
      const preset = page.getByRole("button", { name, exact: true });
      await preset.click();
      await expect(preset).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#source")).toHaveValue(source);
      await expect(page.locator("#medium")).toHaveValue(medium);
      await page.locator("#title").fill(`New ${name}`);
      await page.locator("#save-link").click();
      await expect(page.locator("#saved-actions")).toBeVisible();
      await expect(page.locator("#error")).not.toBeVisible();
      const link = (await state(page)).links[0];
      expect(new URL(link.url).searchParams.get("utm_source")).toBe(source);
      expect(new URL(link.url).searchParams.get("utm_medium")).toBe(medium);
      expect(await decode(page, await download(page, "#qr-result"))).toBe(link.url);
    }
    const saved = (await state(page)).links;
    expect(saved).toHaveLength(14);
    expect(saved.slice(2)).toEqual(original);
    expect(JSON.parse(await download(page, "#download-backup")).links).toEqual(saved);
    await page.locator('[data-view="history"]').click();
    const csv = await download(page, "#export-csv");
    expect(csv).toContain('"social","linkedin"');
    expect(csv).toContain('"linkedin","social"');
    for (const medium of ["skills", "linkedin", "social"]) {
      await page.locator("#filter-medium").selectOption(medium);
      await expect(page.locator(".link-card")).toHaveCount(1);
    }
    const earlierSocial = original.find((link) => link.medium === "social");
    await page.getByRole("button", { name: "QR code", exact: true }).click();
    expect(await decode(page, await download(page, "#download-qr"))).toBe(earlierSocial.url);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page.locator("#source")).toHaveValue("linkedin");
    await expect(page.locator("#medium")).toHaveValue("social");
    await expect(page.getByRole("button", { name: "Social", exact: true })).toHaveAttribute("aria-pressed", "false");
    await page.locator('[data-view="dashboard"]').click();
    for (const medium of ["skills", "linkedin", "social"]) {
      await expect(page.getByRole("progressbar", { name: `${medium}: 1 saved links`, exact: true })).toHaveAttribute("value", "1");
    }
    await page.reload();
    await expect(page.locator("#nav-count")).toHaveText("14");
    expect((await state(page)).links).toEqual(saved);
    expect(errors).toEqual([]);
  } finally { await page.goto("about:blank"); await new Promise((resolve) => server.close(resolve)); }
});
