import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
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

async function runFixture(page, demoServer, name, outputDir, timeoutMs = 4000) {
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

async function main() {
  const executable = browserPath();
  const outputDir = await makeDir("uat-svg-text-");
  let failure = null;
  try {
    demo = await startDemo();
    session = await openBrowser({ browserPath: executable, headless: true });
    const page = session.page;

    const pass = await runFixture(page, demo, "svg-text-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const hidden = await runFixture(page, demo, "svg-text-hidden.json", outputDir);
    assert.equal(hidden.ok, false);
    assert.match(failedStep(hidden).error, /SVG text is hidden/);

    const invisible = await runFixture(page, demo, "svg-text-invisible.json", outputDir);
    assert.equal(invisible.ok, false);
    assert.match(failedStep(invisible).error, /SVG text is invisible/);

    const metadata = await runFixture(page, demo, "svg-text-metadata.json", outputDir);
    assert.equal(metadata.ok, false);
    assert.match(failedStep(metadata).error, /SVG metadata/);

    const mismatch = await runFixture(page, demo, "svg-text-mismatch.json", outputDir);
    assert.equal(mismatch.ok, false);
    assert.match(failedStep(mismatch).error, /text was North wing/);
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
