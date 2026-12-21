import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { motionPlan, motionProblem, motionSummary } from "../src/motion.mjs";
import { runScenario } from "../src/run.mjs";
import { loadScenario } from "../src/scenario.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ownedDirs = new Set();
let demo = null;
let session = null;
let cleaning = null;

function browserPath() {
  if (process.env.BROWSER_PATH) return process.env.BROWSER_PATH;
  const found = spawnSync("bash", ["-lc", "command -v brave-browser || command -v brave"], {
    encoding: "utf8",
  });
  const line = (found.stdout || "").trim().split("\n").filter(Boolean)[0];
  if (line) return line;
  throw new Error("Set BROWSER_PATH to a Chromium-family browser");
}

function headlessLines() {
  const result = spawnSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf8" });
  return (result.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /brave|chromium/i.test(line) && /headless/i.test(line));
}

async function makeDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  ownedDirs.add(dir);
  return dir;
}

async function removeOwned() {
  const left = [];
  for (const dir of [...ownedDirs]) {
    try {
      await rm(dir, { recursive: true, force: true });
      ownedDirs.delete(dir);
    } catch {
      left.push(dir);
    }
    try {
      await stat(dir);
      left.push(dir);
    } catch {
      /* gone */
    }
  }
  return left;
}

async function cleanup() {
  if (cleaning) return cleaning;
  cleaning = (async () => {
    if (session) {
      try {
        await closeBrowser(session);
      } catch {
        /* still remove files */
      }
      session = null;
    }
    if (demo) {
      try {
        await demo.close();
      } catch {
        /* still remove files */
      }
      demo = null;
    }
    return removeOwned();
  })();
  return cleaning;
}

function runNode(args, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`timed out: ${args.join(" ")}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function runFixture(page, demoServer, name, outputDir, timeoutMs = 5000) {
  const scenario = await loadScenario(path.join(root, "fixtures/demo", name));
  return runScenario(page, scenario, {
    baseUrl: demoServer.baseUrl,
    outputDir,
    timeoutMs,
    loopback: true,
    secrets: [],
  });
}

function failedStep(report) {
  return report.steps.find((step) => !step.ok) || null;
}

function planMath() {
  const follow = motionPlan(
    { selector: "#label", anchor: "#mark", durationMs: 600, intervalMs: 50, maxStep: 8 },
    5000,
  );
  assert.equal(follow.samples, 13);
  const samples = [
    { x: 10, y: 10, ax: 10, ay: 20 },
    { x: 14, y: 10, ax: 14, ay: 20 },
    { x: 18, y: 10, ax: 18, ay: 20 },
  ];
  const stable = motionSummary(samples, follow);
  assert.equal(stable.jumped, false);
  assert.equal(stable.peakRelative, 0);
  assert.equal(stable.peakAbsolute, 4);

  const jumped = motionSummary(
    [
      { x: 10, y: 10, ax: 10, ay: 20 },
      { x: 14, y: 10, ax: 14, ay: 20 },
      { x: 18, y: 50, ax: 18, ay: 20 },
    ],
    follow,
  );
  assert.equal(jumped.jumped, true);
  assert.equal(jumped.peak, 40);
  assert.match(motionProblem(jumped), /relative peak step 40/);

  const plain = motionPlan({ selector: "#plain", durationMs: 200, intervalMs: 50, maxStep: 12 }, 5000);
  const continuous = motionSummary(
    [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 6, y: 0 },
    ],
    plain,
  );
  assert.equal(continuous.jumped, false);
  assert.equal(continuous.peak, 3);

  assert.throws(() => motionPlan({ selector: "#label", durationMs: 6000, maxStep: 8 }, 15000), /durationMs/);
  assert.throws(
    () => motionPlan({ selector: "#label", durationMs: 800, maxStep: 8 }, 500),
    /must not exceed the step timeout/,
  );
  assert.throws(
    () => motionPlan({ selector: "#label", durationMs: 2000, intervalMs: 20, maxStep: 8 }, 5000),
    /sample count/,
  );
  assert.throws(() => motionPlan({ durationMs: 200, maxStep: 8 }, 5000), /selector is required/);
}

async function main() {
  planMath();
  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await makeDir("uat-motion-");
  let failure = null;
  const stop = () => {
    void cleanup().finally(() => process.exit(130));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    demo = await startDemo();
    session = await openBrowser({ browserPath: executable, headless: true });
    const page = session.page;

    const follow = await runFixture(page, demo, "motion-follow.json", outputDir);
    assert.equal(follow.ok, true, JSON.stringify(follow.handoff));

    const continuous = await runFixture(page, demo, "motion-continuous.json", outputDir);
    assert.equal(continuous.ok, true, JSON.stringify(continuous.handoff));

    const jump = await runFixture(page, demo, "motion-jump.json", outputDir);
    assert.equal(jump.ok, false);
    assert.match(failedStep(jump).error, /relative peak step/);

    const plainJump = await runFixture(page, demo, "motion-plain-jump.json", outputDir);
    assert.equal(plainJump.ok, false);
    assert.match(failedStep(plainJump).error, /absolute peak step/);

    const missing = await runFixture(page, demo, "motion-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const vanish = await runFixture(page, demo, "motion-vanish.json", outputDir);
    assert.equal(vanish.ok, false);
    assert.match(failedStep(vanish).error, /selector matched nothing: #gone/);

    const limit = await runFixture(page, demo, "motion-limit.json", outputDir);
    assert.equal(limit.ok, false);
    assert.match(failedStep(limit).error, /durationMs must be an integer/);

    const samples = await runFixture(page, demo, "motion-samples.json", outputDir);
    assert.equal(samples.ok, false);
    assert.match(failedStep(samples).error, /sample count must be at most/);
  } catch (error) {
    failure = error;
  }

  if (session) {
    try {
      const closed = await closeBrowser(session);
      session = null;
      if (!closed.exited) {
        failure = failure || new Error(`browser still running: ${closed.pids.join(",")}`);
      }
    } catch (error) {
      failure = failure || error;
    }
  }
  if (demo) {
    try {
      await demo.close();
    } catch (error) {
      failure = failure || error;
    }
    demo = null;
  }

  const cliDir = await makeDir("uat-motion-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/motion-follow.json",
      "--browser",
      executable,
      "--output",
      cliDir,
    ]);
    assert.equal(passCli.code, 0, passCli.stderr || passCli.stdout);
    const passReport = JSON.parse(await readFile(path.join(cliDir, "report.json"), "utf8"));
    assert.equal(passReport.ok, true);
    assert.equal(passReport.browserExited, true);
    assert.equal(passReport.writes, false);
    assert.equal(JSON.stringify(passReport).includes('"samples"'), false);

    const failDir = await makeDir("uat-motion-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/motion-jump.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /relative peak step/);
  } catch (error) {
    failure = failure || error;
  }

  const leftovers = await cleanup();
  if (leftovers.length) {
    failure = failure || new Error(`temporary directory still present: ${leftovers.join(",")}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = headlessLines();
  const started = after.filter((line) => !before.includes(line));
  if (started.length) {
    failure = failure || new Error(`headless browser still running\n${started.join("\n")}`);
  }
  if (failure) throw failure;
}

main().catch(async (error) => {
  const leftovers = await cleanup();
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  if (leftovers.length) console.error(`temporary directory still present: ${leftovers.join(",")}`);
  process.exit(1);
});
