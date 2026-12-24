import path from "node:path";

import { contrastProblem, contrastTarget, decodePng, probeContrast } from "./contrast.mjs";
import {
  enabledProblem,
  hitProblem,
  overlapProblem,
  pointerProblem,
  probeLabels,
  probeTarget,
  scrollVertically,
  textBoundsProblem,
  viewProblem,
} from "./geometry.mjs";
import {
  doubleClickPointer,
  dragPlan,
  dragPointer,
  dragPoints,
  pointInBox,
  pressPoint,
} from "./pointer.mjs";
import { motionDetail, motionPlan, motionProblem, motionSummary, probeMotion } from "./motion.mjs";
import { stepWrites } from "./cleanup.mjs";
import { attachDialogGuard, confirmPlan } from "./confirm.mjs";
import { redact } from "./scenario.mjs";
import { connectorPlan, connectorProblem, probeConnectors } from "./connectors.mjs";
import { insidePlan, insideProblem, rectInsideProblem } from "./inside.mjs";
import { layerPlan, layerProblem, probeLayers } from "./layers.mjs";
import { outlinePlan, outlineProblem, probeOutlines } from "./outlines.mjs";
import { probeSpacing, spacingPlan, spacingProblem } from "./spacing.mjs";
import { svgTextTarget } from "./svg-text.mjs";
import { parseWav, wavPlan, wavProblem } from "./wav.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(fn, timeoutMs) {
  const start = Date.now();
  let last = "timed out";
  while (Date.now() - start <= timeoutMs) {
    try {
      const value = await fn();
      if (value === true) return;
      if (typeof value === "string" && value) last = value;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(100);
  }
  throw new Error(last);
}

function sameOrigin(baseUrl, target) {
  return new URL(target).origin === new URL(baseUrl).origin;
}

function wavTarget(baseUrl, path) {
  let target;
  try {
    target = new URL(path, baseUrl);
  } catch {
    throw new Error("wav path is invalid");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("wav path must be http or https");
  }
  if (target.username || target.password) throw new Error("wav path must not include credentials");
  if (!sameOrigin(baseUrl, target)) throw new Error("wav path left the configured origin");
  return target;
}

