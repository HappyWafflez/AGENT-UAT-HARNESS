import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, descendants, isAlive, openBrowser } from "../src/browser.mjs";
import { cleanupSteps, stepWrites } from "../src/cleanup.mjs";
import { startDemo } from "../src/demo.mjs";
import { runScenario } from "../src/run.mjs";
import { loadScenario, preflight, redact, resolveSecrets } from "../src/scenario.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ownedDirs = new Set();
const fixtureCode = "teardown-secret-value";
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

function runNode(args, timeoutMs = 30000, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env });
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
  const resolved = resolveSecrets(scenario);
  scenario.steps = resolved.steps;
  scenario.cleanup = resolved.cleanup;
  return runScenario(page, scenario, {
    baseUrl: demoServer.baseUrl,
    outputDir,
    timeoutMs,
    loopback: true,
    secrets: resolved.secrets,
  });
}

function failedStep(report) {
  return report.steps.find((step) => !step.ok) || null;
}

function planChecks() {
  assert.deepEqual(cleanupSteps({}), []);
  assert.equal(stepWrites({ do: "click", writes: true }), true);
  assert.equal(stepWrites({ do: "click" }), false);
  assert.equal(stepWrites({ do: "click" }, true), true);
  assert.throws(() => cleanupSteps({ cleanup: "sign-out" }), /cleanup must be an array/);
  assert.throws(() => cleanupSteps({ cleanup: [] }), /at least one step/);
  assert.throws(
    () => cleanupSteps({ cleanup: [{ id: "sign-out", do: "click", selector: "#sign-out", writes: true }] }),
    /signed-out assertion/,
  );
  assert.throws(
    () =>
      cleanupSteps({
        cleanup: [
          { id: "sign-out", do: "click", selector: "#sign-out" },
          { id: "signed-out", do: "assertText", selector: "#session", text: "Signed out" },
        ],
      }),
    /must set writes: true/,
  );
  assert.throws(
    () =>
      cleanupSteps({
        cleanup: [
          { id: "type", do: "fill", selector: "#name", text: "nope" },
          { id: "signed-out", do: "assertText", selector: "#session", text: "Signed out" },
        ],
      }),
    /does not allow fill/,
  );
}

async function loadChecks() {
  process.env.UAT_TEARDOWN_CODE = fixtureCode;
  const pass = await loadScenario(path.join(root, "fixtures/demo/teardown-pass.json"));
  preflight(pass, "http://127.0.0.1:9");
  const resolved = resolveSecrets(pass);
  assert.equal(resolved.steps.find((step) => step.id === "code").text, fixtureCode);
  assert.equal(redact(`code ${fixtureCode}`, resolved.secrets), "code [redacted]");

  const blocked = await loadScenario(path.join(root, "fixtures/demo/teardown-write-blocked.json"));
  assert.throws(() => preflight(blocked, "http://127.0.0.1:9"), /did not opt in with writes: true/);
  const remote = await loadScenario(path.join(root, "fixtures/demo/teardown-pass.json"));
  assert.throws(() => preflight(remote, "http://example.invalid"), /write steps run only against a loopback origin/);

  await assert.rejects(
    () => loadScenario(path.join(root, "fixtures/demo/teardown-click-writes.json")),
    /must set writes: true/,
  );
  await assert.rejects(
    () => loadScenario(path.join(root, "fixtures/demo/teardown-fill.json")),
    /does not allow fill/,
  );
  await assert.rejects(
    () => loadScenario(path.join(root, "fixtures/demo/teardown-missing-assert.json")),
    /signed-out assertion/,
  );
  await assert.rejects(
    () => loadScenario(path.join(root, "fixtures/demo/teardown-too-many.json")),
    /at most 8 steps/,
  );

  const readonly = await loadScenario(path.join(root, "fixtures/demo/readonly.json"));
  assert.deepEqual(readonly.cleanup, []);
  preflight(readonly, "http://127.0.0.1:9");
}

