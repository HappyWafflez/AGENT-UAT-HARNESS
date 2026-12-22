import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import {
  boxesOverlap,
  connectorPlan,
  connectorProblem,
  segmentBounds,
  segmentBoxDistance,
  segmentIntersection,
} from "../src/connectors.mjs";
import { startDemo } from "../src/demo.mjs";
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
  const plan = connectorPlan({
    selector: " .link ",
    labels: " .note ",
    gap: 4,
    crossings: true,
  });
  assert.deepEqual(plan, { selector: ".link", labels: ".note", gap: 4, crossings: true });
  assert.equal(connectorPlan({ selector: ".link", labels: ".note" }).gap, 0);
  assert.throws(() => connectorPlan({ labels: ".note" }), /selector is required/);
  assert.throws(() => connectorPlan({ selector: ".link" }), /labels is required/);
  assert.throws(() => connectorPlan({ selector: ".link", labels: ".note", gap: -1 }), /gap must be a finite number/);
  assert.throws(() => connectorPlan({ selector: ".link", labels: ".note", crossings: "yes" }), /crossings must be true/);

  const note = { left: 80, top: 80, right: 160, bottom: 108, width: 80, height: 28 };
  const miss = { index: 0, x1: 40, y1: 120, x2: 90, y2: 40 };
  const through = { index: 0, x1: 70, y1: 70, x2: 170, y2: 120 };
  assert.equal(boxesOverlap(segmentBounds(miss), note), true);
  assert.ok(segmentBoxDistance(miss, note) > 8);
  assert.equal(segmentBoxDistance(through, note), 0);

  const cross = segmentIntersection(
    { x1: 0, y1: 0, x2: 10, y2: 10 },
    { x1: 0, y1: 10, x2: 10, y2: 0 },
  );
  assert.equal(cross.shared, false);
  assert.ok(Math.abs(cross.x - 5) < 0.01 && Math.abs(cross.y - 5) < 0.01);

  const shared = segmentIntersection(
    { x1: 0, y1: 0, x2: 10, y2: 0 },
    { x1: 10, y1: 0, x2: 10, y2: 8 },
  );
  assert.equal(shared.shared, true);

  const diagA = { x1: 360, y1: 200, x2: 460, y2: 100 };
  const diagB = { x1: 430, y1: 210, x2: 500, y2: 140 };
  assert.equal(boxesOverlap(segmentBounds(diagA), segmentBounds(diagB)), true);
  assert.equal(segmentIntersection(diagA, diagB), null);

  const info = {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    connectors: [{ name: "line#through", hidden: false, failed: "", segments: [through] }],
    labels: [{ name: "div#note-a", hidden: false, failed: "", box: note }],
  };
  assert.match(
    connectorProblem(info, connectorPlan({ selector: "#through", labels: "#note-a" })),
    /line#through segment 0 passes through div#note-a/,
  );
  const clear = {
    ...info,
    connectors: [{ name: "line#miss-diag", hidden: false, failed: "", segments: [miss] }],
  };
  assert.equal(connectorProblem(clear, connectorPlan({ selector: "#miss-diag", labels: "#note-a", gap: 8 })), null);
}

async function main() {
  planMath();
  if (process.env.CONNECTOR_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-connectors-");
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

    const pass = await runFixture(page, demo, "connectors-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));
    const state = await page.evaluate(() => ({
      moves: document.documentElement.dataset.moves,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    }));
    assert.equal(state.moves, "0");
    assert.equal(state.scrollX, 0);
    assert.equal(state.scrollY, 0);

    const through = await runFixture(page, demo, "connectors-through.json", outputDir);
    assert.equal(through.ok, false);
    assert.equal(through.steps.find((step) => step.id === "labels").ok, true);
    assert.match(failedStep(through).error, /line#through segment 0 passes through div#note-a/);

    const html = await runFixture(page, demo, "connectors-html.json", outputDir);
    assert.equal(html.ok, false);
    assert.match(failedStep(html).error, /polyline#html-through segment [01] passes through div#html-note/);

    const cross = await runFixture(page, demo, "connectors-cross.json", outputDir);
    assert.equal(cross.ok, false);
    assert.equal(cross.steps.find((step) => step.id === "labels").ok, true);
    assert.match(failedStep(cross).error, /line#cross-a segment 0 crosses line#cross-b segment 0/);

    const missing = await runFixture(page, demo, "connectors-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const invalid = await runFixture(page, demo, "connectors-invalid.json", outputDir);
    assert.equal(invalid.ok, false);
    assert.match(failedStep(invalid).error, /invalid selector/);

    const labelsMissing = await runFixture(page, demo, "connectors-labels-missing.json", outputDir);
    assert.equal(labelsMissing.ok, false);
    assert.match(failedStep(labelsMissing).error, /selector matched nothing: #absent/);

    const badGap = await runFixture(page, demo, "connectors-gap-bad.json", outputDir);
    assert.equal(badGap.ok, false);
    assert.match(failedStep(badGap).error, /gap must be a finite number from 0 to 10000/);

    const omitted = await runFixture(page, demo, "connectors-labels-omitted.json", outputDir);
    assert.equal(omitted.ok, false);
    assert.match(failedStep(omitted).error, /labels is required/);

    const labels = await runFixture(page, demo, "labels-pass.json", outputDir);
    assert.equal(labels.ok, true, JSON.stringify(labels.handoff));
    const spacing = await runFixture(page, demo, "spacing-pass.json", outputDir);
    assert.equal(spacing.ok, true, JSON.stringify(spacing.handoff));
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

  const cliDir = await makeDir("uat-connectors-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/connectors-pass.json",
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

    const failDir = await makeDir("uat-connectors-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/connectors-through.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /passes through div#note-a/);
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
