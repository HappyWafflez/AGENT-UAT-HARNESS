// Straight SVG connector clearance. Selectors only; no page script.

export const CONNECTOR_LIMITS = {
  gapMax: 10000,
  matchMax: 80,
  segmentMax: 240,
  endpointEps: 0.75,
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

export function connectorPlan(step) {
  const selector = requireSelector(step.selector, "selector");
  const labels = requireSelector(step.labels, "labels");
  const gap =
    step.gap === undefined || step.gap === null || step.gap === ""
      ? 0
      : finiteNumber(step.gap, "gap");
  if (gap < 0 || gap > CONNECTOR_LIMITS.gapMax) {
    throw new Error(`gap must be a finite number from 0 to ${CONNECTOR_LIMITS.gapMax}`);
  }
  let crossings = false;
  if (step.crossings === true) crossings = true;
  else if (step.crossings === false || step.crossings === undefined || step.crossings === null || step.crossings === "") {
    crossings = false;
  } else {
    throw new Error("crossings must be true or omitted");
  }
  return { selector, labels, gap, crossings };
}

export function roundPx(value) {
  return Math.round(Number(value) * 100) / 100;
}

function near(a, b, eps = CONNECTOR_LIMITS.endpointEps) {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(ax, ay, bx, by, px, py, eps = CONNECTOR_LIMITS.endpointEps) {
  return (
    px >= Math.min(ax, bx) - eps &&
    px <= Math.max(ax, bx) + eps &&
    py >= Math.min(ay, by) - eps &&
    py <= Math.max(ay, by) + eps
  );
}

export function segmentIntersection(a, b, eps = CONNECTOR_LIMITS.endpointEps) {
  const d1 = orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d2 = orient(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const d3 = orient(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d4 = orient(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const crosses =
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
  if (crosses) {
    const denom = (a.x1 - a.x2) * (b.y1 - b.y2) - (a.y1 - a.y2) * (b.x1 - b.x2);
    if (Math.abs(denom) < 1e-9) return null;
    const t = ((a.x1 - b.x1) * (b.y1 - b.y2) - (a.y1 - b.y1) * (b.x1 - b.x2)) / denom;
    return { x: a.x1 + t * (a.x2 - a.x1), y: a.y1 + t * (a.y2 - a.y1), shared: false };
  }

  const hits = [];
  const consider = (px, py, onA, onB) => {
    if (onA && onB) hits.push({ x: px, y: py });
  };
  consider(a.x1, a.y1, true, onSegment(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1, eps) && Math.abs(orient(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1)) <= eps);
  consider(a.x2, a.y2, true, onSegment(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2, eps) && Math.abs(orient(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2)) <= eps);
  consider(b.x1, b.y1, onSegment(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, eps) && Math.abs(orient(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1)) <= eps, true);
  consider(b.x2, b.y2, onSegment(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2, eps) && Math.abs(orient(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2)) <= eps, true);
  if (!hits.length) return null;

  const unique = [];
  for (const hit of hits) {
    if (!unique.some((item) => near(item, hit, eps))) unique.push(hit);
  }
  if (unique.length === 1) {
    const point = unique[0];
    const shared =
      (near(point, { x: a.x1, y: a.y1 }, eps) || near(point, { x: a.x2, y: a.y2 }, eps)) &&
      (near(point, { x: b.x1, y: b.y1 }, eps) || near(point, { x: b.x2, y: b.y2 }, eps));
    return { x: point.x, y: point.y, shared };
  }
  return { x: unique[0].x, y: unique[0].y, shared: false, overlap: true };
}

function pointBoxDistance(px, py, box) {
  const dx = px < box.left ? box.left - px : px > box.right ? px - box.right : 0;
  const dy = py < box.top ? box.top - py : py > box.bottom ? py - box.bottom : 0;
  return Math.hypot(dx, dy);
}

function pointSegmentDistance(px, py, seg) {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - seg.x1) * dx + (py - seg.y1) * dy) / len2)) : 0;
  return Math.hypot(px - (seg.x1 + t * dx), py - (seg.y1 + t * dy));
}

function segmentsDistance(a, b) {
  if (segmentIntersection(a, b)) return 0;
  return Math.min(
    pointSegmentDistance(a.x1, a.y1, b),
    pointSegmentDistance(a.x2, a.y2, b),
    pointSegmentDistance(b.x1, b.y1, a),
    pointSegmentDistance(b.x2, b.y2, a),
  );
}

export function segmentBoxDistance(seg, box) {
  const edges = [
    { x1: box.left, y1: box.top, x2: box.right, y2: box.top },
    { x1: box.right, y1: box.top, x2: box.right, y2: box.bottom },
    { x1: box.right, y1: box.bottom, x2: box.left, y2: box.bottom },
    { x1: box.left, y1: box.bottom, x2: box.left, y2: box.top },
  ];
  if (
    pointBoxDistance(seg.x1, seg.y1, box) === 0 ||
    pointBoxDistance(seg.x2, seg.y2, box) === 0 ||
    edges.some((edge) => segmentIntersection(seg, edge))
  ) {
    return 0;
  }
  return Math.min(
    pointBoxDistance(seg.x1, seg.y1, box),
    pointBoxDistance(seg.x2, seg.y2, box),
    ...edges.map((edge) => segmentsDistance(seg, edge)),
  );
}

export function boxesOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function segmentBounds(seg) {
  const left = Math.min(seg.x1, seg.x2);
  const right = Math.max(seg.x1, seg.x2);
  const top = Math.min(seg.y1, seg.y2);
  const bottom = Math.max(seg.y1, seg.y2);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function boxText(box) {
  return `${roundPx(box.left)},${roundPx(box.top)} ${roundPx(box.width)}x${roundPx(box.height)}`;
}

function segText(seg) {
  return `${roundPx(seg.x1)},${roundPx(seg.y1)} ${roundPx(seg.x2)},${roundPx(seg.y2)}`;
}

function place(info) {
  return `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

function visibleLabels(list) {
  return (list || []).filter(
    (item) => !item.hidden && !item.failed && item.box && item.box.width >= 1 && item.box.height >= 1,
  );
}

function visibleConnectors(list) {
  return (list || []).filter((item) => !item.hidden && !item.failed && item.segments && item.segments.length);
}

export function connectorProblem(info, plan) {
  if (!info) return "selector matched nothing";
  if (info.invalid) return "invalid selector";
  if (info.missing) return info.message || `selector matched nothing: ${plan.selector}`;
  if (info.tooMany) {
    const which = info.which === "labels" ? plan.labels : plan.selector;
    return `selector matched ${info.count} elements and the limit is ${CONNECTOR_LIMITS.matchMax}: ${which}`;
  }
  if (info.tooManySegments) {
    return `found ${info.segmentCount} connector segments and the limit is ${CONNECTOR_LIMITS.segmentMax}`;
  }
  const connectors = visibleConnectors(info.connectors);
  const labels = visibleLabels(info.labels);
  if (!connectors.length) return `found 0 visible connectors for ${plan.selector}`;
  if (!labels.length) return `found 0 visible labels for ${plan.labels}`;

  const where = place(info);
  const needed = roundPx(plan.gap);
  for (const connector of connectors) {
    for (const seg of connector.segments) {
      for (const label of labels) {
        const distance = segmentBoxDistance(seg, label.box);
        const hit = needed === 0 ? distance === 0 : distance < needed;
        if (hit) {
          if (distance === 0) {
            return `${connector.name} segment ${seg.index} passes through ${label.name} (segment ${segText(seg)}; label ${boxText(label.box)}; ${where})`;
          }
          return `${connector.name} segment ${seg.index} is ${roundPx(distance)}px from ${label.name} and needs ${needed}px (segment ${segText(seg)}; label ${boxText(label.box)}; ${where})`;
        }
      }
    }
  }

  if (plan.crossings) {
    for (let i = 0; i < connectors.length; i += 1) {
      for (let j = i + 1; j < connectors.length; j += 1) {
        const a = connectors[i];
        const b = connectors[j];
        for (const left of a.segments) {
          for (const right of b.segments) {
            const hit = segmentIntersection(left, right);
            if (hit && !hit.shared) {
              return `${a.name} segment ${left.index} crosses ${b.name} segment ${right.index} at ${roundPx(hit.x)},${roundPx(hit.y)} (segments ${segText(left)} and ${segText(right)}; ${where})`;
            }
          }
        }
      }
    }
  }
  return null;
}

export function probeConnectors(input) {
  const selector = input && input.selector;
  const labels = input && input.labels;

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
    return { left, top, right, bottom, width: right - left, height: bottom - top };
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

  function mapPoint(el, x, y) {
    const ctm = typeof el.getScreenCTM === "function" ? el.getScreenCTM() : null;
    if (!ctm) return null;
    const point = new DOMPoint(x, y).matrixTransform(ctm);
    return { x: point.x, y: point.y };
  }

  function connectorNodes(root) {
    const tag = String(root.tagName || "").toLowerCase();
    if (tag === "line" || tag === "polyline") return [root];
    return [...root.querySelectorAll("line, polyline")];
  }

  function segmentsOf(el) {
    const tag = String(el.tagName || "").toLowerCase();
    const points = [];
    if (tag === "line") {
      points.push(
        mapPoint(el, el.x1.baseVal.value, el.y1.baseVal.value),
        mapPoint(el, el.x2.baseVal.value, el.y2.baseVal.value),
      );
    } else if (tag === "polyline") {
      const list = el.points;
      for (let index = 0; index < list.numberOfItems; index += 1) {
        const point = list.getItem(index);
        points.push(mapPoint(el, point.x, point.y));
      }
    }
    if (points.some((point) => !point)) return { failed: "connector has no screen transform", segments: [] };
    const segments = [];
    for (let index = 0; index < points.length - 1; index += 1) {
      segments.push({
        index,
        x1: points[index].x,
        y1: points[index].y,
        x2: points[index + 1].x,
        y2: points[index + 1].y,
      });
    }
    return { failed: "", segments };
  }

  function collect(query) {
    let matches;
    try {
      matches = [...document.querySelectorAll(query)];
    } catch {
      return { invalid: true, selector: query };
    }
    if (!matches.length) {
      return { missing: true, selector: query, message: `selector matched nothing: ${query}` };
    }
    if (matches.length > 80) {
      return { tooMany: true, selector: query, count: matches.length };
    }
    return { missing: false, matches };
  }

  if (typeof selector !== "string" || !selector.trim()) {
    return { missing: true, message: "selector is required" };
  }
  if (typeof labels !== "string" || !labels.trim()) {
    return { missing: true, which: "labels", message: "labels is required" };
  }

  const primary = collect(selector);
  if (primary.invalid || primary.missing || primary.tooMany) return primary;
  const labelQuery = collect(labels);
  if (labelQuery.invalid) return { invalid: true, which: "labels", selector: labels };
  if (labelQuery.missing) {
    return { missing: true, which: "labels", selector: labels, message: `selector matched nothing: ${labels}` };
  }
  if (labelQuery.tooMany) {
    return { tooMany: true, which: "labels", selector: labels, count: labelQuery.count };
  }

  const connectors = [];
  const seen = new Set();
  let segmentCount = 0;
  for (const match of primary.matches) {
    for (const el of connectorNodes(match)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const hidden = isHidden(el);
      let failed = "";
      let segments = [];
      if (!hidden) {
        try {
          const measured = segmentsOf(el);
          failed = measured.failed;
          segments = measured.segments;
        } catch (error) {
          failed = error instanceof Error ? error.message : String(error);
        }
      }
      segmentCount += segments.length;
      connectors.push({
        name: labelOf(el),
        hidden,
        failed,
        segments,
      });
    }
  }
  if (segmentCount > 240) {
    return { tooManySegments: true, segmentCount };
  }

  const labelItems = [];
  for (const el of labelQuery.matches) {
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
    labelItems.push({
      name: labelOf(el),
      hidden,
      failed,
      box,
    });
  }

  return {
    missing: false,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    connectors,
    labels: labelItems,
  };
}
