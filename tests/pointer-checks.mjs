import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { dragPlan, dragPoints, pointInBox, pressPoint } from "../src/pointer.mjs";
import { runScenario } from "../src/run.mjs";
import { loadScenario, preflight } from "../src/scenario.mjs";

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

function runNode(args, timeoutMs = 60000) {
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

async function runFixture(page, demoServer, name, outputDir) {
  const scenario = await loadScenario(path.join(root, "fixtures/demo", name));
  return runScenario(page, scenario, {
    baseUrl: demoServer.baseUrl,
    outputDir,
    timeoutMs: 5000,
    loopback: true,
    secrets: [],
  });
}

function failedStep(report) {
  return report.steps.find((step) => !step.ok) || null;
}

async function pageState(page) {
  return page.evaluate(() => ({
    downs: document.getElementById("downs").textContent,
    moves: document.getElementById("moves").textContent,
    ups: document.getElementById("ups").textContent,
    clicks: document.getElementById("clicks").textContent,
    dblclicks: document.getElementById("dblclicks").textContent,
    orbit: document.getElementById("orbit").textContent,
    shift: document.getElementById("shift").textContent,
    enlarged: document.getElementById("enlarged").textContent,
    held: document.getElementById("held").textContent,
    gone: Boolean(document.getElementById("gone")),
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    pageMoves: document.documentElement.dataset.moves,
  }));
}

function planMath() {
  const box = { left: 240, top: 80, right: 660, bottom: 260, width: 420, height: 180 };
  assert.deepEqual(pointInBox(box, { x: 0.25, y: 0.5 }), { x: 345, y: 170 });
  assert.deepEqual(pressPoint({}), { x: 0.5, y: 0.5 });
  assert.deepEqual(pressPoint({ at: { x: 0.7, y: 0.3 } }), { x: 0.7, y: 0.3 });
  const by = dragPlan({ from: { x: 0.25, y: 0.5 }, by: { dx: 80, dy: 0 } });
  assert.deepEqual(dragPoints(box, by), [
    { x: 345, y: 170 },
    { x: 425, y: 170 },
  ]);
  const orbit = dragPlan({
    from: { x: 0.5, y: 0.5 },
    moves: [
      { dx: 36, dy: 12 },
      { dx: 36, dy: 12 },
      { dx: 24, dy: 18 },
    ],
  });
  assert.equal(orbit.steps, 8);
  assert.deepEqual(dragPoints(box, orbit).slice(1), [
    { x: 486, y: 182 },
    { x: 522, y: 194 },
    { x: 546, y: 212 },
  ]);
  const relative = dragPlan({
    moves: [
      { x: 0.4, y: 0.4 },
      { x: 0.6, y: 0.6 },
    ],
  });
  assert.equal(relative.path.length, 2);
  assert.throws(() => dragPlan({}), /exactly one of to, by, or moves/);
  assert.throws(() => dragPlan({ by: { dx: 4, dy: 0 }, to: { x: 0.2, y: 0.2 } }), /exactly one/);
  assert.throws(() => dragPlan({ from: { x: 1.4, y: 0.5 }, by: { dx: 8, dy: 0 } }), /fraction from 0 to 1/);
  assert.throws(
    () => dragPoints(box, dragPlan({ from: { x: 0.9, y: 0.5 }, by: { dx: 80, dy: 0 } })),
    /leaves the target/,
  );
  assert.throws(() => pressPoint({ at: { x: -0.1, y: 0.5 } }), /fraction from 0 to 1/);
}

async function main() {
  planMath();
  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await makeDir("uat-pointer-");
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

    const pass = await runFixture(page, demo, "pointer-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));
    let state = await pageState(page);
    assert.equal(state.orbit, "176,42");
    assert.equal(state.enlarged, "yes");
    assert.equal(state.held, "no");
    assert.equal(state.ups, "4");
    assert.equal(state.scrollX, 0);
    assert.equal(state.scrollY, 0);
    assert.equal(state.pageMoves, "0");

    const aimed = await runFixture(page, demo, "pointer-to.json", outputDir);
    assert.equal(aimed.ok, true, JSON.stringify(aimed.handoff));
    state = await pageState(page);
    assert.equal(state.held, "no");
    assert.equal(state.ups, "1");

    const at = await runFixture(page, demo, "pointer-at.json", outputDir);
    assert.equal(at.ok, true, JSON.stringify(at.handoff));
    state = await pageState(page);
    assert.equal(state.enlarged, "yes");
    assert.equal(state.held, "no");

    const overlay = await runFixture(page, demo, "pointer-overlay.json", outputDir);
    assert.equal(overlay.ok, false);
    assert.match(failedStep(overlay).error, /top element is div#overlay/);
    state = await pageState(page);
    assert.equal(state.downs, "0");
    assert.equal(state.held, "no");

    const disabled = await runFixture(page, demo, "pointer-disabled.json", outputDir);
    assert.equal(disabled.ok, false);
    assert.match(failedStep(disabled).error, /canvas#quiet is disabled/);
    state = await pageState(page);
    assert.equal(state.downs, "0");

    const offscreen = await runFixture(page, demo, "pointer-offscreen.json", outputDir);
    assert.equal(offscreen.ok, false);
    assert.match(failedStep(offscreen).error, /clipped by the viewport on the right/);
    state = await pageState(page);
    assert.equal(state.downs, "0");
    assert.equal(state.scrollX, 0);

    const leave = await runFixture(page, demo, "pointer-leave.json", outputDir);
    assert.equal(leave.ok, false);
    assert.match(failedStep(leave).error, /leaves the target/);
    state = await pageState(page);
    assert.equal(state.downs, "0");
    assert.equal(state.held, "no");

    const release = await runFixture(page, demo, "pointer-release.json", outputDir);
    assert.equal(release.ok, false);
    assert.match(failedStep(release).error, /selector matched nothing: #gone/);
    state = await pageState(page);
    assert.equal(state.gone, false);
    assert.equal(state.downs, "1");
    assert.equal(state.ups, "1");
    assert.equal(state.held, "no");

    const dblOverlay = await runFixture(page, demo, "pointer-dbl-overlay.json", outputDir);
    assert.equal(dblOverlay.ok, false);
    assert.match(failedStep(dblOverlay).error, /top element is div#overlay/);
    state = await pageState(page);
    assert.equal(state.dblclicks, "0");
    assert.equal(state.held, "no");

    const fraction = await runFixture(page, demo, "pointer-bad-fraction.json", outputDir);
    assert.equal(fraction.ok, false);
    assert.match(failedStep(fraction).error, /fraction from 0 to 1/);
    state = await pageState(page);
    assert.equal(state.downs, "0");

    const mode = await runFixture(page, demo, "pointer-mode.json", outputDir);
    assert.equal(mode.ok, false);
    assert.match(failedStep(mode).error, /exactly one of to, by, or moves/);

    const blocked = await loadScenario(path.join(root, "fixtures/demo/pointer-write-blocked.json"));
    assert.throws(() => preflight(blocked, "http://127.0.0.1:9"), /did not opt in with writes: true/);
    const blockedDbl = await loadScenario(path.join(root, "fixtures/demo/pointer-dbl-write-blocked.json"));
    assert.throws(() => preflight(blockedDbl, "http://127.0.0.1:9"), /did not opt in with writes: true/);
    const remote = await loadScenario(path.join(root, "fixtures/demo/pointer-write-blocked.json"));
    remote.writes = true;
    assert.throws(() => preflight(remote, "http://example.invalid"), /write steps run only against a loopback origin/);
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

  const cliDir = await makeDir("uat-pointer-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/pointer-pass.json",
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

    const failDir = await makeDir("uat-pointer-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/pointer-leave.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /leaves the target/);

    const blockedDir = await makeDir("uat-pointer-blocked-");
    const blocked = await runNode([
      "bin/uat.mjs",
      "--scenario",
      "fixtures/demo/pointer-write-blocked.json",
      "--base-url",
      "http://127.0.0.1:9",
      "--browser",
      executable,
      "--output",
      blockedDir,
    ]);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /did not opt in with writes: true/);

    const readOnlyDir = await makeDir("uat-pointer-readonly-");
    const readOnly = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--read-only",
      "--scenario",
      "fixtures/demo/pointer-pass.json",
      "--browser",
      executable,
      "--output",
      readOnlyDir,
    ]);
    assert.equal(readOnly.code, 0, readOnly.stderr || readOnly.stdout);
    const readOnlyReport = JSON.parse(await readFile(path.join(readOnlyDir, "report.json"), "utf8"));
    assert.equal(readOnlyReport.ok, true);
    assert.equal(readOnlyReport.writes, false);
    assert.equal(readOnlyReport.browserExited, true);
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
