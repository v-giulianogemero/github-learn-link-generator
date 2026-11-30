export const UTM_FIELDS = { source: "utm_source", medium: "utm_medium", campaign: "utm_campaign", campaignId: "utm_id", content: "utm_content", term: "utm_term" };
export const DEFAULT_DESIGN = {
  theme: "light", colors: { data: "#1a7f37", finder: "#14532d", center: "#14532d", background: "#ffffff" },
  darkColors: { data: "#56d364", finder: "#7ee787", center: "#7ee787", background: "#0d1117" },
  modules: "square", finder: "square", center: "square", quiet: 4, correction: "auto",
  logo: "github", logoSize: 0.14, backdrop: "square", backdropColor: "#ffffff", padding: 0.08,
  tint: "original", tintColor: "#24292f", outputSize: 800, payload: "tagged",
};
export const BUILTIN_STYLES = {
  green: DEFAULT_DESIGN,
  contrast: { ...DEFAULT_DESIGN, colors: { data: "#14532d", finder: "#052e16", center: "#052e16", background: "#ffffff" } },
  mono: { ...DEFAULT_DESIGN, colors: { data: "#000000", finder: "#000000", center: "#000000", background: "#ffffff" } },
};

export function oneOf(value, values, label) {
  if (!values.includes(value)) throw new Error(`Invalid ${label}.`);
  return value;
}
export function bounded(value, min, max, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid ${label}: expected ${min} to ${max}.`);
  return value;
}
export function plain(value, label, max = 100, required = false, multiline = false) {
  if (value === undefined && !required) return "";
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (typeof value !== "string" || value.length > max || controls.test(value) || (required && !value.trim())) throw new Error(`${label}: enter ${required ? "nonempty " : ""}text of at most ${max} characters, without control characters.`);
  return value;
}
export function color(value) {
  if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error("Colors must be six-digit hex values.");
  return value.toLowerCase();
}
export function validateDesign(input = DEFAULT_DESIGN) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid QR design.");
  const d = { ...DEFAULT_DESIGN, ...input };
  const palette = (v) => Object.fromEntries(["data", "finder", "center", "background"].map((key) => [key, color(v?.[key])]));
  return {
    theme: oneOf(d.theme, ["system", "light", "dark"], "QR theme"), colors: palette(d.colors), darkColors: palette(d.darkColors),
    modules: oneOf(d.modules, ["square", "rounded", "extra-rounded", "dots", "classy", "classy-rounded"], "module shape"),
    finder: oneOf(d.finder, ["square", "rounded", "circle"], "finder shape"), center: oneOf(d.center, ["square", "circle"], "finder center"),
    quiet: bounded(d.quiet, 0, 10, "quiet zone"), correction: oneOf(d.correction, ["auto", "L", "M", "Q", "H"], "error correction"),
    logo: plain(d.logo, "Center image", 64), logoSize: bounded(d.logoSize, 0.05, 0.35, "image size"),
    backdrop: oneOf(d.backdrop, ["circle", "rounded", "square", "none"], "backdrop"), backdropColor: color(d.backdropColor),
    padding: bounded(d.padding, 0, 0.3, "image padding"), tint: oneOf(d.tint, ["original", "white", "black", "custom"], "image tint"),
    tintColor: color(d.tintColor), outputSize: oneOf(d.outputSize, [512, 800, 1024, 2048], "output size"),
    payload: oneOf(d.payload, ["tagged", "short"], "QR payload"),
  };
}
export function validatePng(data) {
  if (typeof data !== "string" || data.length > 1500000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error("Stored images must be local PNG data, at most 1.5 MB encoded.");
  const bytes = Uint8Array.from(atob(data.slice(22)), (ch) => ch.charCodeAt(0));
  const v = new DataView(bytes.buffer);
  if (bytes.length < 33 || v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a || v.getUint32(12) !== 0x49484452) throw new Error("Invalid stored PNG.");
  if (!v.getUint32(16) || !v.getUint32(20) || v.getUint32(16) > 1024 || v.getUint32(20) > 1024) throw new Error("Stored image dimensions exceed 1024 pixels.");
  return data;
}
export function formatValue(value, mode) {
  const v = plain(value, "Parameter value", 300);
  if (mode === "none") return v;
  if (mode === "trim") return v.trim();
  const separator = mode === "hyphen" ? "-" : "_";
  return v.trim().toLowerCase().replace(/\s+/g, separator);
}
export function safeDestination(value) {
  let url;
  try { url = new URL(plain(value, "Destination", 2048, true).trim()); }
  catch { throw new Error("Enter a valid HTTPS destination URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error("Destination must use HTTPS, without credentials or a nondefault port.");
  return url;
}
export function parameterName(value) {
  const name = plain(value, "Parameter name", 100, true).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) throw new Error("Parameter names may contain letters, numbers, underscores, dots and hyphens.");
  return name;
}
export function normalizeShort(value = "") {
  let slug = plain(value, "gh.io back-half", 200).trim();
  if (!slug) return "";
  if (/^https:\/\//i.test(slug)) {
    const url = safeDestination(slug);
    if (url.hostname !== "gh.io" || url.search || url.hash) throw new Error("Paste an HTTPS gh.io URL without query parameters or a hash.");
    slug = url.pathname.slice(1);
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(slug) || slug.includes("//") || slug.split("/").some((v) => !v || v === "." || v === "..")) throw new Error("Back-half: use letters, numbers, hyphens, underscores, dots and single slashes; no empty or dot-only segments.");
  return slug;
}
export function shortCommands(slug, url, start = "", end = "", daily = false) {
  const back = normalizeShort(slug);
  if (!back) throw new Error("Enter a gh.io back-half first.");
  const short = `https://gh.io/${back}`;
  if (Boolean(start) !== Boolean(end)) throw new Error("Choose both report dates, or leave both blank.");
  for (const date of [start, end].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error("Invalid report date.");
  }
  if (start > end) throw new Error("Report start must not be after end.");
  return {
    short, create: url ? `.shorten ${url} to ${back}` : "", edit: url ? `.shorten edit ${short} to ${url}` : "",
    report: `.shorten report ${short}${start ? ` between ${start} and ${end}` : ""}${daily ? " --datewise" : ""}`,
  };
}
export function buildAdvanced(input, state, id) {
  const initiative = input.initiativeId ? state.initiatives.find((item) => item.id === input.initiativeId) : null;
  if (input.initiativeId && !initiative) throw new Error("Choose an existing initiative.");
  const options = {
    formatting: oneOf(input.options?.formatting ?? "underscore", ["underscore", "hyphen", "trim", "none"], "formatting"),
    existing: oneOf(input.options?.existing ?? "legacy", ["legacy", "replace", "keep", "strip"], "existing UTM policy"),
  };
  const destination = safeDestination(input.destination);
  const url = new URL(destination);
  const values = {};
  for (const key of Object.keys(UTM_FIELDS)) values[key] = key === "campaign" && initiative ? initiative.campaign : formatValue(input.entered?.[key] ?? input[key] ?? "", options.formatting);
  if (options.existing === "legacy" || options.existing === "strip") {
    for (const key of [...url.searchParams.keys()]) if (options.existing === "strip" ? key.toLowerCase().startsWith("utm_") : Object.values(UTM_FIELDS).includes(key)) url.searchParams.delete(key);
  }
  for (const [field, key] of Object.entries(UTM_FIELDS)) {
    if (values[field] && (options.existing !== "keep" || !url.searchParams.has(key))) url.searchParams.set(key, values[field]);
  }
  for (const field of ["source", "medium", "campaign"]) if (!url.searchParams.get(UTM_FIELDS[field])?.trim()) throw new Error("Enter Source, Channel and Campaign, or keep those values from the destination.");
  if (initiative && url.searchParams.get("utm_campaign") !== initiative.campaign) throw new Error("The existing campaign conflicts with this initiative's fixed key. Choose no initiative or replace the existing campaign.");
  const linkId = input.linkId === null ? null : {
    key: parameterName(input.linkId?.key ?? "learn_link_id"),
    value: plain(input.linkId?.value ?? id, "Link ID", 100, true),
  };
  if (linkId && (linkId.key.startsWith("utm_") || Object.values(UTM_FIELDS).includes(linkId.key))) throw new Error("Link ID must use a separate parameter name, not a UTM field.");
  if (options.existing === "legacy") url.searchParams.delete("learn_link_id");
  if (linkId) url.searchParams.set(linkId.key, linkId.value);
  if (!Array.isArray(input.custom ?? [] ) || (input.custom?.length ?? 0) > 20) throw new Error("Use at most 20 custom parameters.");
  const used = new Set([...Object.values(UTM_FIELDS), "learn_link_id", ...(linkId ? [linkId.key] : [])]);
  const custom = (input.custom ?? []).map((item) => {
    const key = parameterName(item?.key);
    if (used.has(key) || key.toLowerCase().startsWith("utm_")) throw new Error("Custom parameter names must be unique and separate from UTM/link ID fields.");
    used.add(key);
    const value = formatValue(item.value, options.formatting);
    url.searchParams.set(key, value);
    return { key, value };
  });
  if (url.href.length > 2200) throw new Error("Generated URL is too long. Maximum supported length is 2,200 characters.");
  return {
    format: 2, id, title: plain(input.title ?? "", "Link title", 150).trim() || `${url.searchParams.get("utm_campaign")} / ${url.searchParams.get("utm_medium")}`.slice(0, 150),
    notes: plain(input.notes ?? "", "Private note", 500, false, true),
    destination: destination.href, initiativeId: initiative?.id ?? "",
    ...Object.fromEntries(Object.entries(UTM_FIELDS).map(([field, key]) => [field, url.searchParams.get(key) ?? ""])),
    entered: values, options, linkId, custom,
    short: normalizeShort(input.short ?? ""), shortStatus: "unverified", url: url.href,
  };
}
