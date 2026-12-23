// Circle-in-polygon inset. Selectors only; no page script.

import { OUTLINE_LIMITS, roundPx } from "./outlines.mjs";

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

export function insidePlan(step) {
  const selector = requireSelector(step.selector, "selector");
  const polygon = requireSelector(step.polygon, "polygon");
  const inset =
    step.inset === undefined || step.inset === null || step.inset === ""
      ? 0
      : finiteNumber(step.inset, "inset");
  if (inset < 0 || inset > OUTLINE_LIMITS.gapMax) {
    throw new Error(`inset must be a finite number from 0 to ${OUTLINE_LIMITS.gapMax}`);
  }
  return { selector, polygon, other: polygon, inset };
}

function pointSegmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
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

function edgeDistance(point, points) {
  let best = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    best = Math.min(best, pointSegmentDistance(point, a, b));
  }
  return best;
}

function place(info) {
  return `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

function visibleItems(list) {
  return (list || []).filter((item) => !item.hidden && !item.failed && item.kind);
}

function circleParts(item) {
  if (item.tag && item.tag !== "circle" && item.tag !== "g") return [];
  if (item.kind === "circle") {
    return [{ cx: item.cx, cy: item.cy, r: item.r, stroke: item.stroke, samples: null }];
  }
  if (item.tag === "circle" && item.kind === "polygon" && Array.isArray(item.points) && item.points.length >= 8) {
    return [{ samples: item.points, stroke: item.stroke }];
  }
  return [];
}

export function circleInset(circle, polygon) {
  const circleStroke = (Number(circle.stroke) || 0) / 2;
  const polygonStroke = (Number(polygon.stroke) || 0) / 2;
  if (circle.samples) {
    let best = Infinity;
    for (const point of circle.samples) {
      if (!pointInPolygon(point, polygon.points)) {
        return { inside: false, inset: -edgeDistance(point, polygon.points) - circleStroke - polygonStroke };
      }
      best = Math.min(best, edgeDistance(point, polygon.points));
    }
    const inset = best - circleStroke - polygonStroke;
    return { inside: inset >= 0, inset };
  }
  const center = { x: circle.cx, y: circle.cy };
  const edge = edgeDistance(center, polygon.points);
  if (!pointInPolygon(center, polygon.points)) {
    return { inside: false, inset: -(edge + circle.r + circleStroke + polygonStroke) };
  }
  const inset = edge - circle.r - circleStroke - polygonStroke;
  return { inside: inset >= 0, inset };
}

export function insideProblem(info, plan) {
  if (!info) return "selector matched nothing";
  if (info.invalid) return "invalid selector";
  if (info.missing) return info.message || `selector matched nothing: ${plan.selector}`;
  if (info.tooMany) {
    const which = info.which === "other" ? plan.polygon : plan.selector;
    return `selector matched ${info.count} elements and the limit is ${OUTLINE_LIMITS.matchMax}: ${which}`;
  }
  const failed = [...(info.items || []), ...(info.others || [])].find((item) => item.failed);
  if (failed) return `${failed.name} ${failed.failed}`;

  const circles = visibleItems(info.items);
  const polygons = visibleItems(info.others);
  if (!circles.length) return `found 0 visible elements for ${plan.selector}`;
  if (!polygons.length) return `found 0 visible elements for ${plan.polygon}`;

  for (const circle of circles) {
    if (!circleParts(circle).length) return `${circle.name} is not a circle`;
  }
  for (const polygon of polygons) {
    if (polygon.kind !== "polygon" || !Array.isArray(polygon.points) || polygon.points.length < 3) {
      return `${polygon.name} is not a filled polygon`;
    }
    if (polygon.fill === "none" || polygon.fill === "transparent") {
      return `${polygon.name} is not a filled polygon`;
    }
  }

  const where = place(info);
  const needed = roundPx(plan.inset);
  for (const circle of circles) {
    const parts = circleParts(circle);
    let best = null;
    let bestPolygon = null;
    for (const part of parts) {
      for (const polygon of polygons) {
        const measured = circleInset(part, polygon);
        if (!best || measured.inset > best.inset) {
          best = measured;
          bestPolygon = polygon;
        }
      }
    }
    if (!best || !best.inside) {
      return `${circle.name} is outside ${bestPolygon ? bestPolygon.name : plan.polygon} (painted inset ${roundPx(best ? best.inset : 0)}px; ${where})`;
    }
    if (roundPx(best.inset) < needed) {
      return `${circle.name} inset is ${roundPx(best.inset)}px and needs ${needed}px inside ${bestPolygon.name} (stroke ${roundPx(circle.stroke)}px and ${roundPx(bestPolygon.stroke)}px; ${where})`;
    }
  }
  return null;
}
