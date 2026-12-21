// Bounded position sampling. Selectors only; no page script from the scenario.

export const MOTION_LIMITS = {
  durationMin: 50,
  durationMax: 5000,
  intervalMin: 20,
  intervalMax: 250,
  sampleMax: 80,
  stepMax: 10000,
};

export function probeMotion(input) {
  function point(selector) {
    if (typeof selector !== "string" || !selector.trim()) {
      return { missing: true, selector: String(selector || "") };
    }
    let el;
    try {
      el = document.querySelector(selector);
    } catch {
      return { invalid: true, selector };
    }
    if (!el) return { missing: true, selector };
    const rect = el.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }

  const target = point(input && input.selector);
  if (target.invalid) return { invalid: true, which: "selector", selector: target.selector };
  if (target.missing) return { missing: true, which: "selector", selector: target.selector };
  if (!input || !input.anchor) return { x: target.x, y: target.y };
  const anchor = point(input.anchor);
  if (anchor.invalid) return { invalid: true, which: "anchor", selector: anchor.selector };
  if (anchor.missing) return { missing: true, which: "anchor", selector: anchor.selector };
  return { x: target.x, y: target.y, ax: anchor.x, ay: anchor.y };
}

function finiteNumber(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${name} must be a finite number`);
  return number;
}

export function motionPlan(step, timeoutMs) {
  const selector = typeof step.selector === "string" ? step.selector.trim() : "";
  if (!selector) throw new Error("selector is required");
  const anchor =
    step.anchor === undefined || step.anchor === null || step.anchor === ""
      ? ""
      : String(step.anchor).trim();
  if (step.anchor !== undefined && step.anchor !== null && step.anchor !== "" && !anchor) {
    throw new Error("anchor must be a selector");
  }

  const durationMs = finiteNumber(step.durationMs, "durationMs");
  if (
    !Number.isInteger(durationMs) ||
    durationMs < MOTION_LIMITS.durationMin ||
    durationMs > MOTION_LIMITS.durationMax
  ) {
    throw new Error(
      `durationMs must be an integer from ${MOTION_LIMITS.durationMin} to ${MOTION_LIMITS.durationMax}`,
    );
  }
  const timeout = Number(timeoutMs);
  if (Number.isFinite(timeout) && durationMs > timeout) {
    throw new Error("durationMs must not exceed the step timeout");
  }

  const intervalMs =
    step.intervalMs === undefined || step.intervalMs === null || step.intervalMs === ""
      ? 50
      : finiteNumber(step.intervalMs, "intervalMs");
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < MOTION_LIMITS.intervalMin ||
    intervalMs > MOTION_LIMITS.intervalMax
  ) {
    throw new Error(
      `intervalMs must be an integer from ${MOTION_LIMITS.intervalMin} to ${MOTION_LIMITS.intervalMax}`,
    );
  }

  const samples = Math.floor(durationMs / intervalMs) + 1;
  if (samples > MOTION_LIMITS.sampleMax) {
    throw new Error(`sample count must be at most ${MOTION_LIMITS.sampleMax}`);
  }
  if (samples < 2) throw new Error("motion needs at least two samples");

  const maxStep = finiteNumber(step.maxStep, "maxStep");
  if (maxStep <= 0 || maxStep > MOTION_LIMITS.stepMax) {
    throw new Error(`maxStep must be greater than 0 and at most ${MOTION_LIMITS.stepMax}`);
  }

  return { selector, anchor, durationMs, intervalMs, samples, maxStep };
}

function hypot(dx, dy) {
  return Math.hypot(dx, dy);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

export function motionSummary(samples, plan) {
  if (!Array.isArray(samples) || samples.length < 2) {
    throw new Error("motion needs at least two samples");
  }
  if (samples.length > MOTION_LIMITS.sampleMax) {
    throw new Error(`sample count must be at most ${MOTION_LIMITS.sampleMax}`);
  }

  let peak = 0;
  let peakAt = 0;
  let peakAbsolute = 0;
  let peakRelative = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const prev = samples[index - 1];
    const next = samples[index];
    const absolute = hypot(next.x - prev.x, next.y - prev.y);
    if (absolute > peakAbsolute) peakAbsolute = absolute;
    let watched = absolute;
    if (plan.anchor) {
      const relative = hypot(
        next.x - next.ax - (prev.x - prev.ax),
        next.y - next.ay - (prev.y - prev.ay),
      );
      if (relative > peakRelative) peakRelative = relative;
      watched = relative;
    }
    if (watched > peak) {
      peak = watched;
      peakAt = index;
    }
  }

  return {
    samples: samples.length,
    peak: round2(peak),
    peakAt,
    peakAbsolute: round2(peakAbsolute),
    peakRelative: plan.anchor ? round2(peakRelative) : null,
    jumped: peak > plan.maxStep,
    maxStep: plan.maxStep,
    relative: Boolean(plan.anchor),
  };
}

export function motionProblem(summary) {
  if (!summary.jumped) return "";
  const kind = summary.relative ? "relative" : "absolute";
  return `${kind} peak step ${summary.peak} px at sample ${summary.peakAt} exceeds maxStep ${summary.maxStep}`;
}

export function motionDetail(summary) {
  const parts = [
    `${summary.samples} samples`,
    `absolute peak ${summary.peakAbsolute} px`,
  ];
  if (summary.relative) parts.push(`relative peak ${summary.peakRelative} px`);
  parts.push(`limit ${summary.maxStep} px`);
  return parts.join(", ");
}
