import { buildLink, emptyState, MAX_BACKUP_BYTES, parseBackup, toBackup, toCsv } from "./core.mjs";
import { Store, DATABASE_NAME } from "./storage.mjs";
import { createQr } from "./qr.mjs";
import { DEFAULT_DESIGN, BUILTIN_STYLES, UTM_FIELDS, validateDesign, normalizeShort, shortCommands, safeDestination } from "./studio.mjs";
import { logoData, fileCanvas, decodeCanvas, svgCanvas, pngBlob, verifyStoredImage } from "./images.mjs";

const $ = (id) => document.getElementById(id);
const store = new Store();
const numbers = new Intl.NumberFormat();
const presets = {
  email: ["newsletter", "email"],
  qr: ["event", "qr"],
  event: ["event", "event"],
  social: ["linkedin", "social"],
  partner: ["partner", "referral"],
  learning_path: ["learning_path", "learning_path"],
};
let library = emptyState();
let libraryReady = false;
let saving = false;
let savedLink = null;
let pendingBackup = null;
let savedQr = null;
let dialogQr = null;
let dialogVersion = 0;
let previewTimer;
let refreshVersion = 0;
let campaignEdited = false;
let visibleLimit = 50;
let currentView = "builder";
let channel;
let draftId = crypto.randomUUID();
let draftRevision = 0;
let design = structuredClone(DEFAULT_DESIGN);
let initialized = false;
let renderVersion = 0;
let renderTimer;
let savePromise;
let actionHandler;
let checkerUrl = null;
let checkerVersion = 0;
let logoVersion = 0;
let backupVersion = 0;
const thumbnailUrls = new Set();
const systemTheme = matchMedia("(prefers-color-scheme: dark)");

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, handler, className = "") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", () => run(async () => {
    node.disabled = true;
    try { await handler(node); }
    finally { node.disabled = false; }
  }));
  return node;
}

function message(text, error = false, focus = false) {
  const target = $(error ? "error" : "notice");
  $(error ? "notice" : "error").hidden = true;
  target.textContent = text;
  target.hidden = false;
  if (focus) target.focus();
}

async function run(fn) {
  try { await fn(); }
  catch (error) { message(error.message, true, true); }
}

function selectOptions(select, values, prompt) {
  const current = select.value;
  select.replaceChildren(new Option(prompt, ""), ...values.map(([value, label]) => new Option(label, value)));
  if (values.some(([value]) => value === current)) select.value = current;
}

function updateControls() {
  $("link-fields").disabled = !libraryReady || saving;
  document.querySelectorAll("[data-storage]").forEach((node) => { node.disabled = !libraryReady; });
  $("save-link").disabled = saving || savedLink !== null;
  $("save-design").disabled = !savedLink || saving;
}

async function refresh() {
  const version = ++refreshVersion;
  let next;
  try { next = await store.read(); }
  catch (error) {
    if (version === refreshVersion) {
      libraryReady = false;
      updateControls();
      $("save-status").textContent = "Library unavailable. Resolve the storage error, then use Refresh or reload.";
    }
    throw error;
  }
  if (version !== refreshVersion) return;
  library = next;
  libraryReady = true;
  const initiatives = library.initiatives.map((item) => [item.id, item.name]);
  selectOptions($("initiativeId"), initiatives, "No initiative");
  selectOptions($("filter-initiative"), [["__none__", "No initiative"], ...initiatives], "All initiatives");
  selectOptions($("filter-medium"), [...new Set(library.links.map((link) => link.medium))].sort().map((medium) => [medium, medium]), "All channels");
  $("nav-count").textContent = numbers.format(library.links.length);
  $("save-status").textContent = library.updatedAt ? `Last saved ${new Date(library.updatedAt).toLocaleString()}` : "Your library is empty. Enter a campaign or create an initiative to get started.";
  if (savedLink && !library.links.some((link) => link.id === savedLink.id)) schedulePreview();
  updateControls();
  document.documentElement.dataset.theme = library.settings.theme;
  $("app-theme").value = library.settings.theme;
  if (!initialized) {
    design = structuredClone(library.settings.design);
    initialized = true;
    writeDesign();
  }
  updateAssets();
  updateCampaignHint();
  renderCurrentView();
}

async function changed() {
  channel?.postMessage("changed");
  await refresh();
}

