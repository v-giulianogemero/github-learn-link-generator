import { validatePng } from "./studio.mjs";

const MAX_FILE = 10 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
function dimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 8192 || height > 8192 || width * height > MAX_PIXELS) throw new Error("Image dimensions exceed the safe limit (8192 per side, 16 megapixels total).");
  return { width, height };
}
export function sanitizeSvg(source) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("SVG documents with entities or document types are not supported.");
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  if (doc.querySelector("parsererror") || root.localName !== "svg") throw new Error("Invalid SVG image.");
  const tags = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "defs", "linearGradient", "radialGradient", "stop", "clipPath", "title", "desc", "metadata", "image", "filter", "feFlood", "feComposite"]);
  const attributes = new Set(["xmlns", "viewBox", "width", "height", "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "fill", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "opacity", "fill-opacity", "stroke-opacity", "transform", "id", "clip-path", "clip-rule", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform", "fx", "fy", "preserveAspectRatio", "href", "filter", "flood-color", "in2", "operator"]);
  if (doc.querySelectorAll("*").length > 10000) throw new Error("SVG has too many elements.");
  for (const node of [...doc.querySelectorAll("*")]) {
    if (!tags.has(node.localName) || node.namespaceURI !== "http://www.w3.org/2000/svg") throw new Error(`Unsupported SVG element: ${node.localName}. Use a flattened PNG instead.`);
    if (["metadata", "title", "desc"].includes(node.localName)) { node.remove(); continue; }
    for (const attr of [...node.attributes]) {
      if (attr.name === "version" && node.localName === "svg" && attr.value === "1.1") continue;
      if (attr.name === "href" && node.localName === "image") { validatePng(attr.value); continue; }
      if (attr.name === "href" && !/^#[a-zA-Z0-9_-]+$/.test(attr.value)) throw new Error("SVG references must stay inside the image. External resources are not supported.");
      if (!attributes.has(attr.name) || /(?:javascript:|data:|https?:|@import|expression\s*\()/i.test(attr.value) && attr.name !== "xmlns") throw new Error(`Unsafe or unsupported SVG attribute: ${attr.name}. Use a flattened PNG instead.`);
      if (attr.value.includes("\\") || /url\s*\(/i.test(attr.value) && !/^url\(#[a-zA-Z0-9_-]+\)$/.test(attr.value)) throw new Error("SVG may reference only unescaped local gradient/clip IDs.");
    }
  }
  const view = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const number = (v) => v && /^\d+(\.\d+)?(px)?$/.test(v) ? parseFloat(v) : NaN;
  const width = number(root.getAttribute("width")) || view?.[2];
  const height = number(root.getAttribute("height")) || view?.[3];
  dimensions(width, height);
  root.setAttribute("width", String(width)); root.setAttribute("height", String(height));
  return { source: new XMLSerializer().serializeToString(root), width, height };
}
function rasterDimensions(bytes, mime) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === "image/png" && bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a) return dimensions(v.getUint32(16), v.getUint32(20));
  if (mime === "image/gif" && bytes.length >= 10 && String.fromCharCode(...bytes.slice(0, 3)) === "GIF") return dimensions(v.getUint16(6, true), v.getUint16(8, true));
  if (mime === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 255) break;
      const marker = bytes[i + 1]; i += 2;
      if (marker === 0xd8 || marker === 0xd9) continue;
      const length = v.getUint16(i);
      if (length < 2 || i + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) return dimensions(v.getUint16(i + 5), v.getUint16(i + 3));
      i += length;
    }
  }
  if (mime === "image/webp" && bytes.length >= 30 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") {
    const type = String.fromCharCode(...bytes.slice(12, 16));
    if (type === "VP8X") return dimensions(1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16), 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16));
    if (type === "VP8L" && bytes[20] === 0x2f) return dimensions(1 + ((bytes[21] | bytes[22] << 8) & 0x3fff), 1 + ((bytes[22] >> 6 | bytes[23] << 2 | bytes[24] << 10) & 0x3fff));
    if (type === "VP8 " && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) return dimensions(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
  }
  throw new Error("Invalid or unsupported image header. Use PNG, JPEG, WebP, or a supported static SVG.");
}
export async function fileCanvas(file, checker = false) {
  if (!file || file.size > MAX_FILE) throw new Error("Choose an image up to 10 MB.");
  const mime = file.type || ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", gif: "image/gif" })[file.name.split(".").at(-1).toLowerCase()];
  if (!["image/png", "image/jpeg", "image/webp", "image/svg+xml", ...(checker ? ["image/gif"] : [])].includes(mime)) throw new Error(`Unsupported image format. Use PNG, JPEG, WebP or SVG${checker ? ", or GIF (first frame)" : ""}.`);
  let blob = file, size;
  if (mime === "image/svg+xml") {
    const safe = sanitizeSvg(await file.text());
    size = safe; blob = new Blob([safe.source], { type: mime });
  } else size = rasterDimensions(new Uint8Array(await file.arrayBuffer()), mime);
  const objectUrl = URL.createObjectURL(blob), img = new Image();
  try {
    img.src = objectUrl;
    await img.decode();
    size = dimensions(img.naturalWidth, img.naturalHeight);
    const scale = Math.min(1, (checker ? 2048 : 1024) / Math.max(size.width, size.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(size.width * scale)); canvas.height = Math.max(1, Math.round(size.height * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (error) { throw new Error(`Could not decode image: ${error.message}`); }
  finally { URL.revokeObjectURL(objectUrl); }
}
export async function logoData(file) {
  const canvas = await fileCanvas(file);
  const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  let left = canvas.width, right = -1, top = canvas.height, bottom = -1;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    if (pixels[(y * canvas.width + x) * 4 + 3] > 4) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  }
  if (right < left) throw new Error("The image is fully transparent.");
  const output = document.createElement("canvas"), width = right - left + 1, height = bottom - top + 1;
  const scale = Math.min(1, 512 / Math.max(width, height));
  output.width = Math.max(1, Math.round(width * scale)); output.height = Math.max(1, Math.round(height * scale));
  output.getContext("2d").drawImage(canvas, left, top, width, height, 0, 0, output.width, output.height);
  return output.toDataURL("image/png");
}
export async function svgCanvas(svg, size) {
  const img = new Image(), objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    img.src = objectUrl; await img.decode();
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = size;
    canvas.getContext("2d").drawImage(img, 0, 0, size, size);
    return canvas;
  } finally { URL.revokeObjectURL(objectUrl); }
}
export function decodeCanvas(canvas) {
  if (typeof globalThis.jsQR !== "function") throw new Error("Local QR decoder is unavailable. Reload the page.");
  const { data } = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  return globalThis.jsQR(data, canvas.width, canvas.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
}
export function pngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG export failed.")), "image/png"));
}

export async function verifyStoredImage(data) {
  const image = new Image();
  image.src = validatePng(data);
  try { await image.decode(); }
  catch { throw new Error("A stored center image cannot be decoded. Restore a valid backup or replace that image."); }
}
