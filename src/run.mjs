import path from "node:path";

import { redact } from "./scenario.mjs";

const WRITE_ACTIONS = new Set(["fill", "select", "press"]);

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

function screenshotFile(name) {
  const base = path.basename(String(name || ""));
  if (!base || base !== name || !/^[\w.-]+$/.test(base)) {
    throw new Error("screenshot file must be a basename");
  }
  return base;
}

async function runStep(page, step, { baseUrl, outputDir, timeoutMs }) {
  const action = String(step.do || "");
  const timeout = Number(step.timeoutMs || timeoutMs);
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
    const ms = Number(step.ms || 0);
    if (!Number.isFinite(ms) || ms < 0 || ms > 120000) {
      throw new Error("wait must be between 0 and 120000 ms");
    }
    await sleep(ms);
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
    await until(async () => {
      const text = ((await page.locator(step.selector).first().innerText()) || "").trim();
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
    await until(async () => {
      const current = new URL(page.url());
      if (step.pathname && current.pathname !== step.pathname) {
        return `path was ${current.pathname}`;
      }
      if (typeof step.includes === "string" && !current.href.includes(step.includes)) {
        return `url was ${current.pathname}`;
      }
      return true;
    }, timeout);
    return;
  }
  if (action === "screenshot") {
    if (step.settleMs) await sleep(Number(step.settleMs));
    const file = path.join(outputDir, screenshotFile(step.file));
    if (step.selector) {
      await page.locator(step.selector).first().screenshot({ path: file });
    } else {
      await page.screenshot({ path: file });
    }
    return;
  }
  throw new Error(`unknown action ${action || "(blank)"}`);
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

export async function runScenario(page, scenario, options) {
  const startedAt = new Date().toISOString();
  const results = [];
  let failed = null;
  for (const step of scenario.steps) {
    if (WRITE_ACTIONS.has(String(step.do || "")) || step.writes === true) {
      if (!scenario.writes || !options.loopback) {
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
      await runStep(page, step, options);
      results.push(recorded(step, true, Date.now() - start, null));
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error), options.secrets);
      failed = { id: step.id || step.do, error: message };
      results.push(recorded(step, false, Date.now() - start, message));
      break;
    }
  }
  return {
    name: scenario.name,
    ok: !failed,
    writes: scenario.writes === true,
    startedAt,
    finishedAt: new Date().toISOString(),
    steps: results,
    handoff: failed
      ? {
          status: "failed",
          step: failed.id,
          detail: failed.error,
          patchApplied: false,
        }
      : null,
  };
}
