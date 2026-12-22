import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { runScenario } from "../src/run.mjs";
import { loadScenario } from "../src/scenario.mjs";
import { boxGap, spacingPlan, spacingProblem } from "../src/spacing.mjs";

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

function sampleBox(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function sampleInfo(items, others = []) {
  return {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    items,
    others,
  };
}

function item(name, box, extra = {}) {
  return { key: name, name, hidden: false, failed: "", box, ...extra };
}

function planMath() {
  const plan = spacingPlan({ selector: " .tile ", gap: 8, other: " .mark " });
  assert.deepEqual(plan, { selector: ".tile", other: ".mark", gap: 8 });
  assert.equal(spacingPlan({ selector: ".tile" }).gap, 0);
  assert.throws(() => spacingPlan({}), /selector is required/);
  assert.throws(() => spacingPlan({ selector: ".tile", gap: -1 }), /gap must be a finite number/);
  assert.throws(() => spacingPlan({ selector: ".tile", gap: "wide" }), /gap must be a finite number/);
  assert.throws(() => spacingPlan({ selector: ".tile", other: "  " }), /other is required/);

  const apart = boxGap(sampleBox(0, 0, 10, 10), sampleBox(18, 0, 10, 10));
  assert.equal(apart.overlapping, false);
  assert.equal(apart.gap, 8);
  const diagonal = boxGap(sampleBox(0, 0, 10, 10), sampleBox(13, 14, 10, 10));
  assert.equal(diagonal.overlapping, false);
  assert.ok(Math.abs(diagonal.gap - 5) < 0.001);
  const touch = boxGap(sampleBox(0, 0, 10, 10), sampleBox(10, 0, 10, 10));
  assert.equal(touch.overlapping, false);
  assert.equal(touch.gap, 0);
  const lap = boxGap(sampleBox(0, 0, 10, 10), sampleBox(6, 4, 10, 10));
  assert.equal(lap.overlapping, true);
  assert.equal(lap.overlapX, 4);
  assert.equal(lap.overlapY, 6);

  const pass = spacingProblem(
    sampleInfo([
      item("div#a", sampleBox(40, 72, 80, 36)),
      item("div#b", sampleBox(140, 72, 80, 36)),
    ]),
    spacingPlan({ selector: ".tile", gap: 8 }),
  );
  assert.equal(pass, null);

  const close = spacingProblem(
    sampleInfo([
      item("div#near-a", sampleBox(40, 128, 80, 36)),
      item("div#near-b", sampleBox(124, 128, 80, 36)),
    ]),
    spacingPlan({ selector: ".html-near", gap: 8 }),
  );
  assert.match(close, /div#near-a and div#near-b gap is 4px and needs 8px/);
  assert.match(close, /rendered 40,128 80x36 and 124,128 80x36/);

  const overlap = spacingProblem(
    sampleInfo([
      item("div#lap-a", sampleBox(40, 184, 80, 36)),
      item("div#lap-b", sampleBox(90, 196, 80, 36)),
    ]),
    spacingPlan({ selector: ".html-lap" }),
  );
  assert.match(overlap, /div#lap-a and div#lap-b overlap by 30x24 at 90,196/);

  const hidden = spacingProblem(
    sampleInfo([
      item("div#solo", sampleBox(40, 304, 80, 36)),
      item("div#ghost", sampleBox(140, 304, 80, 36), { hidden: true }),
    ]),
    spacingPlan({ selector: ".html-one" }),
  );
  assert.equal(hidden, "found 1 visible elements");

  const missing = spacingProblem(
    { missing: true, message: "selector matched nothing: #absent" },
    spacingPlan({ selector: "#absent" }),
  );
  assert.equal(missing, "selector matched nothing: #absent");

  const invalid = spacingProblem({ invalid: true }, spacingPlan({ selector: ":::bad" }));
  assert.equal(invalid, "invalid selector");

  const across = spacingProblem(
    sampleInfo(
      [item("div#pack-a-1", sampleBox(540, 300, 80, 36))],
      [item("div#pack-b-1", sampleBox(660, 300, 80, 36))],
    ),
    spacingPlan({ selector: ".pack-left", other: ".pack-right", gap: 8 }),
  );
  assert.equal(across, null);
}

async function main() {
  planMath();
  if (process.env.SPACING_MATH_ONLY === "1") return;

  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await makeDir("uat-spacing-");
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

    const pass = await runFixture(page, demo, "spacing-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));
    const state = await page.evaluate(() => ({
      moves: document.documentElement.dataset.moves,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    }));
    assert.equal(state.moves, "0");
    assert.equal(state.scrollX, 0);
    assert.equal(state.scrollY, 0);

    const overlap = await runFixture(page, demo, "spacing-overlap.json", outputDir);
    assert.equal(overlap.ok, false);
    assert.match(failedStep(overlap).error, /div#lap-a and div#lap-b overlap by/);

    const svgLap = await runFixture(page, demo, "spacing-svg-overlap.json", outputDir);
    assert.equal(svgLap.ok, false);
    assert.match(failedStep(svgLap).error, /rect#lap-shape-a and rect#lap-shape-b overlap by/);

    const close = await runFixture(page, demo, "spacing-close.json", outputDir);
    assert.equal(close.ok, false);
    assert.match(failedStep(close).error, /div#near-a and div#near-b gap is 4px and needs 8px/);

    const touch = await runFixture(page, demo, "spacing-touch.json", outputDir);
    assert.equal(touch.ok, false);
    assert.match(failedStep(touch).error, /gap is 0px and needs 1px/);

    const missing = await runFixture(page, demo, "spacing-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const invalid = await runFixture(page, demo, "spacing-invalid.json", outputDir);
    assert.equal(invalid.ok, false);
    assert.match(failedStep(invalid).error, /invalid selector/);

    const badGap = await runFixture(page, demo, "spacing-gap-bad.json", outputDir);
    assert.equal(badGap.ok, false);
    assert.match(failedStep(badGap).error, /gap must be a finite number from 0 to 10000/);

    const one = await runFixture(page, demo, "spacing-one.json", outputDir);
    assert.equal(one.ok, false);
    assert.match(failedStep(one).error, /found 1 visible elements/);

    const otherMissing = await runFixture(page, demo, "spacing-other-missing.json", outputDir);
    assert.equal(otherMissing.ok, false);
    assert.match(failedStep(otherMissing).error, /selector matched nothing: #absent/);

    const otherInvalid = await runFixture(page, demo, "spacing-other-invalid.json", outputDir);
    assert.equal(otherInvalid.ok, false);
    assert.match(failedStep(otherInvalid).error, /invalid selector/);

    const noSelector = await runFixture(page, demo, "spacing-selector-missing.json", outputDir);
    assert.equal(noSelector.ok, false);
    assert.match(failedStep(noSelector).error, /selector is required/);

    const labels = await runFixture(page, demo, "labels-pass.json", outputDir);
    assert.equal(labels.ok, true, JSON.stringify(labels.handoff));
    const pile = await runFixture(page, demo, "labels-overlap.json", outputDir);
    assert.equal(pile.ok, false);
    assert.match(failedStep(pile).error, /text#pile-a and text#pile-b overlap by/);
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

  const cliDir = await makeDir("uat-spacing-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/spacing-pass.json",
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

    const failDir = await makeDir("uat-spacing-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/spacing-close.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /gap is 4px and needs 8px/);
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