async function main() {
  planChecks();
  await loadChecks();
  if (process.env.TEARDOWN_PLAN_ONLY === "1") return;

  const executable = browserPath();
  const outputDir = await makeDir("uat-teardown-");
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

    const pass = await runFixture(page, demo, "teardown-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff || pass.cleanup));
    assert.equal(pass.cleanup.ok, true);
    assert.equal(pass.cleanup.skipped, false);
    assert.equal(await page.locator("#session").innerText(), "Signed out");
    assert.equal(JSON.stringify(pass).includes(fixtureCode), false);

    const failed = await runFixture(page, demo, "teardown-fail.json", outputDir);
    assert.equal(failed.ok, false);
    assert.equal(failed.handoff.step, "missing");
    assert.match(failed.handoff.detail, /text was Ready/);
    assert.equal(failed.cleanup.ok, true);
    assert.equal(await page.locator("#session").innerText(), "Signed out");
    assert.equal(failedStep(failed).id, "missing");

    const cleanupFail = await runFixture(page, demo, "teardown-cleanup-fail.json", outputDir);
    assert.equal(cleanupFail.ok, false);
    assert.equal(cleanupFail.steps.every((step) => step.ok), true);
    assert.equal(cleanupFail.cleanup.ok, false);
    assert.match(String(cleanupFail.cleanup.error), /text was Signed in/, JSON.stringify(cleanupFail.cleanup));
    assert.equal(cleanupFail.handoff.step, "signed-out");
    assert.equal(await page.locator("#session").innerText(), "Signed in");

    const offOrigin = await runFixture(page, demo, "teardown-off-origin.json", outputDir);
    assert.equal(offOrigin.ok, false);
    assert.equal(offOrigin.steps.every((step) => step.ok), true);
    assert.equal(offOrigin.cleanup.ok, false);
    assert.match(offOrigin.cleanup.error, /navigation left the configured origin/);
    assert.equal(await page.locator("#session").innerText(), "Signed in");

    const cancelled = await runFixture(page, demo, "teardown-fail.json", outputDir);
    assert.equal(cancelled.handoff.step, "missing");
    const skipped = await runScenario(page, await (async () => {
      const scenario = await loadScenario(path.join(root, "fixtures/demo/teardown-pass.json"));
      const resolved = resolveSecrets(scenario);
      scenario.steps = resolved.steps;
      scenario.cleanup = resolved.cleanup;
      return scenario;
    })(), {
      baseUrl: demo.baseUrl,
      outputDir,
      timeoutMs: 5000,
      loopback: true,
      secrets: [fixtureCode],
      cancelled: () => true,
    });
    assert.equal(skipped.ok, false);
    assert.equal(skipped.cleanup.skipped, true);
    assert.match(skipped.cleanup.error, /interrupted/);

    const readonly = await runFixture(page, demo, "readonly.json", outputDir);
    assert.equal(readonly.ok, true, JSON.stringify(readonly.handoff));
    assert.equal(readonly.cleanup, undefined);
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

  const env = { ...process.env, UAT_TEARDOWN_CODE: fixtureCode };
  const cliDir = await makeDir("uat-teardown-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/teardown-pass.json",
      "--browser",
      executable,
      "--timeout",
      "5000",
      "--output",
      cliDir,
    ], 30000, env);
    assert.equal(passCli.code, 0, passCli.stderr || passCli.stdout);
    const passReport = JSON.parse(await readFile(path.join(cliDir, "report.json"), "utf8"));
    assert.equal(passReport.ok, true);
    assert.equal(passReport.cleanup.ok, true);
    assert.equal(passReport.browserExited, true);
    assert.equal(passReport.writes, true);
    assert.equal(JSON.stringify(passReport).includes(fixtureCode), false);

    const failDir = await makeDir("uat-teardown-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/teardown-fail.json",
      "--browser",
      executable,
      "--timeout",
      "5000",
      "--output",
      failDir,
    ], 30000, env);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.handoff.step, "missing");
    assert.equal(failReport.cleanup.ok, true);
    assert.equal(failReport.browserExited, true);

    const cleanupDir = await makeDir("uat-teardown-cleanup-");
    const cleanupCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/teardown-cleanup-fail.json",
      "--browser",
      executable,
      "--timeout",
      "5000",
      "--output",
      cleanupDir,
    ], 30000, env);
    assert.equal(cleanupCli.code, 1, cleanupCli.stderr || cleanupCli.stdout);
    const cleanupReport = JSON.parse(await readFile(path.join(cleanupDir, "report.json"), "utf8"));
    assert.equal(cleanupReport.ok, false);
    assert.equal(cleanupReport.cleanup.ok, false);
    assert.match(cleanupReport.cleanup.error, /text was Signed in/);
    assert.equal(cleanupReport.browserExited, true);

    const blockedDir = await makeDir("uat-teardown-blocked-");
    const blocked = await runNode([
      "bin/uat.mjs",
      "--scenario",
      "fixtures/demo/teardown-write-blocked.json",
      "--base-url",
      "http://127.0.0.1:9",
      "--browser",
      executable,
      "--output",
      blockedDir,
    ], 30000, env);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /did not opt in with writes: true/);

    const readOnlyDir = await makeDir("uat-teardown-readonly-");
    const readOnly = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--read-only",
      "--scenario",
      "fixtures/demo/teardown-pass.json",
      "--browser",
      executable,
      "--output",
      readOnlyDir,
    ], 30000, env);
    assert.equal(readOnly.code, 1);
    assert.match(readOnly.stderr, /did not opt in with writes: true/);

    const remoteDir = await makeDir("uat-teardown-remote-");
    const remote = await runNode([
      "bin/uat.mjs",
      "--scenario",
      "fixtures/demo/teardown-pass.json",
      "--base-url",
      "http://example.invalid",
      "--browser",
      executable,
      "--output",
      remoteDir,
    ], 30000, env);
    assert.equal(remote.code, 1);
    assert.match(remote.stderr, /write steps run only against a loopback origin/);

    const interruptDir = await makeDir("uat-teardown-interrupt-");
    const interrupt = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "bin/uat.mjs",
          "--demo",
          "--scenario",
          "fixtures/demo/teardown-wait.json",
          "--browser",
          executable,
          "--timeout",
          "5000",
          "--output",
          interruptDir,
        ],
        { cwd: root, env },
      );
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("interrupt run timed out"));
      }, 20000);
      setTimeout(() => {
        child.kill("SIGINT");
      }, 2500);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code });
      });
    });
    assert.equal(interrupt.code, 130);
    const interruptReport = JSON.parse(await readFile(path.join(interruptDir, "report.json"), "utf8"));
    assert.equal(interruptReport.browserExited, true);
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
