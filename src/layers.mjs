// SVG paint order. Selectors only; no page script.

export const LAYER_LIMITS = {
  matchMax: 80,
};

function requireSelector(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

export function layerPlan(step) {
  return {
    background: requireSelector(step.background, "background"),
    foreground: requireSelector(step.foreground, "foreground"),
  };
}

function place(info) {
  return `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

function visibleItems(list) {
  return (list || []).filter((item) => !item.hidden);
}

export function layerProblem(info, plan) {
  if (!info) return "selector matched nothing";
  if (info.invalid) return "invalid selector";
  if (info.missing) {
    const which = info.which === "foreground" ? plan.foreground : plan.background;
    return info.message || `selector matched nothing: ${which}`;
  }
  if (info.tooMany) {
    const which = info.which === "foreground" ? plan.foreground : plan.background;
    return `selector matched ${info.count} elements and the limit is ${LAYER_LIMITS.matchMax}: ${which}`;
  }

  const backgrounds = visibleItems(info.backgrounds);
  const foregrounds = visibleItems(info.foregrounds);
  if (!backgrounds.length) return `found 0 visible elements for ${plan.background}`;
  if (!foregrounds.length) return `found 0 visible elements for ${plan.foreground}`;

  const where = place(info);
  const roots = new Set();
  for (const item of [...backgrounds, ...foregrounds]) {
    if (item.unsupported) return `${item.name} ${item.unsupported}; ${where}`;
    if (!item.svg) return `${item.name} is not in an SVG; ${where}`;
    roots.add(item.svg);
  }
  if (roots.size !== 1) {
    return `matches span ${roots.size} SVG roots and the limit is 1; ${where}`;
  }

  for (const background of backgrounds) {
    for (const foreground of foregrounds) {
      if (background.key && background.key === foreground.key) {
        return `${background.name} is both background and foreground; ${where}`;
      }
      if (background.contains === foreground.key || foreground.contains === background.key) {
        return `${background.name} and ${foreground.name} contain each other; ${where}`;
      }
      if (!(background.index < foreground.index)) {
        return `${background.name} does not precede ${foreground.name}; ${where}`;
      }
    }
  }
  return null;
}

export function probeLayers(input) {
  const background = input && input.background;
  const foreground = input && input.foreground;
  const svgNs = "http://www.w3.org/2000/svg";
  const blocked = {
    defs: true,
    symbol: true,
    clippath: true,
    mask: true,
    pattern: true,
    marker: true,
  };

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

  function isHidden(el) {
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.hidden) return true;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  }

  function nodeKey(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const parent = node.parentElement;
      const index = parent ? [...parent.children].indexOf(node) : 0;
      parts.push(`${String(node.tagName || "node").toLowerCase()}:${index}`);
      node = parent;
    }
    return parts.join("/");
  }

  function svgRoot(el) {
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.namespaceURI === svgNs && String(node.tagName || "").toLowerCase() === "svg") return node;
      node = node.parentElement;
    }
    return null;
  }

  function unsupportedOf(el, svg) {
    if (!el || el.namespaceURI !== svgNs) return "is not an SVG element";
    if (!svg) return "is not in an SVG";
    let node = el;
    while (node && node.nodeType === 1) {
      const tag = String(node.tagName || "").toLowerCase();
      if (blocked[tag]) return `is inside ${tag}`;
      const specified = String(node.style && node.style.zIndex ? node.style.zIndex : node.getAttribute("z-index") || "").trim();
      const zIndex = specified || getComputedStyle(node).zIndex;
      if (zIndex && zIndex !== "auto") return `has z-index ${zIndex}`;
      if (node === svg) break;
      node = node.parentElement;
    }
    return "";
  }

  function paintIndex(svg) {
    const index = new Map();
    let next = 0;
    function walk(node) {
      if (!node || node.nodeType !== 1) return;
      index.set(node, next);
      next += 1;
      for (const child of node.children) walk(child);
    }
    walk(svg);
    return index;
  }

  function collect(query, role) {
    let matches;
    try {
      matches = [...document.querySelectorAll(query)];
    } catch {
      return { invalid: true, which: role, selector: query };
    }
    if (!matches.length) {
      return {
        missing: true,
        which: role,
        selector: query,
        message: `selector matched nothing: ${query}`,
        items: [],
      };
    }
    if (matches.length > 80) {
      return { tooMany: true, which: role, selector: query, count: matches.length, items: [] };
    }
    return { missing: false, items: matches };
  }

  if (typeof background !== "string" || !background.trim()) {
    return { missing: true, which: "background", message: "background is required", backgrounds: [], foregrounds: [] };
  }
  if (typeof foreground !== "string" || !foreground.trim()) {
    return { missing: true, which: "foreground", message: "foreground is required", backgrounds: [], foregrounds: [] };
  }

  const back = collect(background, "background");
  if (back.invalid || back.missing || back.tooMany) return back;
  const front = collect(foreground, "foreground");
  if (front.invalid || front.missing || front.tooMany) {
    return { ...front, backgrounds: [] };
  }

  const indexes = new Map();
  function itemOf(el) {
    const svg = svgRoot(el);
    const hidden = isHidden(el);
    let index = -1;
    if (svg) {
      if (!indexes.has(svg)) indexes.set(svg, paintIndex(svg));
      const mapped = indexes.get(svg).get(el);
      index = Number.isInteger(mapped) ? mapped : -1;
    }
    return {
      key: nodeKey(el),
      name: labelOf(el),
      hidden,
      svg: svg ? nodeKey(svg) : "",
      index,
      unsupported: hidden ? "" : unsupportedOf(el, svg),
      contains: "",
    };
  }

  const backgrounds = back.items.map(itemOf);
  const foregrounds = front.items.map(itemOf);
  for (let i = 0; i < back.items.length; i += 1) {
    for (let j = 0; j < front.items.length; j += 1) {
      const el = back.items[i];
      const otherEl = front.items[j];
      if (el !== otherEl && el.contains(otherEl)) backgrounds[i].contains = foregrounds[j].key;
      if (el !== otherEl && otherEl.contains(el)) foregrounds[j].contains = backgrounds[i].key;
    }
  }

  return {
    missing: false,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    backgrounds,
    foregrounds,
  };
}
