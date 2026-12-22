import { readFile } from "node:fs/promises";

import { cleanupSteps, stepWrites } from "./cleanup.mjs";

export function isLoopback(baseUrl) {
  let host = "";
  try {
    host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export async function loadScenario(file) {
  const raw = await readFile(file, "utf8");
  const scenario = JSON.parse(raw);
  if (!scenario || !Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    throw new Error("scenario needs a non-empty steps array");
  }
  scenario.name = String(scenario.name || "scenario");
  scenario.writes = scenario.writes === true;
  scenario.cleanup = cleanupSteps(scenario);
  return scenario;
}

function refuseWrite(step, scenario, loopback) {
  const action = String(step.do || "");
  if (!scenario.writes) {
    throw new Error(
      `step ${step.id || action} changes the target, and this scenario did not opt in with writes: true`,
    );
  }
  if (!loopback) {
    throw new Error(
      `step ${step.id || action} changes the target; write steps run only against a loopback origin`,
    );
  }
}

export function preflight(scenario, baseUrl) {
  const loopback = isLoopback(baseUrl);
  for (const step of scenario.steps) {
    if (!stepWrites(step)) continue;
    refuseWrite(step, scenario, loopback);
  }
  for (const step of scenario.cleanup || []) {
    if (!stepWrites(step, true)) continue;
    refuseWrite(step, scenario, loopback);
  }
}

const SECRET = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

function resolveStep(step, secrets) {
  const copy = { ...step };
  for (const key of ["text", "value", "label"]) {
    const token = copy[key];
    if (typeof token !== "string") continue;
    const match = SECRET.exec(token);
    if (!match) continue;
    const value = process.env[match[1]];
    if (!value) throw new Error(`missing environment value ${match[1]}`);
    copy[key] = value;
    secrets.push(value);
  }
  return copy;
}

export function resolveSecrets(scenario) {
  const secrets = [];
  const steps = scenario.steps.map((step) => resolveStep(step, secrets));
  const cleanup = (scenario.cleanup || []).map((step) => resolveStep(step, secrets));
  return { steps, cleanup, secrets };
}

export function redact(text, secrets) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}
