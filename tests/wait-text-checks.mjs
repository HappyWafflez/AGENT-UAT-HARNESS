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

async function main() {
  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await makeDir("uat-wait-text-");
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

    const late = await runFixture(page, demo, "text-late.json", outputDir);
    assert.equal(late.ok, true, JSON.stringify(late.handoff));
    assert.ok(late.steps.at(-1).ms >= 300, `late text returned too soon: ${late.steps.at(-1).ms}`);

    const textStart = Date.now();
    const missing = await runFixture(page, demo, "text-timeout.json", outputDir);
    const textElapsed = Date.now() - textStart;
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /Timeout|timed out|waiting for locator/i);
    assert.ok(textElapsed < 8000, `assertText ignored the runner timeout: ${textElapsed}ms`);
    assert.ok(textElapsed >= 1500, `assertText failed too soon: ${textElapsed}ms`);

    const stillHere = await runFixture(page, demo, "wait-url.json", outputDir, 5000);
    assert.equal(stillHere.ok, true, JSON.stringify(stillHere.handoff));
    const landed = stillHere.steps.find((step) => step.id === "landed");
    assert.ok(landed.ms >= 500, `URL wait returned before navigation: ${landed.ms}ms`);

    const includes = await runFixture(page, demo, "wait-url-includes.json", outputDir);
    assert.equal(includes.ok, true, JSON.stringify(includes.handoff));

    const thenGoto = await runFixture(page, demo, "wait-url-then-goto.json", outputDir);
    assert.equal(thenGoto.ok, true, JSON.stringify(thenGoto.handoff));

    const urlStart = Date.now();
    const urlTimeout = await runFixture(page, demo, "wait-url-timeout.json", outputDir);
    const urlElapsed = Date.now() - urlStart;
    assert.equal(urlTimeout.ok, false);
    assert.match(failedStep(urlTimeout).error, /path was/);
    assert.ok(urlElapsed < 6000, `URL wait ignored the step timeout: ${urlElapsed}ms`);
    assert.ok(urlElapsed >= 1200, `URL wait failed too soon: ${urlElapsed}ms`);

    const mixed = await runFixture(page, demo, "wait-url-mixed.json", outputDir);
    assert.equal(mixed.ok, false);
    assert.match(failedStep(mixed).error, /not both/);

    const race = await loadScenario(path.join(root, "fixtures/demo/wait-url.json"));
    race.steps = [
      { id: "open", do: "goto", path: "/nav.html" },
      { id: "continue", do: "click", selector: "#continue" },
      { id: "here", do: "assertUrl", pathname: "/nav.html" },
    ];
    const raced = await runScenario(page, race, {
      baseUrl: demo.baseUrl,
      outputDir,
      timeoutMs: 400,
      loopback: true,
      secrets: [],
    });
    assert.equal(raced.ok, true, JSON.stringify(raced.handoff));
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

  const cliDir = await makeDir("uat-wait-text-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/wait-url-then-goto.json",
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

    const failDir = await makeDir("uat-wait-text-fail-");
    const failStart = Date.now();
    const failCli = await runNode(
      [
        "bin/uat.mjs",
        "--demo",
        "--scenario",
        "fixtures/demo/text-missing.json",
        "--browser",
        executable,
        "--timeout",
        "2000",
        "--output",
        failDir,
      ],
      15000,
    );
    const failElapsed = Date.now() - failStart;
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.ok(failElapsed < 10000, `CLI assertText ignored --timeout: ${failElapsed}ms`);
    assert.match(failReport.handoff.detail, /Timeout|timed out|waiting for locator/i);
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
