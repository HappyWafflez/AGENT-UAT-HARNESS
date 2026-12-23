import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { circleInset, insidePlan, insideProblem } from "../src/inside.mjs";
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
  const plan = insidePlan({ selector: " circle.mark ", polygon: " polygon.badge ", inset: 4 });
  assert.deepEqual(plan, { selector: "circle.mark", polygon: "polygon.badge", other: "polygon.badge", inset: 4 });
  assert.equal(insidePlan({ selector: "circle.mark", polygon: "polygon.badge" }).inset, 0);
  assert.throws(() => insidePlan({ selector: "circle.mark" }), /polygon is required/);
  assert.throws(() => insidePlan({ selector: "circle.mark", polygon: "polygon.badge", inset: -1 }), /inset must be a finite number/);

  const badge = {
    kind: "polygon",
    fill: "rgb(217, 228, 242)",
    stroke: 4,
    points: [
      { x: 20, y: 20 },
      { x: 140, y: 20 },
      { x: 140, y: 100 },
      { x: 20, y: 100 },
    ],
  };
  const pass = circleInset({ kind: "circle", cx: 80, cy: 60, r: 16, stroke: 4 }, badge);
  assert.equal(pass.inside, true);
  assert.ok(pass.inset >= 4, `pass inset was ${pass.inset}`);

  const tight = circleInset({ kind: "circle", cx: 42, cy: 60, r: 16, stroke: 4 }, badge);
  assert.equal(tight.inside, true);
  assert.ok(tight.inset < 4, `tight inset was ${tight.inset}`);

  const outside = circleInset({ kind: "circle", cx: 160, cy: 60, r: 16, stroke: 4 }, badge);
  assert.equal(outside.inside, false);

  const stroke = circleInset(
    { kind: "circle", cx: 38, cy: 60, r: 16, stroke: 8 },
    { ...badge, stroke: 0 },
  );
  assert.equal(stroke.inside, false);

  const samples = [];
  for (let i = 0; i < 48; i += 1) {
    const angle = (Math.PI * 2 * i) / 48;
    samples.push({ x: 78 + 18 * Math.cos(angle), y: 40 + 12 * Math.sin(angle) });
  }
  const skew = circleInset(
    { samples, stroke: 6 },
    {
      kind: "polygon",
      fill: "rgb(217, 228, 242)",
      stroke: 6,
      points: [
        { x: 18, y: 12 },
        { x: 138, y: 12 },
        { x: 138, y: 68 },
        { x: 18, y: 68 },
      ],
    },
  );
  assert.equal(skew.inside, true);
  assert.ok(skew.inset >= 4, `skew inset was ${skew.inset}`);

  const info = {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    items: [{ name: "circle#out-mark", tag: "circle", hidden: false, failed: "", kind: "circle", cx: 160, cy: 60, r: 16, stroke: 4 }],
    others: [{ name: "polygon#out-badge", tag: "polygon", hidden: false, failed: "", ...badge }],
  };
  assert.match(insideProblem(info, insidePlan({ selector: "#out-mark", polygon: "#out-badge", inset: 4 })), /is outside/);

  const hollow = {
    ...info,
    items: [{ name: "circle#hollow-mark", tag: "circle", hidden: false, failed: "", kind: "circle", cx: 80, cy: 60, r: 16, stroke: 4 }],
    others: [{ name: "polygon#hollow-badge", tag: "polygon", hidden: false, failed: "", ...badge, fill: "none" }],
  };
  assert.match(insideProblem(hollow, insidePlan({ selector: "#hollow-mark", polygon: "#hollow-badge", inset: 4 })), /not a filled polygon/);
}

async function main() {
  planMath();
  if (process.env.INSIDE_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-inside-");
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

    const pass = await runFixture(page, demo, "inside-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const outside = await runFixture(page, demo, "inside-outside.json", outputDir);
    assert.equal(outside.ok, false);
    assert.match(failedStep(outside).error, /is outside/);

    const inset = await runFixture(page, demo, "inside-inset.json", outputDir);
    assert.equal(inset.ok, false);
    assert.match(failedStep(inset).error, /inset is .* and needs 4px/);

    const stroke = await runFixture(page, demo, "inside-stroke.json", outputDir);
    assert.equal(stroke.ok, false);
    assert.match(failedStep(stroke).error, /is outside/);

    const separation = await runFixture(page, demo, "inside-separation.json", outputDir);
    assert.equal(separation.ok, false);
    assert.match(failedStep(separation).error, /painted outlines overlap/);

    const fill = await runFixture(page, demo, "inside-fill.json", outputDir);
    assert.equal(fill.ok, false);
    assert.match(failedStep(fill).error, /not a filled polygon/);

    const missing = await runFixture(page, demo, "inside-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const polygonMissing = await runFixture(page, demo, "inside-polygon-missing.json", outputDir);
    assert.equal(polygonMissing.ok, false);
    assert.match(failedStep(polygonMissing).error, /selector matched nothing: #absent/);

    const badInset = await runFixture(page, demo, "inside-inset-bad.json", outputDir);
    assert.equal(badInset.ok, false);
    assert.match(failedStep(badInset).error, /inset must be a finite number from 0 to 10000/);

    const outlines = await runFixture(page, demo, "outlines-pass.json", outputDir);
    assert.equal(outlines.ok, true, JSON.stringify(outlines.handoff));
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

  const cliDir = await makeDir("uat-inside-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/inside-pass.json",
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

    const failDir = await makeDir("uat-inside-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/inside-outside.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /is outside/);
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