function showView(name, updateHash = true) {
  currentView = ["how-to-use", "builder", "history", "initiatives", "dashboard"].includes(name) ? name : "builder";
  document.querySelectorAll(".view").forEach((view) => { view.hidden = view.id !== currentView; });
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.view === currentView;
    tab.classList.toggle("selected", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (updateHash && location.hash !== `#${currentView}`) history.pushState(null, "", `#${currentView}`);
  renderCurrentView();
}

function renderCurrentView() {
  if (currentView === "history") renderHistory();
  if (currentView === "initiatives") renderInitiatives();
  if (currentView === "dashboard") renderDashboard();
}

function draft() {
  return {
    ...Object.fromEntries(new FormData($("link-form"))), format: 2, recordId: draftId,
    options: { formatting: $("formatting").value, existing: $("existing-policy").value },
    linkId: $("link-id-on").checked ? { key: $("link-id-key").value, value: $("link-id-value").value } : null,
    custom: [...$("custom-parameters").children].map((row) => ({ key: row.querySelector('[data-key]').value, value: row.querySelector('[data-value]').value })),
    short: $("short-slug").value, design,
  };
}
function currentLink() { return savedLink ?? buildLink(draft(), library, draftId); }

function updateCampaignHint() {
  const initiative = library.initiatives.find((item) => item.id === $("initiativeId").value);
  $("campaign-hint").textContent = initiative ? `utm_campaign = ${initiative.campaign}` : "An initiative keeps related links under one utm_campaign.";
  if (initiative) $("campaign").value = initiative.campaign;
  $("campaign").readOnly = Boolean(initiative);
  for (const node of document.querySelectorAll("[data-preset]")) {
    const active = presets[node.dataset.preset][1] === $("medium").value;
    node.classList.toggle("active", active);
    node.setAttribute("aria-pressed", String(active));
  }
}

function schedulePreview(event) {
  draftRevision++;
  $("use-https").hidden = !/^http:\/\//i.test($("destination").value.trim());
  if (savedLink) {
    draftId = crypto.randomUUID();
    if ($("link-id-on").checked && event?.target !== $("link-id-value") && (savedLink.format !== 2 || savedLink.linkId?.value === savedLink.id)) $("link-id-value").value = draftId;
  }
  savedLink = null;
  releaseQr(savedQr);
  savedQr = null;
  $("saved-qr-image").replaceChildren();
  $("saved-qr").hidden = true;
  $("qr-result").disabled = true;
  $("save-link").disabled = saving;
  $("save-link").textContent = "Generate & save link";
  $("saved-actions").hidden = true;
  $("preview-help").hidden = false;
  updateCampaignHint();
  clearTimeout(previewTimer);
  $("preview-url").textContent = "Complete the required fields to preview your URL.";
  $("preview-title").textContent = $("title").value || "Ready when you are";
  $("preview-message").textContent = "Draft preview. Nothing is saved yet.";
  invalidateQr();
  $("copy-result").disabled = true;
  $("save-design").disabled = true;
  for (const id of ["source", "medium", "campaign"]) $(id).required = $("existing-policy").value !== "keep";
  previewTimer = setTimeout(() => {
    try {
      const link = currentLink();
      $("preview-url").textContent = link.url;
      $("preview-message").textContent = "Ready to save. This final URL and ID will be preserved.";
      $("copy-result").disabled = false;
      renderPreviewQr();
    } catch (error) { $("preview-message").textContent = error.message; }
    updateShort();
  }, 200);
}

async function copy(link) {
  try {
    await navigator.clipboard.writeText(link.url);
    message(`Copied "${link.title}".`);
  } catch {
    message("Clipboard access was blocked. Select and copy the URL displayed in the link card.", true, true);
  }
}

function openDialog(id, trigger = document.activeElement) {
  const dialog = $(id);
  dialog.addEventListener("close", () => {
    if (trigger?.isConnected) trigger.focus();
  }, { once: true });
  dialog.showModal();
}

function releaseQr(qr) {
  if (qr) URL.revokeObjectURL(qr.objectUrl);
}

function qrPayload(link, selected) {
  if (selected.payload === "short") {
    if (!link.short) throw new Error("Enter a gh.io back-half or choose Tagged URL.");
    return `https://gh.io/${link.short}`;
  }
  return link.url;
}
async function qrImage(link, selected = link.design ?? DEFAULT_DESIGN) {
  const payload = qrPayload(link, selected);
  const image = library.images.find((item) => item.id === selected.logo)?.data;
  if (image) await verifyStoredImage(image);
  const resolved = selected.theme === "system" ? { ...selected, theme: systemTheme.matches ? "dark" : "light" } : selected;
  const result = createQr(payload, resolved, image, systemTheme.matches);
  const objectUrl = URL.createObjectURL(new Blob([result.svg], { type: "image/svg+xml" }));
  const img = element("img");
  img.src = objectUrl;
  img.alt = `QR code for ${link.title}`;
  img.width = 340;
  img.height = 340;
  try { await img.decode(); }
  catch {
    URL.revokeObjectURL(objectUrl);
    throw new Error("The QR image could not be displayed. Open QR code in Link library to retry.");
  }
  return { ...result, objectUrl, img, payload, design: resolved, filename: `learn-qr-${(link.short || link.campaign || "link").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 70)}-${(link.medium || "link").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 30)}-${link.id.slice(0, 8)}.svg` };
}

function qrHelp(qr) {
  return `${qr.modules > 77 ? "This long link makes a dense code. Use the SVG at a larger size. " : ""}${qr.modules} modules, level ${qr.correction}. Contrast ${qr.contrast.toFixed(2)}:1; image coverage ${qr.coverage.toFixed(1)}%. ${qr.contrast < 4.5 ? "Low contrast: use high contrast. " : ""}${qr.design.quiet < 4 ? "Use a quiet zone of at least 4. " : ""}${qr.coverage > 4 ? "Large image: scan reliability may suffer. " : ""}${qr.design.payload === "short" ? "Candidate gh.io URL: confirm it exists and points to the right destination. " : ""}Generated locally. Scan-test final size/material before printing.`;
}

async function showQr(link, trigger) {
  const version = ++dialogVersion;
  const result = await qrImage(link);
  if (version !== dialogVersion) { releaseQr(result); return; }
  releaseQr(dialogQr);
  dialogQr = result;
  $("qr-image").replaceChildren(result.img);
  $("qr-label").textContent = link.title;
  $("qr-help").textContent = qrHelp(result);
  openDialog("qr-dialog", trigger);
}

function downloadBlob(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = element("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function loadDraft(link) {
  loadAdvanced(link, true);
  savedLink = null;
  schedulePreview();
  showView("builder");
  $("title").focus();
  message("Draft copied. Saving creates a new link ID; the original is unchanged.");
}

function empty(title, description, action) {
  const container = element("div", "empty");
  container.append(element("h3", "", title), element("p", "", description));
  if (action) container.append(action);
  return container;
}

function renderHistory() {
  for (const url of thumbnailUrls) URL.revokeObjectURL(url);
  thumbnailUrls.clear();
  const search = $("search").value.trim().toLowerCase();
  const initiatives = new Map(library.initiatives.map((item) => [item.id, item]));
  const links = library.links.filter((link) =>
    ($("include-archived").checked || !link.archived)
    && (!$("filter-initiative").value || ($("filter-initiative").value === "__none__" ? !link.initiativeId : $("filter-initiative").value === link.initiativeId))
    && (!$("filter-medium").value || $("filter-medium").value === link.medium)
    && (!search || [link.title, link.url, link.notes, link.short, initiatives.get(link.initiativeId)?.name].join(" ").toLowerCase().includes(search)));
  const shown = Math.min(visibleLimit, links.length);
  $("results-count").textContent = `${numbers.format(links.length)} of ${numbers.format(library.links.length)} saved links${shown < links.length ? ` (showing ${numbers.format(shown)})` : ""}`;
  $("load-more").hidden = shown >= links.length;
  const list = $("links-list");
  list.replaceChildren();
  if (!links.length) {
    list.append(empty(library.links.length ? "No matching links" : "Your next campaign starts here", library.links.length ? "Try a different search or include archived links." : "Create a link to keep in this browser library.", button("Create a link", () => showView("builder"), "primary")));
    return;
  }
  for (const link of links.slice(0, visibleLimit)) {
    const initiative = initiatives.get(link.initiativeId);
    const card = element("article", "link-card");
    const top = element("div", "link-top");
    top.append(element("h3", "", link.title), element("span", "badge", link.archived ? "Archived" : link.medium));
    card.append(top, element("div", "meta", `${initiative?.name || "No initiative"} / ${link.source} / ${link.medium} / ${new Date(link.createdAt).toLocaleDateString()}`));
    if (link.short) card.append(element("p", "hint", `https://gh.io/${link.short} — candidate/existing URL; not verified by this tool.`));
    const thumb = element("div", "qr-thumbnail");
    card.append(thumb);
    qrImage(link).then((result) => {
      if (!card.isConnected) { releaseQr(result); return; }
      thumbnailUrls.add(result.objectUrl);
      result.img.loading = "lazy";
      thumb.append(result.img);
    }).catch((error) => { if (card.isConnected) thumb.textContent = `QR unavailable: ${error.message}`; });
    const url = element("code", "url-box", link.url);
    url.tabIndex = 0;
    card.append(url);
    if (link.notes) card.append(element("p", "link-note", link.notes));
    const actions = element("div", "button-row");
    actions.append(
      button("Open", () => openSaved(link)),
      button("Copy link", () => copy(link)),
      button("QR code", (trigger) => showQr(link, trigger)),
      button("Duplicate", () => loadDraft(link)),
      button("Edit details", () => promptAction("Edit link details", "Only the name and private note change. The URL and ID remain unchanged.", [{ id: "title", label: "Link name", value: link.title, max: 150 }, { id: "notes", label: "Private note", value: link.notes, max: 500 }], async (data) => { await store.updateLink(link.id, data); await changed(); })),
      button(link.archived ? "Restore" : "Archive", async () => {
        await store.setArchived({ id: link.id, archived: !link.archived });
        await changed();
        message(link.archived ? "Link restored." : "Link archived. The URL still works. Select Include archived to restore it.");
        $("include-archived").focus();
      }),
      element("span", "badge", "Clicks: Not connected"),
      button("Delete", () => promptAction("Delete this library record?", "This permanently removes the local record, not the published URL. Download a backup first.", [], async () => { await store.deleteLink(link.id); await changed(); })),
    );
    if (link.short) actions.append(button("Copy report", () => copyText(shortCommands(link.short, link.url).report, "Report command")));
    card.append(actions);
    list.append(card);
  }
}

function openInitiative(trigger) {
  $("initiative-form").reset();
  $("initiative-error").hidden = true;
  campaignEdited = false;
  openDialog("initiative-dialog", trigger);
  $("initiative-name").focus();
}

function linksByInitiative() {
  const grouped = new Map(library.initiatives.map((item) => [item.id, []]));
  grouped.set("", []);
  for (const link of library.links) grouped.get(link.initiativeId).push(link);
  return grouped;
}

function renderInitiatives() {
  const list = $("initiative-list");
  list.replaceChildren();
  if (!library.initiatives.length) {
    list.append(empty("A home for every initiative", "Start with an event, newsletter program, product launch, or learning campaign.", button("Create your first initiative", openInitiative, "primary")));
    return;
  }
  const grouped = linksByInitiative();
  for (const initiative of library.initiatives) {
    const links = grouped.get(initiative.id);
    const card = element("article", "card");
    card.append(element("h3", "", initiative.name), element("code", "", initiative.campaign));
    if (initiative.notes) card.append(element("p", "", initiative.notes));
    card.append(element("p", "", `${numbers.format(links.length)} links / ${numbers.format(new Set(links.map((link) => link.medium)).size)} channels / ${numbers.format(links.filter((link) => link.archived).length)} archived`));
    const actions = element("div", "button-row");
    actions.append(
      button("Create link", () => {
        $("initiativeId").value = initiative.id;
        schedulePreview();
        showView("builder");
        $("title").focus();
      }),
      button("View links", () => {
        $("filter-initiative").value = initiative.id;
        $("filter-medium").value = "";
        $("search").value = "";
        $("include-archived").checked = true;
        visibleLimit = 50;
        showView("history");
      }),
      button("Edit details", () => promptAction("Edit initiative", "The campaign key is fixed; existing shared URLs will not change.", [{ id: "name", label: "Initiative name", value: initiative.name, max: 100 }, { id: "notes", label: "Description", value: initiative.notes, max: 500 }], async (data) => { await store.updateInitiative(initiative.id, data); await changed(); })),
      button("Delete", () => promptAction("Delete initiative?", "Only empty initiatives can be deleted. Referenced links, including archived links, must be removed first.", [], async () => { await store.deleteInitiative(initiative.id); await changed(); })),
    );
    card.append(actions);
    list.append(card);
  }
}

function renderBars(target, rows) {
  target.replaceChildren();
  if (!rows.length) {
    target.append(element("p", "muted", "No saved links yet."));
    return;
  }
  const max = Math.max(1, ...rows.map(([, count]) => count));
  for (const [name, count] of rows.sort((a, b) => b[1] - a[1])) {
    const row = element("div", "bar-row");
    const label = element("div", "bar-label");
    label.append(element("span", "", name), element("strong", "", numbers.format(count)));
    const bar = element("progress");
    bar.max = max;
    bar.value = count;
    bar.setAttribute("aria-label", `${name}: ${numbers.format(count)} saved links`);
    row.append(label, bar);
    target.append(row);
  }
}

function renderDashboard() {
  const mediums = new Map();
  for (const link of library.links.filter((l) => !l.archived)) mediums.set(link.medium, (mediums.get(link.medium) || 0) + 1);
  const stats = [
    ["Saved links", numbers.format(library.links.length), `${numbers.format(library.links.filter((link) => link.archived).length)} archived`],
    ["Initiatives", numbers.format(library.initiatives.length), "Campaign groups"],
    ["Channels used", numbers.format(mediums.size), "Distribution methods"],
    ["Link clicks", "Unavailable", "Not connected"],
    ["Active", numbers.format(library.links.filter((l) => !l.archived).length), "Not archived"],
    ["Archived", numbers.format(library.links.filter((l) => l.archived).length), "URLs still work"],
    ["gh.io links", numbers.format(library.links.filter((l) => l.short).length), "Unverified candidates / existing"],
  ];
  $("stats").replaceChildren(...stats.map(([label, value, detail]) => {
    const stat = element("div", "stat");
    stat.append(element("span", "stat-label", label), element("span", "stat-value", value), element("span", "stat-detail", detail));
    return stat;
  }));
  renderBars($("channel-chart"), [...mediums]);
  const grouped = linksByInitiative();
  renderBars($("initiative-chart"), [...library.initiatives.map((item) => [item.name, grouped.get(item.id).filter((l) => !l.archived).length]), ["No initiative", grouped.get("").filter((l) => !l.archived).length]]);
}

function promptAction(title, description, fields, handler) {
  $("action-title").textContent = title;
  $("action-description").textContent = description;
  $("action-fields").replaceChildren();
  for (const field of fields) {
    const label = element("label", "", field.label);
    const input = element(field.id === "notes" ? "textarea" : "input");
    input.name = field.id; input.value = field.value || ""; input.maxLength = field.max;
    label.append(input); $("action-fields").append(label);
  }
  $("action-error").hidden = true;
  actionHandler = handler;
  openDialog("action-dialog");
}
$("action-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("action-confirm").disabled = true;
  try {
    await actionHandler(Object.fromEntries(new FormData(event.target)));
    $("action-dialog").close();
  } catch (error) {
    $("action-error").textContent = error.message; $("action-error").hidden = false;
    $("action-error").focus();
  } finally { $("action-confirm").disabled = false; }
});
function addCustom(key = "", value = "") {
  const row = element("div", "custom-row");
  const k = element("input"), v = element("input");
  k.dataset.key = ""; k.value = key; k.maxLength = 100; k.setAttribute("aria-label", "Custom parameter name");
  v.dataset.value = ""; v.value = value; v.maxLength = 300; v.setAttribute("aria-label", "Custom parameter value");
  row.append(k, v, button("Remove", () => { row.remove(); schedulePreview(); }));
  $("custom-parameters").append(row);
}
function loadAdvanced(link, duplicate = false) {
  for (const name of ["title", "destination", "initiativeId", "source", "medium", "campaign", "campaignId", "content", "term", "notes"]) $(name).value = link.entered?.[name] ?? link[name] ?? "";
  if (duplicate) $("title").value = `${link.title} (copy)`.slice(0, 150);
  draftId = duplicate ? crypto.randomUUID() : link.id;
  const linkId = link.format === 2 ? link.linkId : { key: "learn_link_id", value: link.id };
  $("link-id-on").checked = Boolean(linkId);
  $("link-id-key").value = linkId?.key || "learn_link_id";
  $("link-id-value").value = duplicate ? draftId : linkId?.value || draftId;
  $("formatting").value = link.options?.formatting || "underscore";
  $("existing-policy").value = link.options?.existing || "legacy";
  $("custom-parameters").replaceChildren();
  for (const item of link.custom || []) addCustom(item.key, item.value);
  $("short-slug").value = link.short || "";
  design = structuredClone(link.design ?? DEFAULT_DESIGN);
  writeDesign();
}
function openSaved(link) {
  draftRevision++; clearTimeout(previewTimer);
  loadAdvanced(link);
  savedLink = link;
  $("preview-title").textContent = link.title;
  $("preview-url").textContent = link.url;
  $("preview-message").textContent = "Saved URL reopened unchanged. Editing builder fields creates a new record; Save QR design updates only its image settings.";
  $("saved-actions").hidden = false; $("preview-help").hidden = true; $("copy-result").disabled = false;
  $("save-link").textContent = "Saved - edit to create another";
  updateCampaignHint(); updateControls(); updateShort(); showView("builder"); renderPreviewQr();
}
function newDraft() {
  savedLink = null; draftId = crypto.randomUUID();
  $("link-form").reset(); $("custom-parameters").replaceChildren(); $("short-slug").value = "";
  $("link-id-value").value = draftId; $("campaign").readOnly = false;
  design = structuredClone(library.settings.design); writeDesign();
  schedulePreview(); showView("builder"); $("destination").focus();
}
async function copyText(value, label) {
  if (!value) throw new Error("Complete the required fields first.");
  try { await navigator.clipboard.writeText(value); message(`${label} copied.`); }
  catch { throw new Error("Clipboard access was blocked. Select and copy the displayed text manually."); }
}
function updateShort() {
  let link;
  try { link = currentLink(); } catch { /* Commands still support reporting without a complete destination. */ }
  try {
    const commands = shortCommands($("short-slug").value, link?.url, $("report-start").value, $("report-end").value, $("report-daily").checked);
    $("short-create").textContent = commands.create || "Complete the link fields first.";
    $("short-edit").textContent = commands.edit || "Complete the link fields first.";
    $("short-report").textContent = commands.report;
    $("short-status").textContent = `${commands.short} — candidate/existing link, unverified. No service request has been made.`;
    $("open-short").href = commands.short; $("open-short").hidden = false;
  } catch (error) {
    for (const id of ["short-create", "short-edit", "short-report"]) $(id).textContent = error.message;
    $("short-status").textContent = error.message; $("open-short").hidden = true;
  }
  const suggestions = [...new Set([link?.campaign, `${link?.campaign || ""}-${link?.content || ""}`, `${link?.campaign || ""}-${link?.medium || ""}`].filter(Boolean).map((v) => v.toLowerCase().replace(/[^a-z0-9._/-]+/g, "-").replace(/^-+|-+$/g, "")))].filter(Boolean);
  $("slug-suggestions").replaceChildren(...suggestions.map((v) => button(v, () => { $("short-slug").value = v; schedulePreview(); }, "chip")));
}
function updateAssets() {
  selectOptions($("qr-preset"), [["green", "GitHub green"], ["contrast", "GitHub green, high contrast"], ["mono", "Mono"], ...library.presets.map((p) => [p.id, p.name])], "Custom design");
  selectOptions($("qr-logo"), [["github", "GitHub mark (licensed)"], ["none", "No image"], ...library.images.map((p) => [p.id, p.name])], "Choose image");
  $("qr-logo").value = design.logo;
}
const designFields = ["theme", "modules", "finder", "center", "quiet", "correction", "logo", "logoSize", "backdrop", "backdropColor", "padding", "tint", "tintColor", "outputSize"];
function isQrDark() { return design.theme === "dark" || (design.theme === "system" && systemTheme.matches); }
function writePalette() {
  const palette = isQrDark() ? design.darkColors : design.colors;
  for (const key of ["data", "finder", "center", "background"]) $(`color-${key}`).value = palette[key];
  $("palette-label").textContent = `Editing ${isQrDark() ? "dark" : "light"} QR palette. Dark/inverted codes may be less reliable in cameras.`;
}
function writeDesign() {
  for (const key of designFields) $(`qr-${key}`).value = design[key];
  $("qr-payload-choice").value = design.payload;
  writePalette();
}
function readDesign() {
  const next = structuredClone(design);
  for (const key of designFields) next[key] = ["quiet", "logoSize", "padding", "outputSize"].includes(key) ? Number($(`qr-${key}`).value) : $(`qr-${key}`).value;
  next.payload = $("qr-payload-choice").value;
  return validateDesign(next);
}
function invalidateQr() {
  renderVersion++; clearTimeout(renderTimer);
  for (const id of ["qr-result", "download-png", "copy-image"]) $(id).disabled = true;
  releaseQr(savedQr); savedQr = null;
  $("saved-qr-image").replaceChildren(); $("saved-qr").hidden = true;
  $("qr-quality").textContent = ""; $("qr-status").textContent = "";
}
async function renderPreviewQr() {
  invalidateQr();
  const version = renderVersion;
  $("qr-status").textContent = "Rendering locally...";
  $("qr-status").setAttribute("role", "status");
  try {
    const link = currentLink(), snapshot = structuredClone(design);
    const result = await qrImage(link, snapshot);
    if (version !== renderVersion) { releaseQr(result); return null; }
    savedQr = result;
    $("saved-qr-image").replaceChildren(result.img); $("saved-qr").hidden = false;
    $("qr-payload").textContent = result.payload;
    $("saved-qr-help").textContent = qrHelp(result);
    $("qr-status").textContent = savedLink ? "QR matches the saved record." : "Exact payload preview. Download/copy saves this link once.";
    for (const id of ["qr-result", "download-png", "copy-image"]) $(id).disabled = false;
    $("qr-quality").textContent = "Checking actual pixels at 256, 512 and 800 px...";
    renderTimer = setTimeout(async () => {
      try {
        const checks = [];
        for (const size of [256, 512, 800]) {
          if (version !== renderVersion) return;
          const canvas = await svgCanvas(result.svg, size);
          if (version !== renderVersion) return;
          checks.push(`${size}px: ${decodeCanvas(canvas) === result.payload ? "decoded exactly" : "not decoded"}`);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (version === renderVersion) $("qr-quality").textContent = `${checks.join("; ")}. Automated evidence only, not a guarantee for every camera.`;
      } catch (error) { if (version === renderVersion) $("qr-quality").textContent = `Scan check failed: ${error.message}`; }
    }, 250);
    return result;
  } catch (error) {
    if (version === renderVersion) {
      $("qr-status").textContent = `${savedLink ? "Your link is saved. " : ""}QR unavailable: ${error.message}`;
      $("qr-status").setAttribute("role", "alert");
    }
    return null;
  }
}
async function ensureSaved() {
  if (savePromise) return savePromise;
  if (savedLink) return savedLink;
  const input = draft();
  const revision = draftRevision;
  savePromise = (async () => {
    saving = true; updateControls(); clearTimeout(previewTimer);
    try {
      const link = await store.createLink(input);
      if (revision !== draftRevision) {
        await changed();
        throw new Error("The draft changed while saving. The original snapshot was saved; review the current preview before saving or exporting again.");
      }
      savedLink = link;
      $("preview-title").textContent = link.title; $("preview-url").textContent = link.url;
      $("preview-message").textContent = "Saved URL and ID are ready to share.";
      $("saved-actions").hidden = false; $("preview-help").hidden = true; $("copy-result").disabled = false;
      await changed();
      message(`Saved "${link.title}" in this browser.`);
      return link;
    } finally {
      saving = false; savePromise = null;
      $("save-link").textContent = savedLink ? "Saved - edit to create another" : "Generate & save link";
      updateControls();
    }
  })();
  return savePromise;
}
async function saveDesign() {
  design = readDesign();
  const link = await ensureSaved();
  if (JSON.stringify(link.design ?? DEFAULT_DESIGN) !== JSON.stringify(design) || JSON.stringify(library.settings.design) !== JSON.stringify(design)) {
    savedLink = await store.saveDesign(link.id, design);
    await changed();
  }
}
async function exportQr(kind, result, isCurrent = () => true) {
  if (!result) throw new Error("No valid QR image is available. Resolve the QR error first.");
  if (kind === "svg") {
    if (!isCurrent()) throw new Error("QR changed while exporting. Retry for the current design.");
    downloadBlob(result.svg, "image/svg+xml", result.filename); return;
  }
  const blob = await pngBlob(await svgCanvas(result.svg, result.design.outputSize));
  if (!isCurrent()) throw new Error("QR changed while exporting. Retry for the current design.");
  if (kind === "png") downloadBlob(blob, "image/png", result.filename.replace(/\.svg$/, ".png"));
  else {
    if (!navigator.clipboard?.write || !globalThis.ClipboardItem) throw new Error("Image clipboard is not supported here. Download PNG instead.");
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); message("QR image copied."); }
    catch { throw new Error("Image clipboard permission was blocked. Download PNG instead."); }
  }
}
async function exportCurrent(kind) {
  design = readDesign();
  const signature = JSON.stringify(design), revision = draftRevision;
  await saveDesign();
  if (revision !== draftRevision || signature !== JSON.stringify(design)) throw new Error("The link or design changed during export. Retry for the current preview.");
  const result = await renderPreviewQr();
  await exportQr(kind, result, () => result === savedQr);
}
async function addLogo(file) {
  const version = ++logoVersion;
  const data = await logoData(file);
  if (version !== logoVersion) return;
  const image = { id: crypto.randomUUID(), name: file.name.slice(0, 100) || "Pasted image", data };
  await store.addAsset("images", image); await changed();
  if (version !== logoVersion) return;
  design.logo = image.id; updateAssets(); writeDesign(); renderPreviewQr();
  message("Center image saved locally; transparent edges trimmed.");
}
function dropArea(id, handler) {
  const target = $(id);
  target.addEventListener("dragover", (event) => { event.preventDefault(); });
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file) run(() => handler(file));
    else message("Drop a local image file, not a link.", true);
  });
  target.addEventListener("paste", (event) => {
    const file = [...event.clipboardData.items].find((item) => item.kind === "file")?.getAsFile();
    if (file) { event.preventDefault(); run(() => handler(file)); }
  });
}
async function checkImage(file) {
  const version = ++checkerVersion;
  checkerUrl = null; $("checker-load").hidden = true; $("checker-payload").hidden = true; $("checker-fields").replaceChildren();
  $("checker-status").textContent = "Decoding locally...";
  try {
    const canvas = await fileCanvas(file, true);
    if (version !== checkerVersion) return;
    const payload = decodeCanvas(canvas);
    if (!payload) { $("checker-status").textContent = "No QR code decoded. Try a clearer, larger image."; return; }
    $("checker-payload").textContent = payload; $("checker-payload").hidden = false;
    $("checker-status").textContent = "Decoded locally. Nothing has been opened or uploaded.";
    try {
      const url = safeDestination(payload);
      checkerUrl = url.href; $("checker-load").hidden = false;
      for (const [key, value] of url.searchParams) if (key.startsWith("utm_") || key.includes("link_id")) $("checker-fields").append(element("dt", "", key), element("dd", "", value));
    } catch { $("checker-status").textContent += " This is not a supported safe HTTPS destination; it cannot be loaded into the builder."; }
  } catch (error) {
    if (version === checkerVersion) $("checker-status").textContent = `Image check failed: ${error.message}`;
  }
}

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => showView(tab.dataset.view)));
window.addEventListener("popstate", () => showView(location.hash.slice(1), false));
window.addEventListener("hashchange", () => showView(location.hash.slice(1), false));
document.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", () => $(node.dataset.close).close()));
document.querySelectorAll("[data-preset]").forEach((node) => node.addEventListener("click", () => {
  [$("source").value, $("medium").value] = presets[node.dataset.preset];
  schedulePreview();
}));
for (const id of ["add-initiative", "initiative-new"]) $(id).addEventListener("click", () => openInitiative($(id)));
$("dashboard-connect").addEventListener("click", () => openDialog("tracking-dialog", $("dashboard-connect")));
for (const id of ["search", "filter-initiative", "filter-medium", "include-archived"]) $(id).addEventListener("input", () => {
  visibleLimit = 50;
  renderHistory();
});
$("load-more").addEventListener("click", () => { visibleLimit += 50; renderHistory(); });
$("clear-filters").addEventListener("click", () => {
  for (const id of ["search", "filter-initiative", "filter-medium"]) $(id).value = "";
  $("include-archived").checked = false; visibleLimit = 50; renderHistory();
});
$("history-new").addEventListener("click", () => showView("builder"));
$("refresh-library").addEventListener("click", () => run(refresh));
$("link-form").addEventListener("input", schedulePreview);
$("copy-result").addEventListener("click", () => run(async () => copy(await ensureSaved())));
$("qr-result").addEventListener("click", () => run(() => exportCurrent("svg")));
$("download-png").addEventListener("click", () => run(() => exportCurrent("png")));
$("copy-image").addEventListener("click", () => run(() => exportCurrent("copy")));
$("download-qr").addEventListener("click", () => run(() => {
  if (dialogQr) downloadBlob(dialogQr.svg, "image/svg+xml", dialogQr.filename);
}));
$("dialog-png").addEventListener("click", () => run(() => { const result = dialogQr; return exportQr("png", result, () => dialogQr === result); }));
$("dialog-copy-image").addEventListener("click", () => run(() => { const result = dialogQr; return exportQr("copy", result, () => dialogQr === result); }));
$("qr-dialog").addEventListener("close", () => {
  dialogVersion++;
  releaseQr(dialogQr);
  dialogQr = null;
  $("qr-image").replaceChildren();
});

