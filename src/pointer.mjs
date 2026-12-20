const MAX_MOVES = 32;
const MAX_DELTA = 4000;
const DEFAULT_STEPS = 8;

function finiteNumber(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${name} must be a finite number`);
  return number;
}

function fraction(value, name) {
  const number = finiteNumber(value, name);
  if (number < 0 || number > 1) throw new Error(`${name} must be a fraction from 0 to 1`);
  return number;
}

function delta(value, name) {
  const number = finiteNumber(value, name);
  if (Math.abs(number) > MAX_DELTA) {
    throw new Error(`${name} must be a pixel delta from -${MAX_DELTA} to ${MAX_DELTA}`);
  }
  return number;
}

function relativePoint(spec, name, fallback) {
  if (spec == null) return fallback;
  if (typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(`${name} must be an object with x and y`);
  }
  return {
    x: fraction(spec.x, `${name}.x`),
    y: fraction(spec.y, `${name}.y`),
  };
}

function moveSpec(spec, index) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(`moves[${index}] must be an object`);
  }
  const relative = spec.x != null || spec.y != null;
  const shifted = spec.dx != null || spec.dy != null;
  if (relative && shifted) {
    throw new Error(`moves[${index}] uses relative coordinates or deltas, not both`);
  }
  if (relative) {
    return { kind: "to", x: fraction(spec.x, `moves[${index}].x`), y: fraction(spec.y, `moves[${index}].y`) };
  }
  if (shifted) {
    return { kind: "by", dx: delta(spec.dx, `moves[${index}].dx`), dy: delta(spec.dy, `moves[${index}].dy`) };
  }
  throw new Error(`moves[${index}] needs x and y, or dx and dy`);
}

export function stepCount(value) {
  if (value == null) return DEFAULT_STEPS;
  const steps = Number(value);
  if (!Number.isInteger(steps) || steps < 1 || steps > 20) {
    throw new Error("steps must be an integer from 1 to 20");
  }
  return steps;
}

export function dragPlan(step) {
  const from = relativePoint(step.from, "from", { x: 0.5, y: 0.5 });
  const steps = stepCount(step.steps);
  const modes = ["to", "by", "moves"].filter((key) => step[key] != null);
  if (modes.length !== 1) throw new Error("drag needs exactly one of to, by, or moves");
  if (step.to != null) {
    return { from, steps, path: [{ kind: "to", ...relativePoint(step.to, "to") }] };
  }
  if (step.by != null) {
    if (typeof step.by !== "object" || Array.isArray(step.by)) {
      throw new Error("by must be an object with dx and dy");
    }
    return {
      from,
      steps,
      path: [{ kind: "by", dx: delta(step.by.dx, "by.dx"), dy: delta(step.by.dy, "by.dy") }],
    };
  }
  if (!Array.isArray(step.moves) || step.moves.length === 0) {
    throw new Error("moves must be a non-empty array");
  }
  if (step.moves.length > MAX_MOVES) {
    throw new Error(`moves must contain at most ${MAX_MOVES} steps`);
  }
  return { from, steps, path: step.moves.map((item, index) => moveSpec(item, index)) };
}

export function pressPoint(step) {
  return relativePoint(step.at, "at", { x: 0.5, y: 0.5 });
}

function insetBox(box) {
  const left = box.left + 1;
  const top = box.top + 1;
  const right = box.right - 1;
  const bottom = box.bottom - 1;
  if (right < left || bottom < top) throw new Error("target is too small for a pointer gesture");
  return { left, top, right, bottom };
}

export function pointInBox(box, relative) {
  const inner = insetBox(box);
  const x = Math.round(box.left + relative.x * box.width);
  const y = Math.round(box.top + relative.y * box.height);
  return {
    x: Math.min(inner.right, Math.max(inner.left, x)),
    y: Math.min(inner.bottom, Math.max(inner.top, y)),
  };
}

export function insideBox(box, point) {
  return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
}

export function dragPoints(box, plan) {
  const start = pointInBox(box, plan.from);
  if (!insideBox(box, start)) {
    throw new Error(`drag start ${start.x},${start.y} is outside the target`);
  }
  const points = [start];
  let current = start;
  for (const move of plan.path) {
    const next =
      move.kind === "to"
        ? pointInBox(box, move)
        : { x: Math.round(current.x + move.dx), y: Math.round(current.y + move.dy) };
    if (!insideBox(box, next)) {
      throw new Error(`drag point ${next.x},${next.y} leaves the target`);
    }
    points.push(next);
    current = next;
  }
  return points;
}

async function releasePointer(page) {
  try {
    await page.mouse.up();
  } catch {
    /* already released or the page is gone */
  }
}

export async function dragPointer(page, points, steps) {
  if (!points.length) throw new Error("drag needs a start point");
  let held = false;
  try {
    await page.mouse.move(points[0].x, points[0].y);
    await page.mouse.down();
    held = true;
    for (let index = 1; index < points.length; index += 1) {
      await page.mouse.move(points[index].x, points[index].y, { steps });
    }
  } finally {
    if (held) await releasePointer(page);
  }
}

export async function doubleClickPointer(page, point) {
  try {
    await page.mouse.dblclick(point.x, point.y);
  } catch (error) {
    await releasePointer(page);
    throw error;
  }
}
