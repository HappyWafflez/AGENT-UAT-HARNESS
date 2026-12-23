import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { insidePlan, rectInset, rectInsideProblem } from "../src/inside.mjs";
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

function rectPoints(x, y, width, height) {
  return [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
}

function roundedRectPoints(x, y, width, height, rx, ry) {
  const points = [];
  const corners = [
    { cx: x + width - rx, cy: y + ry, start: -Math.PI / 2, end: 0 },
    { cx: x + width - rx, cy: y + height - ry, start: 0, end: Math.PI / 2 },
    { cx: x + rx, cy: y + height - ry, start: Math.PI / 2, end: Math.PI },
    { cx: x + rx, cy: y + ry, start: Math.PI, end: (Math.PI * 3) / 2 },
  ];
  for (const corner of corners) {
    for (let i = 0; i <= 8; i += 1) {
      const angle = corner.start + ((corner.end - corner.start) * i) / 8;
      points.push({
        x: corner.cx + rx * Math.cos(angle),
        y: corner.cy + ry * Math.sin(angle),
      });
    }
  }
  return points;
}

function rotatePoints(points, cx, cy, degrees) {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return points.map((point) => {
    const dx = point.x - cx;
    const dy = point.y - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  });
}

function planMath() {
  const plan = insidePlan({ selector: " rect.mark ", polygon: " polygon.badge ", inset: 4 });
  assert.deepEqual(plan, { selector: "rect.mark", polygon: "polygon.badge", other: "polygon.badge", inset: 4 });
  assert.equal(insidePlan({ selector: "rect.mark", polygon: "polygon.badge" }).inset, 0);
  assert.throws(() => insidePlan({ selector: "rect.mark" }), /polygon is required/);
  assert.throws(() => insidePlan({ selector: "rect.mark", polygon: "polygon.badge", inset: -1 }), /inset must be a finite number/);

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
  const pass = rectInset({ points: rectPoints(48, 40, 64, 40), stroke: 4 }, badge);
  assert.equal(pass.inside, true);
  assert.ok(pass.inset >= 4, `pass inset was ${pass.inset}`);

  const tight = rectInset({ points: rectPoints(24, 40, 40, 40), stroke: 4 }, badge);
  assert.equal(tight.inside, true);
  assert.ok(tight.inset < 4, `tight inset was ${tight.inset}`);

  const outside = rectInset({ points: rectPoints(120, 40, 40, 40), stroke: 4 }, badge);
  assert.equal(outside.inside, false);

  const stroke = rectInset({ points: rectPoints(22, 40, 40, 40), stroke: 8 }, { ...badge, stroke: 0 });
  assert.equal(stroke.inside, false);

  const chamfer = {
    kind: "polygon",
    fill: "rgb(217, 228, 242)",
    stroke: 0,
    points: [
      { x: 36, y: 20 },
      { x: 140, y: 20 },
      { x: 140, y: 100 },
      { x: 20, y: 100 },
      { x: 20, y: 36 },
    ],
  };
  const sharpCorner = rectInset({ points: rectPoints(24, 24, 48, 48), stroke: 0 }, chamfer);
  assert.equal(sharpCorner.inside, false);
  const rounded = rectInset(
    { samples: roundedRectPoints(24, 24, 48, 48, 20, 20), stroke: 0 },
    chamfer,
  );
  assert.equal(rounded.inside, true, `rounded inset was ${rounded.inset}`);

  const rotated = rectInset(
    { points: rotatePoints(rectPoints(48, 40, 64, 40), 80, 60, 20), stroke: 4 },
    badge,
  );
  assert.equal(rotated.inside, true, `rotated inset was ${rotated.inset}`);

  const trap = {
    kind: "polygon",
    fill: "rgb(217, 228, 242)",
    stroke: 0,
    points: [
      { x: 50, y: 16 },
      { x: 170, y: 16 },
      { x: 204, y: 124 },
      { x: 16, y: 124 },
    ],
  };
  const view = {
    kind: "polygon",
    fill: "rgb(255, 255, 255)",
    stroke: 0,
    points: [
      { x: 0, y: 0 },
      { x: 220, y: 0 },
      { x: 220, y: 140 },
      { x: 0, y: 140 },
    ],
  };
  const plate = { points: rectPoints(24, 28, 172, 22), stroke: 0 };
  assert.equal(rectInset(plate, view).inside, true);
  assert.equal(rectInset(plate, trap).inside, false);
  const fit = { samples: roundedRectPoints(70, 48, 80, 22, 4, 4), stroke: 0 };
  assert.equal(rectInset(fit, trap).inside, true);

  const info = {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    items: [{
      name: "rect#out-mark",
      tag: "rect",
      hidden: false,
      failed: "",
      kind: "polygon",
      stroke: 4,
      points: rectPoints(120, 40, 40, 40),
    }],
    others: [{ name: "polygon#out-badge", tag: "polygon", hidden: false, failed: "", ...badge }],
  };
  assert.match(rectInsideProblem(info, insidePlan({ selector: "#out-mark", polygon: "#out-badge", inset: 4 })), /is outside/);

  const hollow = {
    ...info,
    items: [{
      name: "rect#hollow-mark",
      tag: "rect",
      hidden: false,
      failed: "",
      kind: "polygon",
      stroke: 4,
      points: rectPoints(48, 40, 64, 40),
    }],
    others: [{ name: "polygon#hollow-badge", tag: "polygon", hidden: false, failed: "", ...badge, fill: "none" }],
  };
  assert.match(rectInsideProblem(hollow, insidePlan({ selector: "#hollow-mark", polygon: "#hollow-badge", inset: 4 })), /not a filled polygon/);

  const notRect = {
    ...info,
    items: [{ name: "polygon#pass-badge", tag: "polygon", hidden: false, failed: "", ...badge }],
  };
  assert.match(rectInsideProblem(notRect, insidePlan({ selector: "#pass-badge", polygon: "#pass-badge", inset: 0 })), /is not a rect/);
}

async function main() {
  planMath();
  if (process.env.RECT_INSIDE_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-rect-inside-");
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

    const pass = await runFixture(page, demo, "rect-inside-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const outside = await runFixture(page, demo, "rect-inside-outside.json", outputDir);
    assert.equal(outside.ok, false);
    assert.match(failedStep(outside).error, /is outside/);

    const inset = await runFixture(page, demo, "rect-inside-inset.json", outputDir);
    assert.equal(inset.ok, false);
    assert.match(failedStep(inset).error, /inset is .* and needs 4px/);

    const stroke = await runFixture(page, demo, "rect-inside-stroke.json", outputDir);
    assert.equal(stroke.ok, false);
    assert.match(failedStep(stroke).error, /is outside/);

    const plate = await runFixture(page, demo, "rect-inside-plate.json", outputDir);
    assert.equal(plate.ok, false);
    assert.match(failedStep(plate).error, /is outside/);

    const separation = await runFixture(page, demo, "rect-inside-separation.json", outputDir);
    assert.equal(separation.ok, false);
    assert.match(failedStep(separation).error, /painted outlines overlap/);

    const fill = await runFixture(page, demo, "rect-inside-fill.json", outputDir);
    assert.equal(fill.ok, false);
    assert.match(failedStep(fill).error, /not a filled polygon/);

    const missing = await runFixture(page, demo, "rect-inside-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const polygonMissing = await runFixture(page, demo, "rect-inside-polygon-missing.json", outputDir);
    assert.equal(polygonMissing.ok, false);
    assert.match(failedStep(polygonMissing).error, /selector matched nothing: #absent/);

    const badInset = await runFixture(page, demo, "rect-inside-inset-bad.json", outputDir);
    assert.equal(badInset.ok, false);
    assert.match(failedStep(badInset).error, /inset must be a finite number from 0 to 10000/);

    const notRect = await runFixture(page, demo, "rect-inside-not-rect.json", outputDir);
    assert.equal(notRect.ok, false);
    assert.match(failedStep(notRect).error, /is not a rect/);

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

  const cliDir = await makeDir("uat-rect-inside-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/rect-inside-pass.json",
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

    const failDir = await makeDir("uat-rect-inside-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/rect-inside-plate.json",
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
