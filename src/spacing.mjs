// Screen-box spacing for visible elements. Selectors only; no page script.

export const SPACING_LIMITS = {
  gapMax: 10000,
  matchMax: 80,
};

function finiteNumber(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${name} must be a finite number`);
  return number;
}

function requireSelector(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

export function spacingPlan(step) {
  const selector = requireSelector(step.selector, "selector");
  const other =
    step.other === undefined || step.other === null || step.other === ""
      ? ""
      : requireSelector(step.other, "other");
  const gap =
    step.gap === undefined || step.gap === null || step.gap === ""
      ? 0
      : finiteNumber(step.gap, "gap");
  if (gap < 0 || gap > SPACING_LIMITS.gapMax) {
    throw new Error(`gap must be a finite number from 0 to ${SPACING_LIMITS.gapMax}`);
  }
  return { selector, other, gap };
}

export function roundPx(value) {
  return Math.round(Number(value) * 100) / 100;
}

export function boxGap(a, b) {
  const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const overlapping = overlapX > 0 && overlapY > 0;
  const dx = Math.max(0, Math.max(a.left - b.right, b.left - a.right));
  const dy = Math.max(0, Math.max(a.top - b.bottom, b.top - a.bottom));
  let gap = 0;
  if (!overlapping) {
    if (dx === 0) gap = dy;
    else if (dy === 0) gap = dx;
    else gap = Math.hypot(dx, dy);
  }
  return {
    overlapping,
    overlapX,
    overlapY,
    gap,
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
  };
}

function boxText(box) {
  return `${roundPx(box.left)},${roundPx(box.top)} ${roundPx(box.width)}x${roundPx(box.height)}`;
}

function place(info) {
  return `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

function visibleItems(list) {
  return (list || []).filter(
    (item) => !item.hidden && !item.failed && item.box && item.box.width >= 1 && item.box.height >= 1,
  );
}

export function spacingProblem(info, plan) {
  if (!info) return "selector matched nothing";
  if (info.invalid) return "invalid selector";
  if (info.missing) return info.message || `selector matched nothing: ${plan.selector}`;
  if (info.tooMany) {
    const which = info.which === "other" ? plan.other || "other" : plan.selector;
    return `selector matched ${info.count} elements and the limit is ${SPACING_LIMITS.matchMax}: ${which}`;
  }
  const left = visibleItems(info.items);
  const right = plan.other ? visibleItems(info.others) : left;
  if (plan.other) {
    if (!left.length) return `found 0 visible elements for ${plan.selector}`;
    if (!right.length) return `found 0 visible elements for ${plan.other}`;
  } else if (left.length < 2) {
    return `found ${left.length} visible elements`;
  }

  const pairs = [];
  if (plan.other) {
    for (const a of left) {
      for (const b of right) {
        if (a.key && a.key === b.key) continue;
        pairs.push([a, b]);
      }
    }
    if (!pairs.length) return "found no distinct pairs";
  } else {
    for (let i = 0; i < left.length; i += 1) {
      for (let j = i + 1; j < left.length; j += 1) pairs.push([left[i], left[j]]);
    }
  }

  const where = place(info);
  const needed = roundPx(plan.gap);
  for (const [a, b] of pairs) {
    const measured = boxGap(a.box, b.box);
    if (measured.overlapping) {
      const width = roundPx(measured.overlapX);
      const height = roundPx(measured.overlapY);
      return `${a.name} and ${b.name} overlap by ${width}x${height} at ${roundPx(measured.left)},${roundPx(measured.top)} (rendered ${boxText(a.box)} and ${boxText(b.box)}; gap ${needed}px; ${where})`;
    }
    const gap = roundPx(measured.gap);
    if (gap < needed) {
      return `${a.name} and ${b.name} gap is ${gap}px and needs ${needed}px (rendered ${boxText(a.box)} and ${boxText(b.box)}; ${where})`;
    }
  }
  return null;
}

export function probeSpacing(input) {
  const selector = input && input.selector;
  const other = input && input.other;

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

  function boxOf(left, top, right, bottom) {
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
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

  function renderedBox(el) {
    const tag = String(el.tagName || "").toLowerCase();
    const svgNode = el.namespaceURI === "http://www.w3.org/2000/svg";
    if (
      svgNode &&
      tag !== "svg" &&
      typeof el.getBBox === "function" &&
      typeof el.getScreenCTM === "function"
    ) {
      const local = el.getBBox();
      const ctm = el.getScreenCTM();
      if (local && ctm) {
        const corners = [
          [local.x, local.y],
          [local.x + local.width, local.y],
          [local.x, local.y + local.height],
          [local.x + local.width, local.y + local.height],
        ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(ctm));
        const xs = corners.map((point) => point.x);
        const ys = corners.map((point) => point.y);
        return boxOf(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
      }
    }
    const raw = el.getBoundingClientRect();
    return boxOf(raw.left, raw.top, raw.right, raw.bottom);
  }

  function collect(query) {
    let matches;
    try {
      matches = [...document.querySelectorAll(query)];
    } catch {
      return { invalid: true, selector: query };
    }
    if (!matches.length) {
      return { missing: true, selector: query, message: `selector matched nothing: ${query}`, items: [] };
    }
    if (matches.length > 80) {
      return { tooMany: true, selector: query, count: matches.length, items: [] };
    }
    const items = [];
    for (const el of matches) {
      const hidden = isHidden(el);
      let box = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      let failed = "";
      if (!hidden) {
        try {
          box = renderedBox(el);
        } catch (error) {
          failed = error instanceof Error ? error.message : String(error);
        }
      }
      items.push({
        key: nodeKey(el),
        name: labelOf(el),
        hidden,
        failed,
        box,
      });
    }
    return { missing: false, selector: query, count: matches.length, items };
  }

  if (typeof selector !== "string" || !selector.trim()) {
    return { missing: true, message: "selector is required", items: [] };
  }
  const primary = collect(selector);
  if (primary.invalid || primary.missing || primary.tooMany) return primary;
  const result = {
    missing: false,
    count: primary.count,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    items: primary.items,
    others: [],
  };
  if (typeof other === "string" && other.trim()) {
    const secondary = collect(other);
    if (secondary.invalid) return { invalid: true, which: "other", selector: other };
    if (secondary.missing) {
      return {
        missing: true,
        which: "other",
        selector: other,
        message: `selector matched nothing: ${other}`,
        items: primary.items,
      };
    }
    if (secondary.tooMany) {
      return { tooMany: true, which: "other", selector: other, count: secondary.count, items: primary.items };
    }
    result.others = secondary.items;
  }
  return result;
}