$("link-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (saving || savedLink) return;
  run(async () => {
    await ensureSaved(); await renderPreviewQr(); $("copy-result").focus();
  });
});

$("new-link").addEventListener("click", newDraft);
$("use-https").addEventListener("click", () => run(() => {
  const url = new URL($("destination").value);
  if (url.protocol !== "http:") throw new Error("Enter an HTTP URL to switch to HTTPS.");
  url.protocol = "https:";
  $("destination").value = safeDestination(url.href).href;
  schedulePreview();
  message("HTTPS selected. Verify that the destination supports HTTPS before sharing.");
}));
$("app-theme").addEventListener("change", () => run(async () => { await store.settings({ theme: $("app-theme").value }); await changed(); }));
$("add-custom").addEventListener("click", () => {
  if ($("custom-parameters").children.length >= 20) { message("Use at most 20 custom parameters.", true); return; }
  addCustom(); schedulePreview();
});
$("new-id").addEventListener("click", () => {
  savedLink = null; draftId = crypto.randomUUID(); $("link-id-value").value = draftId; schedulePreview();
});
$("medium-qr").addEventListener("change", () => {
  if ($("medium-qr").checked) { $("medium").value = "qr"; schedulePreview(); }
});
$("move-existing").addEventListener("click", () => run(() => {
  const url = safeDestination($("destination").value);
  for (const [field, key] of Object.entries(UTM_FIELDS)) if (url.searchParams.has(key)) {
    if (field === "campaign") $("initiativeId").value = "";
    $(field).value = url.searchParams.get(key);
    url.searchParams.delete(key);
  }
  $("destination").value = url.href; schedulePreview();
}));
$("short-slug").addEventListener("input", schedulePreview);
for (const id of ["report-start", "report-end", "report-daily"]) $(id).addEventListener("input", updateShort);
for (const [id, key] of [["copy-create-command", "create"], ["copy-edit-command", "edit"], ["copy-report-command", "report"]]) {
  $(id).addEventListener("click", () => run(async () => {
    const url = key === "report" ? "" : currentLink().url;
    const command = shortCommands($("short-slug").value, url, $("report-start").value, $("report-end").value, $("report-daily").checked)[key];
    await copyText(command, "Slack command");
  }));
}
for (const key of designFields) $(`qr-${key}`).addEventListener("input", () => run(() => {
  invalidateQr(); design = readDesign(); writePalette(); renderPreviewQr();
}));
$("qr-payload-choice").addEventListener("input", () => run(() => { design = readDesign(); renderPreviewQr(); }));
for (const key of ["data", "finder", "center", "background"]) $(`color-${key}`).addEventListener("input", () => {
  design[isQrDark() ? "darkColors" : "colors"][key] = $(`color-${key}`).value;
  renderPreviewQr();
});
$("qr-preset").addEventListener("change", () => run(() => {
  const selected = $("qr-preset").value;
  const builtin = Object.hasOwn(BUILTIN_STYLES, selected);
  const preset = builtin ? BUILTIN_STYLES[selected] : library.presets.find((p) => p.id === selected)?.design;
  if (!preset) throw new Error("Choose a saved preset.");
  design = structuredClone(preset); writeDesign(); renderPreviewQr();
  $("delete-preset").disabled = builtin;
}));
$("high-contrast").addEventListener("click", () => {
  design = { ...design, theme: "light", colors: structuredClone(BUILTIN_STYLES.contrast.colors), quiet: Math.max(4, design.quiet) };
  writeDesign(); renderPreviewQr();
});
$("save-design").addEventListener("click", () => run(async () => { await saveDesign(); message("QR design updated. The saved URL and ID are unchanged."); }));
$("save-preset").addEventListener("click", () => promptAction("Save QR preset", "Save the current QR design, including its selected local image.", [{ id: "name", label: "Preset name", max: 100 }], async ({ name }) => {
  const id = crypto.randomUUID();
  design = readDesign();
  await store.addAsset("presets", { id, name, design }); await changed();
  $("qr-preset").value = id; $("delete-preset").disabled = false;
}));
$("delete-preset").addEventListener("click", () => {
  const id = $("qr-preset").value;
  if (!library.presets.some((p) => p.id === id)) return;
  promptAction("Delete preset?", "Saved links retain their individual QR designs.", [], async () => { await store.deleteAsset("presets", id); await changed(); $("delete-preset").disabled = true; });
});
$("logo-file").addEventListener("change", () => {
  const file = $("logo-file").files[0]; $("logo-file").value = "";
  if (file) run(() => addLogo(file));
});
dropArea("logo-drop", addLogo);
$("remove-image").addEventListener("click", () => {
  const id = design.logo;
  if (["github", "none"].includes(id)) { design.logo = "none"; writeDesign(); renderPreviewQr(); return; }
  promptAction("Remove saved image?", "Images referenced by a saved link, preset or saved preference cannot be removed. Choose No image to stop using it on a new draft.", [], async () => {
    await store.deleteAsset("images", id); design.logo = "none"; await changed(); writeDesign(); renderPreviewQr();
  });
});
$("checker-file").addEventListener("change", () => {
  const file = $("checker-file").files[0]; $("checker-file").value = "";
  if (file) checkImage(file);
});
dropArea("checker-drop", checkImage);
$("checker-load").addEventListener("click", () => {
  if (!checkerUrl) return;
  newDraft(); $("destination").value = checkerUrl; $("move-existing").click();
  message("Decoded HTTPS URL loaded into a new draft. Review every field; nothing was opened or saved.");
});
$("clear-library").addEventListener("click", () => promptAction("Clear all saved links?", "Permanently remove every saved/archived link in this browser. Initiatives, images and presets are retained. Published URLs still work. Download a JSON backup first.", [], async () => { await store.clearLinks(); await changed(); }));
systemTheme.addEventListener("change", () => { if (design.theme === "system") { writePalette(); renderPreviewQr(); } });

