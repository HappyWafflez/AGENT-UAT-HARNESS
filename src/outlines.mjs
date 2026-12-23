// Painted SVG outline clearance. Selectors only; no page script.

export const OUTLINE_LIMITS = {
  gapMax: 10000,
  matchMax: 80,
  sampleCount: 48,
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

export function outlinePlan(step) {
  const selector = requireSelector(step.selector, "selector");
  const other =
    step.other === undefined || step.other === null || step.other === ""
      ? ""
      : requireSelector(step.other, "other");
  const gap =
    step.gap === undefined || step.gap === null || step.gap === ""
      ? 0
      : finiteNumber(step.gap, "gap");
  if (gap < 0 || gap > OUTLINE_LIMITS.gapMax) {
    throw new Error(`gap must be a finite number from 0 to ${OUTLINE_LIMITS.gapMax}`);
  }
  return { selector, other, gap };
}

export function roundPx(value) {
  return Math.round(Number(value) * 100) / 100;
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointSegmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function orient(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a, b, p) {
  return (
    p.x >= Math.min(a.x, b.x) - 1e-9 &&
    p.x <= Math.max(a.x, b.x) + 1e-9 &&
    p.y >= Math.min(a.y, b.y) - 1e-9 &&
    p.y <= Math.max(a.y, b.y) + 1e-9
  );
}

function segmentsIntersect(a, b, c, d) {
  const d1 = orient(a, b, c);
  const d2 = orient(a, b, d);
  const d3 = orient(c, d, a);
  const d4 = orient(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (Math.abs(d1) <= 1e-9 && onSegment(a, b, c)) return true;
  if (Math.abs(d2) <= 1e-9 && onSegment(a, b, d)) return true;
  if (Math.abs(d3) <= 1e-9 && onSegment(c, d, a)) return true;
  if (Math.abs(d4) <= 1e-9 && onSegment(c, d, b)) return true;
  return false;
}

function segmentsDistance(a, b, c, d) {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
}

function pointInPolygon(point, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    const crosses = a.y > point.y !== b.y > point.y;
    if (crosses && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polygonEdges(points, closed) {
  const edges = [];
  for (let i = 0; i < points.length - 1; i += 1) edges.push([points[i], points[i + 1]]);
  if (closed && points.length > 2) edges.push([points[points.length - 1], points[0]]);
  return edges;
}

function pointPolygonDistance(point, points, closed) {
  if (closed && pointInPolygon(point, points)) return 0;
  let best = Infinity;
  for (const [a, b] of polygonEdges(points, closed)) {
    best = Math.min(best, pointSegmentDistance(point, a, b));
  }
  return best;
}

function segmentPolygonDistance(a, b, points, closed) {
  if (closed && (pointInPolygon(a, points) || pointInPolygon(b, points))) return 0;
  let best = Infinity;
  for (const [c, d] of polygonEdges(points, closed)) {
    best = Math.min(best, segmentsDistance(a, b, c, d));
  }
  return best;
}

function polygonsDistance(left, leftClosed, right, rightClosed) {
  if (leftClosed && left.some((point) => pointInPolygon(point, right))) return 0;
  if (rightClosed && right.some((point) => pointInPolygon(point, left))) return 0;
  let best = Infinity;
  for (const [a, b] of polygonEdges(left, leftClosed)) {
    best = Math.min(best, segmentPolygonDistance(a, b, right, rightClosed));
  }
  return best;
}

function circlePolygonDistance(circle, points, closed) {
  const center = { x: circle.cx, y: circle.cy };
  const toEdge = pointPolygonDistance(center, points, closed);
  if (closed && pointInPolygon(center, points)) return 0;
  if (points.some((point) => dist(point, center) <= circle.r)) return 0;
  for (const [a, b] of polygonEdges(points, closed)) {
    if (pointSegmentDistance(center, a, b) <= circle.r) return 0;
  }
  return Math.max(0, toEdge - circle.r);
}

function circleSegmentDistance(circle, a, b) {
  return Math.max(0, pointSegmentDistance({ x: circle.cx, y: circle.cy }, a, b) - circle.r);
}

function shapeDistance(a, b) {
  if (a.kind === "circle" && b.kind === "circle") {
    return Math.max(0, dist({ x: a.cx, y: a.cy }, { x: b.cx, y: b.cy }) - a.r - b.r);
  }
  if (a.kind === "circle" && b.kind === "segment") return circleSegmentDistance(a, { x: b.x1, y: b.y1 }, { x: b.x2, y: b.y2 });
  if (a.kind === "segment" && b.kind === "circle") return circleSegmentDistance(b, { x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 });
  if (a.kind === "circle" && (b.kind === "polygon" || b.kind === "box")) {
    return circlePolygonDistance(a, b.points, true);
  }
  if ((a.kind === "polygon" || a.kind === "box") && b.kind === "circle") {
    return circlePolygonDistance(b, a.points, true);
  }
  if (a.kind === "segment" && b.kind === "segment") {
    return segmentsDistance({ x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }, { x: b.x1, y: b.y1 }, { x: b.x2, y: b.y2 });
  }
  if (a.kind === "segment" && (b.kind === "polygon" || b.kind === "box" || b.kind === "polyline")) {
    return segmentPolygonDistance({ x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }, b.points, b.kind !== "polyline");
  }
  if ((a.kind === "polygon" || a.kind === "box" || a.kind === "polyline") && b.kind === "segment") {
    return segmentPolygonDistance({ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y2 }, a.points, a.kind !== "polyline");
  }
  if (a.kind === "segments" || b.kind === "segments") {
    const left = a.kind === "segments" ? a.segments : [a];
    const right = b.kind === "segments" ? b.segments : [b];
    let best = Infinity;
    for (const one of left) {
      for (const two of right) best = Math.min(best, shapeDistance(one, two));
    }
    return best;
  }
  const leftClosed = a.kind !== "polyline";
  const rightClosed = b.kind !== "polyline";
  return polygonsDistance(a.points, leftClosed, b.points, rightClosed);
}

export function paintedGap(a, b) {
  if (a.kind === "segments" || b.kind === "segments") {
    const left = a.kind === "segments" ? a.segments : [a];
    const right = b.kind === "segments" ? b.segments : [b];
    let best = null;
    for (const one of left) {
      for (const two of right) {
        const measured = paintedGap(one, two);
        if (!best || measured.painted < best.painted) best = measured;
      }
    }
    return best || { geometry: 0, painted: 0, overlapping: false, gap: 0 };
  }
  const geometry = shapeDistance(a, b);
  const painted = geometry - (Number(a.stroke) || 0) / 2 - (Number(b.stroke) || 0) / 2;
  return {
    geometry,
    painted,
    overlapping: painted < 0,
    gap: painted < 0 ? 0 : painted,
  };
}

function place(info) {
  return `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

function visibleItems(list) {
  const items = [];
  for (const item of list || []) {
    if (item.hidden || item.failed || !item.kind) continue;
    if (item.kind === "segments" && Array.isArray(item.segments) && item.segments.length) {
      item.segments.forEach((part, index) => {
        items.push({
          ...part,
          key: `${item.key}/${index}`,
          name: `${item.name} part ${index}`,
          hidden: false,
          failed: "",
        });
      });
      continue;
    }
    items.push(item);
  }
  return items;
}

export function outlineProblem(info, plan) {
  if (!info) return "selector matched nothing";
  if (info.invalid) return "invalid selector";
  if (info.missing) return info.message || `selector matched nothing: ${plan.selector}`;
  if (info.tooMany) {
    const which = info.which === "other" ? plan.other || "other" : plan.selector;
    return `selector matched ${info.count} elements and the limit is ${OUTLINE_LIMITS.matchMax}: ${which}`;
  }
  const failed = [...(info.items || []), ...(info.others || [])].find((item) => item.failed);
  if (failed) return `${failed.name} ${failed.failed}`;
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
    const measured = paintedGap(a, b);
    if (measured.overlapping) {
      return `${a.name} and ${b.name} painted outlines overlap by ${roundPx(-measured.painted)}px (stroke ${roundPx(a.stroke)}px and ${roundPx(b.stroke)}px; gap ${needed}px; ${where})`;
    }
    const gap = roundPx(measured.gap);
    if (gap < needed) {
      return `${a.name} and ${b.name} painted gap is ${gap}px and needs ${needed}px (stroke ${roundPx(a.stroke)}px and ${roundPx(b.stroke)}px; ${where})`;
    }
  }
  return null;
}

export function probeOutlines(input) {
  const selector = input && input.selector;
  const other = input && input.other;
  const sampleCount = 48;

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

  function mapPoint(el, x, y) {
    const ctm = typeof el.getScreenCTM === "function" ? el.getScreenCTM() : null;
    if (!ctm) return null;
    const point = new DOMPoint(x, y).matrixTransform(ctm);
    return { x: point.x, y: point.y };
  }

  function axisScale(el) {
    const ctm = typeof el.getScreenCTM === "function" ? el.getScreenCTM() : null;
    if (!ctm) return null;
    return {
      sx: Math.hypot(ctm.a, ctm.b),
      sy: Math.hypot(ctm.c, ctm.d),
    };
  }

  function strokePx(el) {
    const style = getComputedStyle(el);
    if (!style.stroke || style.stroke === "none") return 0;
    const width = Number.parseFloat(style.strokeWidth);
    if (!Number.isFinite(width) || width <= 0) return 0;
    if (style.vectorEffect === "non-scaling-stroke") return width;
    const scale = axisScale(el);
    if (!scale) return width;
    return width * Math.max(scale.sx, scale.sy);
  }

  function boxPoints(box) {
    return [
      { x: box.left, y: box.top },
      { x: box.right, y: box.top },
      { x: box.right, y: box.bottom },
      { x: box.left, y: box.bottom },
    ];
  }

  function sampleEllipse(el, cx, cy, rx, ry) {
    const points = [];
    for (let i = 0; i < sampleCount; i += 1) {
      const angle = (Math.PI * 2 * i) / sampleCount;
      const point = mapPoint(el, cx + rx * Math.cos(angle), cy + ry * Math.sin(angle));
      if (!point) return null;
      points.push(point);
    }
    return points;
  }

  function outlineOf(el) {
    const tag = String(el.tagName || "").toLowerCase();
    const svgNode = el.namespaceURI === "http://www.w3.org/2000/svg";
    const stroke = svgNode ? strokePx(el) : 0;
    if (!svgNode || tag === "svg") {
      const raw = el.getBoundingClientRect();
      return {
        kind: "box",
        stroke: 0,
        points: boxPoints(raw),
      };
    }
    if (tag === "circle") {
      const scale = axisScale(el);
      const center = mapPoint(el, el.cx.baseVal.value, el.cy.baseVal.value);
      if (!scale || !center) return { failed: "has no screen transform" };
      if (Math.abs(scale.sx - scale.sy) <= 0.01) {
        return { kind: "circle", stroke, cx: center.x, cy: center.y, r: el.r.baseVal.value * scale.sx };
      }
      const points = sampleEllipse(el, el.cx.baseVal.value, el.cy.baseVal.value, el.r.baseVal.value, el.r.baseVal.value);
      if (!points) return { failed: "has no screen transform" };
      return { kind: "polygon", stroke, points };
    }
    if (tag === "ellipse") {
      const points = sampleEllipse(el, el.cx.baseVal.value, el.cy.baseVal.value, el.rx.baseVal.value, el.ry.baseVal.value);
      if (!points) return { failed: "has no screen transform" };
      return { kind: "polygon", stroke, points };
    }
    if (tag === "rect") {
      const x = el.x.baseVal.value;
      const y = el.y.baseVal.value;
      const width = el.width.baseVal.value;
      const height = el.height.baseVal.value;
      if (!(width > 0) || !(height > 0)) return { failed: "has no outline measurement" };
      const points = [
        mapPoint(el, x, y),
        mapPoint(el, x + width, y),
        mapPoint(el, x + width, y + height),
        mapPoint(el, x, y + height),
      ];
      if (points.some((point) => !point)) return { failed: "has no screen transform" };
      let rx = Number(el.rx && el.rx.baseVal ? el.rx.baseVal.value : 0);
      let ry = Number(el.ry && el.ry.baseVal ? el.ry.baseVal.value : 0);
      if (!Number.isFinite(rx) || rx < 0) rx = 0;
      if (!Number.isFinite(ry) || ry < 0) ry = 0;
      if (rx > 0 && ry === 0) ry = rx;
      if (ry > 0 && rx === 0) rx = ry;
      rx = Math.min(rx, width / 2);
      ry = Math.min(ry, height / 2);
      const samples = [];
      const add = (px, py) => {
        const mapped = mapPoint(el, px, py);
        if (!mapped) return false;
        samples.push(mapped);
        return true;
      };
      if (rx <= 0 || ry <= 0) {
        samples.push(...points);
      } else {
        const corners = [
          { cx: x + width - rx, cy: y + ry, start: -Math.PI / 2, end: 0 },
          { cx: x + width - rx, cy: y + height - ry, start: 0, end: Math.PI / 2 },
          { cx: x + rx, cy: y + height - ry, start: Math.PI / 2, end: Math.PI },
          { cx: x + rx, cy: y + ry, start: Math.PI, end: (Math.PI * 3) / 2 },
        ];
        for (const corner of corners) {
          for (let i = 0; i <= 8; i += 1) {
            const angle = corner.start + ((corner.end - corner.start) * i) / 8;
            if (!add(corner.cx + rx * Math.cos(angle), corner.cy + ry * Math.sin(angle))) {
              return { failed: "has no screen transform" };
            }
          }
        }
      }
      return { kind: "polygon", stroke, points, samples, rx, ry };
    }
    if (tag === "polygon" || tag === "polyline") {
      const points = [];
      for (let index = 0; index < el.points.numberOfItems; index += 1) {
        const point = el.points.getItem(index);
        const mapped = mapPoint(el, point.x, point.y);
        if (!mapped) return { failed: "has no screen transform" };
        points.push(mapped);
      }
      if (points.length < 2) return { failed: "has too few points" };
      return { kind: tag === "polygon" ? "polygon" : "polyline", stroke, points };
    }
    if (tag === "line") {
      const a = mapPoint(el, el.x1.baseVal.value, el.y1.baseVal.value);
      const b = mapPoint(el, el.x2.baseVal.value, el.y2.baseVal.value);
      if (!a || !b) return { failed: "has no screen transform" };
      return { kind: "segment", stroke, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    }
    if (tag === "text") {
      const local = typeof el.getBBox === "function" ? el.getBBox() : null;
      if (!local) return { failed: "has no outline measurement" };
      const points = [
        mapPoint(el, local.x, local.y),
        mapPoint(el, local.x + local.width, local.y),
        mapPoint(el, local.x + local.width, local.y + local.height),
        mapPoint(el, local.x, local.y + local.height),
      ];
      if (points.some((point) => !point)) return { failed: "has no screen transform" };
      return { kind: "box", stroke, points };
    }
    if (tag === "g") {
      const parts = [];
      for (const child of el.querySelectorAll("circle, ellipse, rect, polygon, polyline, line, text")) {
        if (isHidden(child)) continue;
        const measured = outlineOf(child);
        if (measured.failed) return measured;
        parts.push({ ...measured, stroke: measured.stroke });
      }
      if (!parts.length) return { failed: "has no outline measurement" };
      return { kind: "segments", stroke: 0, segments: parts };
    }
    return { failed: "has no outline measurement" };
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
      let failed = "";
      let shape = {};
      if (!hidden) {
        try {
          shape = outlineOf(el);
          failed = shape.failed || "";
        } catch (error) {
          failed = error instanceof Error ? error.message : String(error);
        }
      }
      items.push({
        key: nodeKey(el),
        name: labelOf(el),
        tag: String(el.tagName || "").toLowerCase(),
        fill: hidden ? "" : String(getComputedStyle(el).fill || ""),
        hidden,
        failed,
        ...shape,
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
