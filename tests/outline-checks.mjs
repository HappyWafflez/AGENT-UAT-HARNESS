import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { outlinePlan, outlineProblem, paintedGap } from "../src/outlines.mjs";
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

function ownedHeadless() {
  const result = spawnSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf8" });
  const owned = descendants(process.pid);
  return (result.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      const pid = Number((line.split(/\s+/)[0] || "").trim());
      return owned.has(pid) && /brave|chromium/i.test(line) && /headless/i.test(line) && isAlive(pid);
    });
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
  const plan = outlinePlan({ selector: " .mark ", other: " circle.seat ", gap: 1 });
  assert.deepEqual(plan, { selector: ".mark", other: "circle.seat", gap: 1 });
  assert.equal(outlinePlan({ selector: ".mark" }).gap, 0);
  assert.throws(() => outlinePlan({}), /selector is required/);
  assert.throws(() => outlinePlan({ selector: ".mark", gap: -1 }), /gap must be a finite number/);

  const note = {
    kind: "polygon",
    stroke: 8,
    points: [
      { x: 20, y: 36 },
      { x: 120, y: 36 },
      { x: 120, y: 64 },
      { x: 20, y: 64 },
    ],
  };
  const link = { kind: "segment", stroke: 8, x1: 128.4, y1: 50, x2: 220, y2: 50 };
  const near = paintedGap(note, link);
  assert.ok(near.gap < 1, `painted gap was ${near.gap}`);
  assert.ok(near.geometry > 8);

  const apart = paintedGap(note, { ...link, x1: 148, x2: 240 });
  assert.ok(apart.gap >= 8, `apart gap was ${apart.gap}`);

  const seat = { kind: "circle", stroke: 10, cx: 60, cy: 60, r: 30 };
  const mark = {
    kind: "polygon",
    stroke: 4,
    points: [
      { x: 92, y: 48 },
      { x: 118, y: 60 },
      { x: 92, y: 72 },
    ],
  };
  const overlap = paintedGap(seat, mark);
  assert.equal(overlap.overlapping, true);
  const clear = paintedGap(seat, {
    ...mark,
    points: [
      { x: 112, y: 48 },
      { x: 138, y: 60 },
      { x: 112, y: 72 },
    ],
  });
  assert.ok(clear.gap >= 8, `clear mark gap was ${clear.gap}`);

  const info = {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    items: [
      { name: "rect#near-note", hidden: false, failed: "", ...note },
      { name: "line#near-link", hidden: false, failed: "", ...link },
    ],
  };
  assert.match(outlineProblem(info, outlinePlan({ selector: "#near", gap: 1 })), /painted gap is/);
}

async function main() {
  planMath();
  if (process.env.OUTLINE_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-outlines-");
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

    const pass = await runFixture(page, demo, "outlines-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const stroke = await runFixture(page, demo, "outlines-stroke.json", outputDir);
    assert.equal(stroke.ok, false);
    assert.equal(stroke.steps.find((step) => step.id === "centerline").ok, true);
    assert.match(failedStep(stroke).error, /painted gap is|painted outlines overlap/);

    const circle = await runFixture(page, demo, "outlines-circle.json", outputDir);
    assert.equal(circle.ok, false);
    assert.equal(circle.steps.find((step) => step.id === "boxes").ok, true);
    assert.match(failedStep(circle).error, /painted gap is|painted outlines overlap/);

    const missing = await runFixture(page, demo, "outlines-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const invalid = await runFixture(page, demo, "outlines-invalid.json", outputDir);
    assert.equal(invalid.ok, false);
    assert.match(failedStep(invalid).error, /invalid selector/);

    const badGap = await runFixture(page, demo, "outlines-gap-bad.json", outputDir);
    assert.equal(badGap.ok, false);
    assert.match(failedStep(badGap).error, /gap must be a finite number from 0 to 10000/);

    const pathFail = await runFixture(page, demo, "outlines-path.json", outputDir);
    assert.equal(pathFail.ok, false);
    assert.match(failedStep(pathFail).error, /has no outline measurement/);

    const otherMissing = await runFixture(page, demo, "outlines-other-missing.json", outputDir);
    assert.equal(otherMissing.ok, false);
    assert.match(failedStep(otherMissing).error, /selector matched nothing: #absent/);

    const spacing = await runFixture(page, demo, "spacing-pass.json", outputDir);
    assert.equal(spacing.ok, true, JSON.stringify(spacing.handoff));
    const connectors = await runFixture(page, demo, "connectors-pass.json", outputDir);
    assert.equal(connectors.ok, true, JSON.stringify(connectors.handoff));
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

  const cliDir = await makeDir("uat-outlines-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/outlines-pass.json",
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

    const failDir = await makeDir("uat-outlines-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/outlines-circle.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /painted gap is|painted outlines overlap/);
  } catch (error) {
    failure = failure || error;
  }

  const leftovers = await cleanup();
  if (leftovers.length) {
    failure = failure || new Error(`temporary directory still present: ${leftovers.join(",")}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 400));
  const leftover = ownedHeadless();
  if (leftover.length) {
    failure = failure || new Error(`headless browser still running\n${leftover.join("\n")}`);
  }
  if (failure) throw failure;
}

main().catch(async (error) => {
  const leftovers = await cleanup();
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  if (leftovers.length) console.error(`temporary directory still present: ${leftovers.join(",")}`);
  process.exit(1);
});