$("initiative-name").addEventListener("input", () => {
  if (!campaignEdited) $("initiative-campaign").value = $("initiative-name").value.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
});
$("initiative-campaign").addEventListener("input", () => { campaignEdited = true; });
$("initiative-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("initiative-form").querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = "Saving...";
  try {
    const result = await store.createInitiative(Object.fromEntries(new FormData(event.target)));
    await changed();
    $("initiative-dialog").close();
    $("initiativeId").value = result.id;
    schedulePreview();
    message(`Created initiative "${result.name}".`);
  } catch (error) {
    $("initiative-error").textContent = error.message;
    $("initiative-error").hidden = false;
    $("initiative-error").focus();
    if (!$("initiative-dialog").open) message(error.message, true, true);
  } finally {
    submit.disabled = false;
    submit.textContent = "Create initiative";
  }
});

$("download-backup").addEventListener("click", () => run(async () => {
  const current = await store.read();
  downloadBlob(toBackup(current), "application/json", "learn-links-backup.json");
}));
$("export-csv").addEventListener("click", () => run(async () => {
  downloadBlob(toCsv(await store.read()), "text/csv;charset=utf-8", "learn-links.csv");
}));
$("import-backup").addEventListener("click", () => $("backup-file").click());
$("backup-file").addEventListener("change", () => run(async () => {
  const version = ++backupVersion;
  pendingBackup = null;
  const file = $("backup-file").files[0];
  $("backup-file").value = "";
  if (!file) return;
  if (file.size > MAX_BACKUP_BYTES) throw new Error("Backup is too large. Maximum size is 20 MB.");
  const incoming = parseBackup(await file.text());
  for (const image of incoming.images) await verifyStoredImage(image.data);
  if (version !== backupVersion) return;
  pendingBackup = incoming;
  $("import-summary").textContent = `${numbers.format(pendingBackup.initiatives.length)} initiatives and ${numbers.format(pendingBackup.links.length)} links in this backup.`;
  $("import-error").hidden = true;
  openDialog("import-dialog", $("import-backup"));
}));
$("import-dialog").addEventListener("close", () => { pendingBackup = null; backupVersion++; });
$("confirm-import").addEventListener("click", async () => {
  if (!pendingBackup) return;
  $("confirm-import").disabled = true;
  try {
    const result = await store.importBackup(pendingBackup);
    $("import-dialog").close();
    await changed();
    message(result.message);
    design = structuredClone(library.settings.design); writeDesign(); renderPreviewQr();
  } catch (error) {
    if ($("import-dialog").open) {
      $("import-error").textContent = error.message;
      $("import-error").hidden = false;
      $("import-error").focus();
    } else message(error.message, true, true);
  } finally { $("confirm-import").disabled = false; }
});

if (typeof BroadcastChannel !== "undefined") {
  try {
    channel = new BroadcastChannel(DATABASE_NAME);
    channel.onmessage = () => run(refresh);
  } catch {
    message("Live tab refresh is unavailable. Use Refresh to see changes from another tab. Saves still use transactions.", true);
  }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) run(refresh); });
window.addEventListener("focus", () => run(refresh));
window.addEventListener("beforeunload", (event) => {
  if (!savedLink && ($("title").value.trim() || $("campaign").value.trim() || $("notes").value.trim() || $("destination").value !== "https://learn.github.com/")) {
    event.preventDefault();
    event.returnValue = "";
  }
});
showView(location.hash.slice(1), false);
await run(refresh);
$("link-id-value").value = draftId;
updateCampaignHint();