async function readWavBytes(target, { maxBytes, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(target.href, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (error && error.name === "AbortError") throw new Error("wav fetch timed out");
    throw new Error("wav fetch failed");
  }
  if (response.status >= 300 && response.status < 400) {
    clearTimeout(timer);
    throw new Error("wav fetch refused a redirect");
  }
  if (!response.ok) {
    clearTimeout(timer);
    throw new Error(`wav fetch status ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    clearTimeout(timer);
    throw new Error("wav exceeds maxBytes");
  }
  if (!response.body) {
    clearTimeout(timer);
    throw new Error("wav fetch returned no body");
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error("wav exceeds maxBytes");
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (error && error.name === "AbortError") throw new Error("wav fetch timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks, size);
}

function remainingMs(deadline) {
  return Math.max(1, deadline - Date.now());
}

function urlProblem(page, step) {
  const current = new URL(page.url());
  if (step.pathname && current.pathname !== step.pathname) {
    return `path was ${current.pathname}`;
  }
  if (typeof step.includes === "string" && !current.href.includes(step.includes)) {
    return `url was ${current.pathname}`;
  }
  return true;
}

function wantsUrl(step) {
  return Boolean(step.pathname) || typeof step.includes === "string";
}

function screenshotFile(name) {
  const base = path.basename(String(name || ""));
  if (!base || base !== name || !/^[\w.-]+$/.test(base)) {
    throw new Error("screenshot file must be a basename");
  }
  return base;
}

function requireSelector(selector) {
  if (typeof selector !== "string" || !selector.trim()) {
    throw new Error("selector is required");
  }
  return selector;
}

async function inspect(page, selector, timeoutMs, point) {
  const target = requireSelector(selector);
  const start = Date.now();
  let last = `selector matched nothing: ${target}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeTarget, point ? { selector: target, point } : target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

function gestureProblem(info) {
  return viewProblem(info) || hitProblem(info) || enabledProblem(info);
}

async function unchangedScroll(page, before) {
  const after = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  if (Math.abs(after.x - before.x) > 0.5 || Math.abs(after.y - before.y) > 0.5) {
    throw new Error(
      `pointer gesture changed scroll from ${Math.round(before.x)},${Math.round(before.y)} to ${Math.round(after.x)},${Math.round(after.y)}`,
    );
  }
}

async function inspectContrast(page, target, timeoutMs) {
  const start = Date.now();
  let last = `selector matched nothing: ${target.selector}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeContrast, target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

async function inspectLabels(page, selector, timeoutMs) {
  const target = requireSelector(selector);
  const start = Date.now();
  let last = `selector matched nothing: ${target}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeLabels, target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && info.count > 0) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

async function inspectConnectors(page, plan, timeoutMs) {
  const start = Date.now();
  let last = `selector matched nothing: ${plan.selector}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeConnectors, { selector: plan.selector, labels: plan.labels });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && info.invalid) throw new Error("invalid selector");
    if (info && (info.tooMany || info.tooManySegments)) return info;
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

async function inspectLayers(page, plan, timeoutMs) {
  const start = Date.now();
  let last = `selector matched nothing: ${plan.background}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeLayers, { background: plan.background, foreground: plan.foreground });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && info.invalid) throw new Error("invalid selector");
    if (info && info.tooMany) return info;
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

async function inspectOutlines(page, plan, timeoutMs) {
  const start = Date.now();
  let last = `selector matched nothing: ${plan.selector}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeOutlines, { selector: plan.selector, other: plan.other });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && info.invalid) throw new Error("invalid selector");
    if (info && info.tooMany) return info;
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

async function inspectSpacing(page, plan, timeoutMs) {
  const start = Date.now();
  let last = `selector matched nothing: ${plan.selector}`;
  while (Date.now() - start <= timeoutMs) {
    let info;
    try {
      info = await page.evaluate(probeSpacing, { selector: plan.selector, other: plan.other });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
    }
    if (info && info.invalid) throw new Error("invalid selector");
    if (info && info.tooMany) return info;
    if (info && !info.missing) return info;
    if (info && info.message) last = info.message;
    await sleep(100);
  }
  throw new Error(last);
}

function viewportSize(step) {
  const width = Number(step.width);
  const height = Number(step.height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 320 ||
    width > 3840 ||
    height < 320 ||
    height > 2160
  ) {
    throw new Error("viewport width must be an integer from 320 to 3840 and height from 320 to 2160");
  }
  return { width, height };
}

async function runStep(page, step, { baseUrl, outputDir, timeoutMs, dialogs, writes, loopback }) {
  const action = String(step.do || "");
  const timeout = Number(step.timeoutMs || timeoutMs);
  const expectedConfirm = confirmPlan(step);
  if (expectedConfirm && (!writes || !loopback)) {
    throw new Error("confirm acceptance runs only in write-enabled loopback mode");
  }
  if (dialogs) dialogs.arm(expectedConfirm);
  if (action === "goto") {
    const target = new URL(step.path || "/", baseUrl);
    if (!sameOrigin(baseUrl, target)) {
      throw new Error("navigation left the configured origin");
    }
    await page.goto(target.href, { waitUntil: "domcontentloaded", timeout });
    return;
  }
  if (action === "reload") {
    await page.reload({ waitUntil: "domcontentloaded", timeout });
    return;
  }
  if (action === "wait") {
    const urlWait = wantsUrl(step);
    const timed = step.ms !== undefined && step.ms !== null && step.ms !== "";
    if (urlWait && timed) {
      throw new Error("wait uses ms, or pathname or includes, not both");
    }
    if (urlWait) {
      const deadline = Date.now() + timeout;
      await until(async () => urlProblem(page, step), timeout);
      await page.waitForLoadState("domcontentloaded", { timeout: remainingMs(deadline) });
      return;
    }
    const ms = Number(step.ms || 0);
    if (!Number.isFinite(ms) || ms < 0 || ms > 120000) {
      throw new Error("wait must be between 0 and 120000 ms");
    }
    await sleep(ms);
    return;
  }
  if (action === "viewport") {
    await page.setViewportSize(viewportSize(step));
    return;
  }
  if (action === "scroll") {
    if (step.axis !== "y") throw new Error("scroll axis must be y");
    const selector = requireSelector(step.selector);
    const moved = await page.evaluate(scrollVertically, selector);
    if (!moved || moved.missing) throw new Error(`selector matched nothing: ${selector}`);
    if (Math.abs(moved.afterX - moved.beforeX) > 0.5) {
      throw new Error(
        `vertical scroll changed the horizontal position from ${Math.round(moved.beforeX)} to ${Math.round(moved.afterX)}`,
      );
    }
    return;
  }
  if (action === "assertInView") {
    const problem = viewProblem(await inspect(page, step.selector, timeout));
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertHit") {
    const problem = hitProblem(await inspect(page, step.selector, timeout));
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertEnabled") {
    const problem = enabledProblem(await inspect(page, step.selector, timeout));
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertTextBounds") {
    const problem = textBoundsProblem(await inspectLabels(page, step.selector, timeout));
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertNoOverlap") {
    const problem = overlapProblem(await inspectLabels(page, step.selector, timeout));
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertMinGap") {
    const plan = spacingPlan(step);
    const info = await inspectSpacing(page, plan, timeout);
    const problem = spacingProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertConnectorClearance") {
    const plan = connectorPlan(step);
    const info = await inspectConnectors(page, plan, timeout);
    const problem = connectorProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertOutlineClearance") {
    const plan = outlinePlan(step);
    const info = await inspectOutlines(page, plan, timeout);
    const problem = outlineProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertCircleInside") {
    const plan = insidePlan(step);
    const info = await inspectOutlines(page, plan, timeout);
    const problem = insideProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertRectInside") {
    const plan = insidePlan(step);
    const info = await inspectOutlines(page, plan, timeout);
    const problem = rectInsideProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertSvgPaintOrder") {
    const plan = layerPlan(step);
    const info = await inspectLayers(page, plan, timeout);
    const problem = layerProblem(info, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "assertContrast") {
    const target = contrastTarget(step);
    const info = await inspectContrast(page, target, timeout);
    const samples = [];
    for (const item of info.items || []) {
      if (!item.clip) {
        samples.push(null);
        continue;
      }
      try {
        const buffer = await page.screenshot({ clip: item.clip });
        samples.push(decodePng(buffer));
      } catch {
        samples.push(null);
      }
    }
    const problem = contrastProblem(info, samples);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "drag") {
    const plan = dragPlan(step);
    const info = await inspect(page, step.selector, timeout);
    const start = pointInBox(info.box, plan.from);
    const aimed = await inspect(page, step.selector, timeout, start);
    const problem = gestureProblem(aimed);
    if (problem) throw new Error(problem);
    const points = dragPoints(aimed.box, plan);
    const before = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    await dragPointer(page, points, plan.steps);
    const held = await page.evaluate(probeTarget, step.selector);
    if (!held || held.missing) throw new Error(`selector matched nothing: ${step.selector}`);
    await unchangedScroll(page, before);
    return;
  }
  if (action === "doubleClick") {
    const relative = pressPoint(step);
    const info = await inspect(page, step.selector, timeout);
    const start = pointInBox(info.box, relative);
    const aimed = await inspect(page, step.selector, timeout, start);
    const problem = gestureProblem(aimed);
    if (problem) throw new Error(problem);
    const before = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    await doubleClickPointer(page, start);
    await unchangedScroll(page, before);
    return;
  }
  if (action === "click" && step.scroll === false) {
    const info = await inspect(page, step.selector, timeout);
    const problem = pointerProblem(info);
    if (problem) throw new Error(problem);
    const before = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    await page.mouse.click(info.center.x, info.center.y);
    const after = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    if (Math.abs(after.x - before.x) > 0.5 || Math.abs(after.y - before.y) > 0.5) {
      throw new Error(
        `pointer click changed scroll from ${Math.round(before.x)},${Math.round(before.y)} to ${Math.round(after.x)},${Math.round(after.y)}`,
      );
    }
    return;
  }
  if (action === "click") {
    await page.locator(step.selector).first().click({ timeout });
    return;
  }
  if (action === "fill") {
    await page.locator(step.selector).first().fill(String(step.text ?? ""), { timeout });
    return;
  }
  if (action === "select") {
    const choice = step.label
      ? { label: String(step.label) }
      : String(step.value ?? "");
    await page.locator(step.selector).first().selectOption(choice, { timeout });
    return;
  }
  if (action === "press") {
    await page.locator(step.selector).first().press(String(step.key || "Enter"), { timeout });
    return;
  }
  if (action === "assertText") {
    const deadline = Date.now() + timeout;
    await until(async () => {
      const target = page.locator(step.selector).first();
      await target.waitFor({ state: "attached", timeout: remainingMs(deadline) });
      const handle = await target.elementHandle({ timeout: remainingMs(deadline) });
      if (!handle) throw new Error(`selector matched nothing: ${step.selector}`);
      const info = await handle.evaluate(svgTextTarget);
      if (!info || info.kind === "other" || info.problem) {
        throw new Error((info && info.problem) || "selector is not HTML or SVG text");
      }
      const text = (
        info.kind === "html"
          ? (await target.innerText({ timeout: remainingMs(deadline) })) || ""
          : info.text || ""
      ).trim();
      if (Array.isArray(step.oneOf)) return step.oneOf.includes(text) || `text was ${text}`;
      if (typeof step.includes === "string") {
        return text.includes(step.includes) || `text was ${text}`;
      }
      return text === String(step.text ?? "") || `text was ${text}`;
    }, timeout);
    return;
  }
  if (action === "assertVisible") {
    await page.locator(step.selector).first().waitFor({ state: "visible", timeout });
    return;
  }
  if (action === "assertHidden") {
    await page.locator(step.selector).first().waitFor({ state: "hidden", timeout });
    return;
  }
  if (action === "assertCount") {
    await until(async () => {
      const count = await page.locator(step.selector).count();
      return count === Number(step.count) || `count was ${count}`;
    }, timeout);
    return;
  }
  if (action === "assertAttribute") {
    await until(async () => {
      const value = (await page.locator(step.selector).first().getAttribute(step.name)) || "";
      if (typeof step.includes === "string" && !value.includes(step.includes)) {
        return `attribute was ${value}`;
      }
      if (typeof step.excludes === "string" && value.includes(step.excludes)) {
        return `attribute was ${value}`;
      }
      if (typeof step.value === "string" && value !== step.value) return `attribute was ${value}`;
      return true;
    }, timeout);
    return;
  }
  if (action === "assertChecked") {
    await until(async () => {
      const checked = await page.locator(step.selector).first().isChecked();
      return checked === Boolean(step.checked) || `checked was ${checked}`;
    }, timeout);
    return;
  }
  if (action === "assertValidation") {
    await until(async () => {
      const message = await page.locator(step.selector).first().evaluate((element) => {
        return element.validationMessage || "";
      });
      if (!message) return "validation message was empty";
      if (typeof step.includes === "string" && !message.includes(step.includes)) {
        return `validation message was ${message}`;
      }
      return true;
    }, timeout);
    return;
  }
  if (action === "assertUrl") {
    await until(async () => urlProblem(page, step), timeout);
    return;
  }
  if (action === "assertMotion") {
    const plan = motionPlan(step, timeout);
    const samples = [];
    const started = Date.now();
    while (samples.length < plan.samples) {
      let info;
      try {
        info = await page.evaluate(
          probeMotion,
          plan.anchor ? { selector: plan.selector, anchor: plan.anchor } : { selector: plan.selector },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(message.includes("is not a valid selector") ? "invalid selector" : message);
      }
      if (info && info.invalid) throw new Error("invalid selector");
      if (!info || info.missing) {
        const which = info && info.which === "anchor" ? "anchor" : "selector";
        throw new Error(`${which} matched nothing: ${info && info.selector ? info.selector : plan.selector}`);
      }
      samples.push(info);
      if (samples.length >= plan.samples) break;
      const elapsed = Date.now() - started;
      if (elapsed >= plan.durationMs) break;
      await sleep(Math.min(plan.intervalMs, plan.durationMs - elapsed));
    }
    if (samples.length < 2) throw new Error("motion needs at least two samples");
    const summary = motionSummary(samples, plan);
    const problem = motionProblem(summary);
    if (problem) throw new Error(`${problem}; ${motionDetail(summary)}`);
    return;
  }
  if (action === "assertWav") {
    const plan = wavPlan(step, timeout);
    const target = wavTarget(baseUrl, plan.path);
    const bytes = await readWavBytes(target, { maxBytes: plan.maxBytes, timeoutMs: timeout });
    const parsed = parseWav(bytes);
    const problem = wavProblem(parsed, plan);
    if (problem) throw new Error(problem);
    return;
  }
  if (action === "screenshot") {
    if (step.selector && step.subject) {
      throw new Error("screenshot uses selector or subject, not both");
    }
    if (step.settleMs) await sleep(Number(step.settleMs));
    const file = path.join(outputDir, screenshotFile(step.file));
    if (step.subject) {
      const problem = viewProblem(await inspect(page, step.subject, timeout));
      if (problem) throw new Error(problem);
      await page.screenshot({ path: file });
    } else if (step.selector) {
      await page.locator(step.selector).first().screenshot({ path: file });
    } else {
      await page.screenshot({ path: file });
    }
    return;
  }
  throw new Error(`unknown action ${action || "(blank)"}`);
}

async function runStepGuarded(page, step, options) {
  try {
    await runStep(page, step, options);
    const problem = options.dialogs ? options.dialogs.finish() : null;
    if (problem) throw new Error(problem);
  } catch (error) {
    const problem = options.dialogs ? options.dialogs.finish() : null;
    if (problem) throw new Error(problem);
    throw error;
  }
}

function recorded(step, ok, ms, error) {
  const row = {
    id: step.id || "",
    do: step.do,
    ok,
    ms,
    error,
  };
  if (typeof step.detail === "string" && step.detail.trim()) {
    row.detail = step.detail.trim();
  }
  return row;
}

async function runSteps(page, steps, options, { cleanup = false } = {}) {
  const results = [];
  let failed = null;
  for (const step of steps) {
    if (stepWrites(step, cleanup)) {
      if (!options.writes || !options.loopback) {
        failed = {
          id: step.id || step.do,
          error: "write step blocked",
        };
        results.push(recorded(step, false, 0, failed.error));
        break;
      }
    }
    const start = Date.now();
    try {
      await runStepGuarded(page, step, options);
      results.push(recorded(step, true, Date.now() - start, null));
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error), options.secrets);
      failed = { id: step.id || step.do, error: message };
      results.push(recorded(step, false, Date.now() - start, message));
      break;
    }
  }
  return { results, failed };
}

function cleanupReport(cleanup) {
  if (!cleanup) return null;
  return {
    ok: cleanup.ok,
    skipped: cleanup.skipped === true,
    steps: cleanup.steps,
    error: cleanup.error,
  };
}

export async function runScenario(page, scenario, options) {
  const startedAt = new Date().toISOString();
  const dialogs = attachDialogGuard(page, {
    writes: scenario.writes === true,
    loopback: options.loopback === true,
  });
  const runOptions = { ...options, writes: scenario.writes === true, dialogs };
  let main;
  try {
    main = await runSteps(page, scenario.steps, runOptions);
    let cleanup = null;
    if (Array.isArray(scenario.cleanup) && scenario.cleanup.length) {
      if (options.cancelled && options.cancelled()) {
        cleanup = {
          ok: false,
          skipped: true,
          steps: [],
          error: "cleanup skipped because the run was interrupted",
        };
      } else {
        const ran = await runSteps(page, scenario.cleanup, runOptions, { cleanup: true });
        cleanup = {
          ok: !ran.failed,
          skipped: false,
          steps: ran.results,
          error: ran.failed ? ran.failed.error : null,
          failed: ran.failed,
        };
      }
    }
    const failed = main.failed;
    const cleanupFailed = cleanup && !cleanup.ok ? cleanup : null;
    const handoffFailure = failed || (cleanupFailed
      ? { id: cleanupFailed.failed ? cleanupFailed.failed.id : "cleanup", error: cleanupFailed.error }
      : null);
    const report = {
      name: scenario.name,
      ok: !failed && !cleanupFailed,
      writes: scenario.writes === true,
      startedAt,
      finishedAt: new Date().toISOString(),
      steps: main.results,
      handoff: handoffFailure
        ? {
            status: "failed",
            step: handoffFailure.id,
            detail: handoffFailure.error,
            patchApplied: false,
          }
        : null,
    };
    if (cleanup) report.cleanup = cleanupReport(cleanup);
    return report;
  } finally {
    dialogs.close();
  }
}
