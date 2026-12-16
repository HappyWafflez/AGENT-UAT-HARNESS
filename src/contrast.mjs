import { inflateSync } from "node:zlib";

// Opt-in text contrast. Unreliable paint is inconclusive and never a pass.
// SVG className is an object, so labels use the tag and id only.

export function parseColor(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw || raw === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  let match = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (!match) {
    match = raw.match(/^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)\s*)?\)$/);
  }
  if (!match) return null;
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: alpha > 1 ? alpha / 255 : alpha,
  };
}

export function imageKind(value) {
  const image = String(value || "").trim();
  if (!image || /^none(\s*,\s*none)*$/i.test(image)) return "none";
  if (/gradient\(/i.test(image)) return "gradient";
  return "image";
}

function channel(value) {
  const scaled = Number(value) / 255;
  if (scaled <= 0.04045) return scaled / 12.92;
  return ((scaled + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(foreground, background) {
  const first = 0.2126 * channel(foreground.r) + 0.7152 * channel(foreground.g) + 0.0722 * channel(foreground.b);
  const second = 0.2126 * channel(background.r) + 0.7152 * channel(background.g) + 0.0722 * channel(background.b);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

export function aaMinimum(fontSizePx, fontWeight) {
  const size = Number(fontSizePx);
  const weight = Number(fontWeight);
  const large = size >= 24 || (size >= 18.66 && weight >= 700);
  return large ? 3 : 4.5;
}

function over(src, dst) {
  const alpha = src.a + dst.a * (1 - src.a);
  if (alpha <= 0.000001) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (src.r * src.a + dst.r * dst.a * (1 - src.a)) / alpha,
    g: (src.g * src.a + dst.g * dst.a * (1 - src.a)) / alpha,
    b: (src.b * src.a + dst.b * dst.a * (1 - src.a)) / alpha,
    a: alpha,
  };
}

function fade(color, opacity) {
  return { r: color.r, g: color.g, b: color.b, a: color.a * opacity };
}

export function compositePair(layers, foreground) {
  const parsed = [];
  for (const layer of layers) {
    const bg = parseColor(layer.backgroundColor);
    const opacity = Number(layer.opacity);
    if (!bg || !Number.isFinite(opacity)) return null;
    parsed.push({ bg, opacity });
  }
  if (!parsed.length || !foreground) return null;

  function isolated(index) {
    const bg = parsed[index].bg;
    if (index === 0) return { text: over(foreground, bg), background: bg };
    const inner = isolated(index - 1);
    const opacity = parsed[index - 1].opacity;
    return {
      text: over(fade(inner.text, opacity), bg),
      background: over(fade(inner.background, opacity), bg),
    };
  }

  const root = isolated(parsed.length - 1);
  const opacity = parsed[parsed.length - 1].opacity;
  return {
    text: fade(root.text, opacity),
    background: fade(root.background, opacity),
  };
}

function roundColor(color) {
  return {
    r: Math.round(color.r),
    g: Math.round(color.g),
    b: Math.round(color.b),
    a: color.a,
  };
}

function formatRatio(value) {
  return (Math.floor((value + 1e-6) * 100) / 100).toFixed(2);
}

function channels(color) {
  return `${color.r},${color.g},${color.b}`;
}

function placeOf(info) {
  const viewport = info && info.viewport ? info.viewport : { width: 0, height: 0 };
  const scroll = info && info.scroll ? info.scroll : { x: 0, y: 0 };
  return `viewport ${viewport.width}x${viewport.height}; scroll ${scroll.x},${scroll.y}`;
}

function active(value) {
  const text = String(value || "").trim();
  return Boolean(text) && text !== "none";
}

function layerFault(layers) {
  let covered = false;
  for (const layer of layers || []) {
    if (Number(layer.opacity) <= 0.001) return { type: "clear", label: layer.label };
    if (layer.blend && layer.blend !== "normal") return { type: "blend", label: layer.label };
    if (active(layer.filter)) return { type: "filter", label: layer.label };
    if (active(layer.backdrop)) return { type: "backdrop", label: layer.label };
    if (active(layer.mask)) return { type: "mask", label: layer.label };
    if (!covered) {
      const kind = imageKind(layer.backgroundImage);
      if (kind !== "none") return { type: kind, label: layer.label };
      const bg = parseColor(layer.backgroundColor);
      if (bg && bg.a >= 0.985 && Number(layer.opacity) >= 0.999) covered = true;
    }
  }
  return null;
}

function hostCovers(layers) {
  const host = (layers || []).find((layer) => layer.host) || (layers || [])[0];
  if (!host) return false;
  if (Number(host.opacity) < 0.999) return false;
  if (imageKind(host.backgroundImage) !== "none") return false;
  const bg = parseColor(host.backgroundColor);
  return Boolean(bg && bg.a >= 0.985);
}

function faultText(fault) {
  if (fault.type === "gradient") return `gradient background on ${fault.label}`;
  if (fault.type === "image") return `image background on ${fault.label}`;
  if (fault.type === "filter") return `filter on ${fault.label}`;
  if (fault.type === "blend") return `blend mode on ${fault.label}`;
  if (fault.type === "backdrop") return `backdrop filter on ${fault.label}`;
  if (fault.type === "mask") return `mask on ${fault.label}`;
  if (fault.type === "clear") return `fully transparent on ${fault.label}`;
  return `unreliable paint on ${fault.label}`;
}

function showText(show) {
  const kind = imageKind(show.backgroundImage);
  if (kind === "gradient") {
    return show.where === "front"
      ? `gradient background paints over the text from ${show.label}`
      : `gradient background shows through from ${show.label}`;
  }
  if (kind === "image") {
    return show.where === "front"
      ? `image background paints over the text from ${show.label}`
      : `image background shows through from ${show.label}`;
  }
  return show.where === "front"
    ? `solid background paints over the text from ${show.label}`
    : `solid background shows through from ${show.label}`;
}

function near(pixel, color) {
  return Math.abs(pixel[0] - color.r) <= 18 && Math.abs(pixel[1] - color.g) <= 18 && Math.abs(pixel[2] - color.b) <= 18;
}

export function pixelProblem(pixels, background, foreground) {
  if (!pixels || !pixels.length) return "painted background was not sampled";
  const buckets = new Map();
  for (const pixel of pixels) {
    const key = `${pixel[0]},${pixel[1]},${pixel[2]}`;
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  const minCluster = Math.max(10, Math.ceil(pixels.length * 0.08));
  const significant = [...buckets.entries()].filter((entry) => entry[1] >= minCluster);
  if (!significant.length) return "painted pixels do not match the solid background";
  let sawBackground = false;
  for (const [key] of significant) {
    const pixel = key.split(",").map(Number);
    if (near(pixel, background)) sawBackground = true;
    else if (!near(pixel, foreground)) return "painted pixels do not match the solid background";
  }
  if (!sawBackground) return "painted pixels do not match the solid background";
  return null;
}

function kindWord(item) {
  return item.kind === "placeholder" ? "placeholder" : "text";
}

function judge(item, sample, info) {
  const place = placeOf(info);
  const name = item.name || "element";
  const word = kindWord(item);
  if (item.hidden) return `${name} is hidden and was left unchanged (${place})`;
  if (item.badField) return `${name} is not an input or textarea (${place})`;
  if (item.noPlaceholder) return `${name} has no placeholder text (${place})`;
  if (item.noText) return `${name} has no text (${place})`;
  if (item.inactive) return null;
  if (item.showingPlaceholder) {
    return `${name} text contrast is inconclusive: placeholder is showing; ${place}`;
  }
  if (item.offscreen) {
    return `${name} ${word} contrast is inconclusive: outside the viewport and was not scrolled; ${place}`;
  }
  if (item.foregroundUnparsed) {
    return `${name} ${word} contrast is inconclusive: text color is not a solid color; ${place}`;
  }
  if (item.textClip) {
    return `${name} ${word} contrast is inconclusive: text is filled from the background; ${place}`;
  }
  const fault = layerFault(item.layers);
  if (fault) return `${name} ${word} contrast is inconclusive: ${faultText(fault)}; ${place}`;
  const foreground = parseColor(item.foreground);
  if (!foreground) {
    return `${name} ${word} contrast is inconclusive: text color is not a solid color; ${place}`;
  }
  const painted = compositePair(item.layers, foreground);
  if (!painted || painted.background.a < 0.985 || painted.text.a < 0.985) {
    return `${name} ${word} contrast is inconclusive: background is not an opaque solid; ${place}`;
  }
  const show = item.front || (!hostCovers(item.layers) ? item.behind : null);
  if (show) return `${name} ${word} contrast is inconclusive: ${showText(show)}; ${place}`;
  const background = roundColor(painted.background);
  const text = roundColor(painted.text);
  const pixels = sample && sample.pixels;
  const sampled = pixelProblem(pixels, background, text);
  if (sampled) return `${name} ${word} contrast is inconclusive: ${sampled}; ${place}`;
  const ratio = contrastRatio(text, background);
  const minimum = aaMinimum(item.fontSize, item.fontWeight);
  if (ratio + 1e-6 < minimum) {
    return `${name} ${word} contrast is ${formatRatio(ratio)}:1 and AA needs ${minimum.toFixed(2)}:1 at ${item.fontSize}px weight ${item.fontWeight} (foreground ${channels(text)}; background ${channels(background)}; ${place})`;
  }
  return null;
}

export function contrastProblem(info, samples) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  const items = info.items || [];
  if (!items.length) return "selector matched no text";
  let measured = 0;
  let inactive = null;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.inactive) inactive = item;
    const problem = judge(item, samples ? samples[index] : null, info);
    if (problem) return problem;
    if (!item.inactive && !item.hidden && !item.noText && !item.badField && !item.noPlaceholder) measured += 1;
  }
  if (!measured) {
    if (inactive) return `${inactive.name} is inactive and was not measured; ${placeOf(info)}`;
    return "selector matched no text";
  }
  return null;
}

export function contrastTarget(step) {
  const raw = String(step?.selector || "").trim();
  if (raw.includes("::placeholder") && !/::placeholder$/i.test(raw)) {
    throw new Error("::placeholder must be the selector suffix");
  }
  const pseudo = step?.pseudo == null || step.pseudo === "" ? "" : String(step.pseudo);
  if (pseudo && pseudo !== "placeholder") throw new Error("pseudo must be placeholder");
  const fromSelector = /::placeholder$/i.test(raw);
  const selector = fromSelector ? raw.replace(/::placeholder$/i, "").trim() : raw;
  if (!selector) throw new Error("selector is required");
  return { selector, pseudo: pseudo === "placeholder" || fromSelector ? "placeholder" : "" };
}

export function decodePng(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length < 8 || bytes[0] !== 137) throw new Error("painted background was not sampled");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  const idat = [];
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    offset += 4;
    const type = bytes.subarray(offset, offset + 4).toString("ascii");
    offset += 4;
    const data = bytes.subarray(offset, offset + length);
    offset += length + 4;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  if (!width || !height || bitDepth !== 8 || interlace || (colorType !== 2 && colorType !== 6)) {
    throw new Error("painted background was not sampled");
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : 3;
  const rowLength = width * bpp;
  const pixels = [];
  let previous = Buffer.alloc(rowLength);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const row = Buffer.from(raw.subarray(pos, pos + rowLength));
    pos += rowLength;
    const recon = Buffer.alloc(rowLength);
    for (let i = 0; i < rowLength; i += 1) {
      const left = i >= bpp ? recon[i - bpp] : 0;
      const up = previous[i];
      const upLeft = i >= bpp ? previous[i - bpp] : 0;
      let value = row[i];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const leftDistance = Math.abs(estimate - left);
        const upDistance = Math.abs(estimate - up);
        const diagonal = Math.abs(estimate - upLeft);
        const predictor = leftDistance <= upDistance && leftDistance <= diagonal ? left : upDistance <= diagonal ? up : upLeft;
        value = (value + predictor) & 255;
      }
      recon[i] = value;
    }
    previous = recon;
    for (let x = 0; x < width; x += 1) {
      const index = x * bpp;
      pixels.push([recon[index], recon[index + 1], recon[index + 2], bpp === 4 ? recon[index + 3] : 255]);
    }
  }
  return { width, height, pixels };
}

