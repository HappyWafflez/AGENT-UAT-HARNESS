import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { startDemo } from "../src/demo.mjs";
import { layerPlan, layerProblem } from "../src/layers.mjs";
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

function item(name, index, extra = {}) {
  return {
    key: name,
    name,
    hidden: false,
    svg: "svg:0",
    index,
    unsupported: "",
    contains: "",
    ...extra,
  };
}

function infoOf(backgrounds, foregrounds) {
  return {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    backgrounds,
    foregrounds,
  };
}

function planMath() {
  const plan = layerPlan({ background: " rect.shadow ", foreground: " line.link " });
  assert.deepEqual(plan, { background: "rect.shadow", foreground: "line.link" });
  assert.throws(() => layerPlan({ background: "rect.shadow" }), /foreground is required/);
  assert.throws(() => layerPlan({ foreground: "line.link" }), /background is required/);

  const pass = layerProblem(
    infoOf([item("rect#shadow", 1)], [item("line#link", 2)]),
    plan,
  );
  assert.equal(pass, null);

  const invert = layerProblem(
    infoOf([item("rect#shadow", 2)], [item("line#link", 1)]),
    plan,
  );
  assert.match(invert, /does not precede/);

  const interleaved = layerProblem(
    infoOf(
      [item("rect#shadow-a", 1), item("rect#shadow-b", 3)],
      [item("line#link-a", 2), item("line#link-b", 4)],
    ),
    plan,
  );
  assert.match(interleaved, /rect#shadow-b does not precede line#link-a/);

  const nested = layerProblem(
    infoOf([item("rect#nested-shadow", 2)], [item("line#nested-link", 5)]),
    plan,
  );
  assert.equal(nested, null);

  const roots = layerProblem(
    infoOf(
      [item("rect#left-shadow", 1), item("rect#right-shadow", 1, { svg: "svg:1" })],
      [item("line#left-link", 2), item("line#right-link", 2, { svg: "svg:1" })],
    ),
    plan,
  );
  assert.match(roots, /matches span 2 SVG roots/);

  const raised = layerProblem(
    infoOf([item("rect#raised-shadow", 1, { unsupported: "has z-index 1" })], [item("line#raised-link", 2)]),
    plan,
  );
  assert.match(raised, /has z-index 1/);

  const defs = layerProblem(
    infoOf([item("rect#defs-shadow", 1, { unsupported: "is inside defs" })], [item("line#defs-link", 3)]),
    plan,
  );
  assert.match(defs, /is inside defs/);

  const same = layerProblem(
    infoOf([item("rect#shadow", 1)], [item("rect#shadow", 1)]),
    plan,
  );
  assert.match(same, /both background and foreground/);
}

async function main() {
  planMath();
  if (process.env.PAINT_ORDER_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-paint-order-");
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

    const pass = await runFixture(page, demo, "paint-order-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const invert = await runFixture(page, demo, "paint-order-invert.json", outputDir);
    assert.equal(invert.ok, false);
    assert.match(failedStep(invert).error, /does not precede/);

    const interleave = await runFixture(page, demo, "paint-order-interleave.json", outputDir);
    assert.equal(interleave.ok, false);
    assert.match(failedStep(interleave).error, /does not precede/);

    const roots = await runFixture(page, demo, "paint-order-roots.json", outputDir);
    assert.equal(roots.ok, false);
    assert.match(failedStep(roots).error, /matches span 2 SVG roots/);

    const zindex = await runFixture(page, demo, "paint-order-zindex.json", outputDir);
    assert.equal(zindex.ok, false);
    assert.match(failedStep(zindex).error, /has z-index/);

    const defs = await runFixture(page, demo, "paint-order-defs.json", outputDir);
    assert.equal(defs.ok, false);
    assert.match(failedStep(defs).error, /is inside defs/);

    const missing = await runFixture(page, demo, "paint-order-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /selector matched nothing: #absent/);

    const foregroundMissing = await runFixture(page, demo, "paint-order-foreground-missing.json", outputDir);
    assert.equal(foregroundMissing.ok, false);
    assert.match(failedStep(foregroundMissing).error, /selector matched nothing: #absent/);

    const same = await runFixture(page, demo, "paint-order-same.json", outputDir);
    assert.equal(same.ok, false);
    assert.match(failedStep(same).error, /both background and foreground/);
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

  const cliDir = await makeDir("uat-paint-order-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/paint-order-pass.json",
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

    const failDir = await makeDir("uat-paint-order-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/paint-order-invert.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /does not precede/);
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
