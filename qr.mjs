import { qrcode } from "./vendor/qrcode.mjs?v=ea91d7118a53";
import { githubMarkPath, githubMarkLicense } from "./vendor/github-mark.mjs?v=9d9e4d795c7d";
import { validateDesign, validatePng } from "./studio.mjs?v=9dc9b02e86b0";

function box(x, y, size, radius = 0, fill = "") {
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${radius}"${fill ? ` fill="${fill}"` : ""}/>`;
}
export function contrast(a, b) {
  const luminance = (hex) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const [x, y] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (x + 0.05) / (y + 0.05);
}
export function createQr(url, input, image = null, systemDark = false) {
  if (typeof url !== "string" || !/^[\x20-\x7e]+$/.test(url) || url.length > 2200) throw new Error("QR generation requires an encoded URL of at most 2,200 characters.");
  const d = validateDesign(input);
  const auto = url.length <= 1273 ? "H" : url.length <= 1663 ? "Q" : "M";
  const correction = d.correction === "auto" ? auto : d.correction;
  const capacities = { L: 2953, M: 2331, Q: 1663, H: 1273 };
  if (url.length > capacities[correction]) throw new Error(`This URL exceeds level ${correction}'s ${capacities[correction]}-byte capacity. Choose Automatic or a lower correction level; the URL has not been shortened or changed.`);
  const qr = qrcode(0, correction);
  qr.addData(url, "Byte");
  qr.make();
  const modules = qr.getModuleCount();
  const size = modules + 2 * d.quiet;
  const dark = d.theme === "dark" || (d.theme === "system" && systemDark);
  const colors = dark ? d.darkColors : d.colors;
  let data = "";
  let squares = "";
  for (let row = 0; row < modules; row++) {
    for (let col = 0; col < modules; col++) {
      if (!qr.isDark(row, col) || (row < 7 && (col < 7 || col >= modules - 7)) || (row >= modules - 7 && col < 7)) continue;
      const x = col + d.quiet, y = row + d.quiet;
      if (d.modules === "square") squares += `M${x} ${y}h1v1h-1z`;
      else if (d.modules === "dots") data += `<circle cx="${x + 0.5}" cy="${y + 0.5}" r=".48"/>`;
      else if (d.modules.startsWith("classy")) {
        const r = d.modules === "classy" ? 0.5 : 0.9;
        data += `<path d="M${x + r} ${y}H${x + 1}V${y + 1 - r}Q${x + 1} ${y + 1} ${x + 1 - r} ${y + 1}H${x}V${y + r}Q${x} ${y} ${x + r} ${y}Z"/>`;
      } else data += box(x, y, 1, d.modules === "rounded" ? 0.2 : 0.45);
    }
  }
  let finders = "";
  for (const [x, y] of [[d.quiet, d.quiet], [d.quiet + modules - 7, d.quiet], [d.quiet, d.quiet + modules - 7]]) {
    const radius = d.finder === "circle" ? 3.5 : d.finder === "rounded" ? 1.5 : 0;
    finders += box(x, y, 7, radius, colors.finder) + box(x + 1, y + 1, 5, Math.max(0, radius - 1), colors.background)
      + box(x + 2, y + 2, 3, d.center === "circle" ? 1.5 : 0, colors.center);
  }
  let logo = "";
  let coverage = 0;
  if (d.logo !== "none") {
    // Keep the default mark conservative at lower correction; custom sizing is explicit.
    const cap = correction === "H" ? 17 : correction === "Q" ? 13 : 11;
    const backing = d.logo === "github" && d.logoSize === 0.14 ? Math.min(cap, Math.max(5, Math.floor(modules * d.logoSize / 2) * 2 + 1)) : modules * d.logoSize;
    const start = (size - backing) / 2, inset = backing * d.padding, markSize = backing - 2 * inset;
    coverage = (backing / modules) ** 2 * 100;
    if (d.backdrop !== "none") logo += box(start, start, backing, d.backdrop === "circle" ? backing / 2 : d.backdrop === "rounded" ? backing * 0.2 : 0, d.backdropColor);
    const tint = d.tint === "white" ? "#ffffff" : d.tint === "black" ? "#000000" : d.tintColor;
    if (d.logo === "github") logo += `<path fill="${d.tint === "original" ? "#24292f" : tint}" transform="translate(${start + inset} ${start + inset}) scale(${markSize / 16})" d="${githubMarkPath}"/>`;
    else {
      if (!image) throw new Error("The selected center image is missing. Choose another image.");
      const png = validatePng(image);
      if (d.tint !== "original") logo += `<defs><filter id="tint"><feFlood flood-color="${tint}"/><feComposite in2="SourceAlpha" operator="in"/></filter></defs>`;
      logo += `<image href="${png}" x="${start + inset}" y="${start + inset}" width="${markSize}" height="${markSize}" preserveAspectRatio="xMidYMid meet"${d.tint !== "original" ? ' filter="url(#tint)"' : ""}/>`;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${d.outputSize}" height="${d.outputSize}" viewBox="0 0 ${size} ${size}">
<metadata>${githubMarkLicense}</metadata><rect width="${size}" height="${size}" fill="${colors.background}"/>
<g fill="${colors.data}"><path d="${squares}"/>${data}</g>${finders}${logo}</svg>`;
  return { svg, modules, correction, coverage, contrast: Math.min(...["data", "finder", "center"].map((key) => contrast(colors[key], colors.background))), dark };
}