export function probeContrast({ selector, pseudo }) {
  function labelOf(el) {
    if (!el || el.nodeType !== 1) return "nothing";
    const parts = [];
    let current = el;
    for (let guard = 0; guard < 6 && current && current.nodeType === 1; guard += 1) {
      const tag = String(current.tagName || "unknown").toLowerCase();
      const id = typeof current.id === "string" ? current.id : "";
      parts.push(id ? `${tag}#${id}` : tag);
      if (id) break;
      current = current.parentElement;
    }
    return parts.reverse().join(" > ");
  }

  function hidden(el) {
    if (el.hidden) return true;
    const style = getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse";
  }

  function inactive(el) {
    if (typeof el.matches === "function" && el.matches(":disabled")) return true;
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.getAttribute && node.getAttribute("aria-disabled") === "true") return true;
      node = node.parentElement;
    }
    return false;
  }

  function directText(el) {
    let text = "";
    for (const node of el.childNodes) {
      if (node.nodeType === 3) text += node.nodeValue || "";
    }
    return text.replace(/\s+/g, " ").trim();
  }

  function tagOf(el) {
    return String(el.tagName || "").toLowerCase();
  }

  function placeholderField(el) {
    const tag = tagOf(el);
    if (tag === "textarea") return true;
    if (tag !== "input") return false;
    const type = String(el.getAttribute("type") || "text").toLowerCase();
    return ["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image", "hidden"].indexOf(type) === -1;
  }

  function solidColor(value) {
    return /^rgba?\(/i.test(String(value || "").trim()) || String(value || "").trim().toLowerCase() === "transparent";
  }

  function paintOf(el, style) {
    const tag = tagOf(el);
    if (tag === "text" || tag === "tspan") {
      const fill = style.fill || "";
      return { foreground: fill, solid: solidColor(fill) };
    }
    const fill = style.getPropertyValue("-webkit-text-fill-color");
    if (fill && fill !== "currentcolor" && solidColor(fill)) return { foreground: fill, solid: true };
    return { foreground: style.color, solid: solidColor(style.color) };
  }

  function layerFrom(el, style, options) {
    return {
      label: labelOf(el) + (options.pseudo ? "::placeholder" : ""),
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      opacity: style.opacity,
      blend: style.mixBlendMode,
      filter: style.filter,
      backdrop: style.backdropFilter || "none",
      mask: style.maskImage || style.webkitMaskImage || "none",
      backgroundClip: style.backgroundClip || style.webkitBackgroundClip || "border-box",
      host: Boolean(options.host),
    };
  }

  function paddingBox(el) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const left = rect.left + (parseFloat(style.borderLeftWidth) || 0);
    const top = rect.top + (parseFloat(style.borderTopWidth) || 0);
    const right = rect.right - (parseFloat(style.borderRightWidth) || 0);
    const bottom = rect.bottom - (parseFloat(style.borderBottomWidth) || 0);
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }

  function clipFor(box) {
    const viewW = window.innerWidth;
    const viewH = window.innerHeight;
    const left = Math.max(box.left, 0);
    const top = Math.max(box.top, 0);
    const right = Math.min(box.right, viewW);
    const bottom = Math.min(box.bottom, viewH);
    const x = Math.floor(left);
    const y = Math.floor(top);
    const width = Math.min(120, Math.floor(right) - x);
    const height = Math.min(48, Math.floor(bottom) - y);
    if (width < 4 || height < 4) return null;
    if (x < 0 || y < 0 || x + width > viewW || y + height > viewH) return null;
    return { x, y, width, height };
  }

  function misses(box) {
    return box.width < 1 || box.height < 1 || box.right <= 0 || box.bottom <= 0 || box.left >= window.innerWidth || box.top >= window.innerHeight;
  }

  function painted(el) {
    const style = getComputedStyle(el);
    const image = style.backgroundImage && style.backgroundImage !== "none";
    const color = style.backgroundColor;
    const transparent = !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";
    return image || !transparent || Number(style.opacity) < 0.999;
  }

  function describe(el) {
    const style = getComputedStyle(el);
    return {
      label: labelOf(el),
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      opacity: style.opacity,
    };
  }

  function overlap(el) {
    const rect = el.getBoundingClientRect();
    const points = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + 2, rect.top + 2],
      [rect.right - 2, rect.bottom - 2],
    ];
    let behind = null;
    for (const point of points) {
      const x = point[0];
      const y = point[1];
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const stack = document.elementsFromPoint(x, y);
      const index = stack.indexOf(el);
      if (index === -1) {
        const top = stack[0];
        if (top && top !== el && !el.contains(top) && painted(top)) {
          return { where: "front", ...describe(top) };
        }
        continue;
      }
      for (let i = 0; i < index; i += 1) {
        const front = stack[i];
        if (el.contains(front)) continue;
        if (painted(front)) return { where: "front", ...describe(front) };
      }
      if (!behind) {
        for (let i = index + 1; i < stack.length; i += 1) {
          const other = stack[i];
          if (other.contains(el)) break;
          if (painted(other)) {
            behind = { where: "behind", ...describe(other) };
            break;
          }
        }
      }
    }
    return behind;
  }

  function painters(root) {
    const found = [];
    const seen = new Set();
    const walk = (el) => {
      if (!el || seen.has(el)) return;
      const tag = tagOf(el);
      const field = tag === "input" || tag === "textarea";
      if (field || directText(el) || tag === "text" || tag === "tspan") {
        seen.add(el);
        found.push(el);
      }
      if (field || tag === "text") return;
      for (const child of el.children) walk(child);
    };
    walk(root);
    return found;
  }

  function measure(el, mode) {
    const box = paddingBox(el);
    const offscreen = misses(box);
    const style = mode === "placeholder" ? getComputedStyle(el, "::placeholder") : getComputedStyle(el);
    const paint = paintOf(el, style);
    const layers = [];
    if (mode === "placeholder") {
      layers.push(layerFrom(el, style, { pseudo: true, host: false }));
      layers.push(layerFrom(el, getComputedStyle(el), { host: true }));
    } else {
      layers.push(layerFrom(el, style, { host: true }));
    }
    let parent = el.parentElement;
    while (parent && layers.length < 14) {
      layers.push(layerFrom(parent, getComputedStyle(parent), { host: false }));
      parent = parent.parentElement;
    }
    const clipValue = String(style.backgroundClip || style.webkitBackgroundClip || "");
    const hit = offscreen || hidden(el) ? null : overlap(el);
    return {
      name: labelOf(el),
      kind: mode === "placeholder" ? "placeholder" : "text",
      hidden: hidden(el),
      inactive: inactive(el),
      badField: false,
      noPlaceholder: false,
      noText: false,
      showingPlaceholder: mode !== "placeholder" && placeholderField(el) && !String(el.value || "").trim() && Boolean(String(el.getAttribute("placeholder") || "").trim()),
      offscreen,
      foreground: paint.foreground,
      foregroundUnparsed: !paint.solid,
      textClip: clipValue === "text",
      fontSize: Math.round(parseFloat(style.fontSize) * 100) / 100,
      fontWeight: Math.round(parseFloat(style.fontWeight) || 400),
      layers,
      front: hit && hit.where === "front" ? hit : null,
      behind: hit && hit.where === "behind" ? hit : null,
      clip: offscreen || hidden(el) ? null : clipFor(box),
    };
  }

  const nodes = [...document.querySelectorAll(selector)];
  if (!nodes.length) return { missing: true, message: `selector matched nothing: ${selector}`, items: [] };
  const items = [];
  const seen = new Set();
  for (const node of nodes) {
    if (pseudo === "placeholder") {
      const item = measure(node, "placeholder");
      if (!placeholderField(node)) item.badField = true;
      else if (!String(node.getAttribute("placeholder") || "").trim()) item.noPlaceholder = true;
      items.push(item);
      continue;
    }
    const chosen = painters(node);
    if (!chosen.length) {
      items.push({
        name: labelOf(node),
        kind: "text",
        hidden: hidden(node),
        inactive: inactive(node),
        badField: false,
        noPlaceholder: false,
        noText: !hidden(node),
        showingPlaceholder: false,
        offscreen: false,
        foreground: "",
        foregroundUnparsed: false,
        textClip: false,
        fontSize: 16,
        fontWeight: 400,
        layers: [],
        front: null,
        behind: null,
        clip: null,
      });
      continue;
    }
    for (const el of chosen) {
      if (seen.has(el)) continue;
      seen.add(el);
      items.push(measure(el, "text"));
    }
  }
  return {
    missing: false,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    items,
  };
}

