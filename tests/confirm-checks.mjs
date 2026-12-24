import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { confirmPlan, dialogDecision } from "../src/confirm.mjs";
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
  })();
  return cleaning;
}

async function runFixture(page, demoServer, name, outputDir, options = {}) {
  const scenario = await loadScenario(path.join(root, "fixtures/demo", name));
  return runScenario(page, scenario, {
    baseUrl: demoServer.baseUrl,
    outputDir,
    timeoutMs: 4000,
    loopback: options.loopback !== false,
    secrets: [],
  });
}

function failedStep(report) {
  return report.steps.find((step) => !step.ok) || null;
}

function planMath() {
  assert.equal(confirmPlan({ do: "click", writes: true, confirm: "Delete this item?" }), "Delete this item?");
  assert.equal(confirmPlan({ do: "click", selector: "#delete" }), null);
  assert.throws(() => confirmPlan({ do: "press", writes: true, confirm: "Delete this item?" }), /allowed only on click/);
  assert.throws(() => confirmPlan({ do: "click", confirm: "Delete this item?" }), /requires writes: true/);

  assert.deepEqual(
    dialogDecision({
      type: "confirm",
      message: "Delete this item?",
      expected: "Delete this item?",
      accepted: false,
      writes: true,
      loopback: true,
    }),
    { accept: true, problem: null },
  );
  assert.equal(
    dialogDecision({
      type: "confirm",
      message: "Delete this item?",
      expected: null,
      accepted: false,
      writes: true,
      loopback: true,
    }).problem,
    "unexpected confirm dialog",
  );
  assert.equal(
    dialogDecision({
      type: "confirm",
      message: "Other?",
      expected: "Delete this item?",
      accepted: false,
      writes: true,
      loopback: true,
    }).problem,
    "confirm message was Other?",
  );
  assert.equal(
    dialogDecision({
      type: "confirm",
      message: "Delete this item?",
      expected: "Delete this item?",
      accepted: true,
      writes: true,
      loopback: true,
    }).problem,
    "extra confirm dialog",
  );
  assert.equal(
    dialogDecision({
      type: "prompt",
      message: "Name?",
      expected: "Name?",
      accepted: false,
      writes: true,
      loopback: true,
    }).problem,
    "prompt dialogs are refused",
  );
  assert.equal(
    dialogDecision({
      type: "confirm",
      message: "Delete this item?",
      expected: "Delete this item?",
      accepted: false,
      writes: false,
      loopback: true,
    }).problem,
    "confirm acceptance runs only in write-enabled loopback mode",
  );
  assert.equal(
    dialogDecision({
      type: "confirm",
      message: "Delete this item?",
      expected: "Delete this item?",
      accepted: false,
      writes: true,
      loopback: false,
    }).problem,
    "confirm acceptance runs only in write-enabled loopback mode",
  );
}

async function main() {
  planMath();
  if (process.env.CONFIRM_MATH_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-confirm-");
  let failure = null;
  try {
    demo = await startDemo();
    session = await openBrowser({ browserPath: executable, headless: true });
    const page = session.page;

    const pass = await runFixture(page, demo, "confirm-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const dismiss = await runFixture(page, demo, "confirm-dismiss.json", outputDir);
    assert.equal(dismiss.ok, false);
    assert.match(failedStep(dismiss).error, /unexpected confirm dialog/);

    const mismatch = await runFixture(page, demo, "confirm-mismatch.json", outputDir);
    assert.equal(mismatch.ok, false);
    assert.match(failedStep(mismatch).error, /confirm message was Delete this item\?/);

    const missing = await runFixture(page, demo, "confirm-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /confirm dialog did not appear/);

    const extra = await runFixture(page, demo, "confirm-extra.json", outputDir);
    assert.equal(extra.ok, false);
    assert.match(failedStep(extra).error, /extra confirm dialog/);

    const prompt = await runFixture(page, demo, "confirm-prompt.json", outputDir);
    assert.equal(prompt.ok, false);
    assert.match(failedStep(prompt).error, /prompt dialogs are refused/);

    const readonly = await runFixture(page, demo, "confirm-readonly.json", outputDir);
    assert.equal(readonly.ok, false);
    assert.match(failedStep(readonly).error, /write step blocked|write-enabled loopback/);

    const remote = await runFixture(page, demo, "confirm-pass.json", outputDir, { loopback: false });
    assert.equal(remote.ok, false);
    assert.match(failedStep(remote).error, /write step blocked|write-enabled loopback/);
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
