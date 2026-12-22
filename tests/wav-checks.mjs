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
import { parseWav, pcmWav, toneSamples, wavPlan, wavProblem, wavSound } from "../src/wav.mjs";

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

function planMath() {
  const tone = parseWav(pcmWav({ samples: toneSamples() }));
  assert.equal(tone.sampleRate, 16000);
  assert.equal(tone.channels, 1);
  assert.equal(tone.bits, 16);
  assert.equal(tone.durationMs, 200);
  const sound = wavSound(tone);
  assert.equal(sound.silent, false);
  assert.equal(sound.dc, false);
  const plan = wavPlan(
    { path: "/wav/tone.wav", sampleRate: 16000, channels: 1, bits: 16, maxDurationMs: 250 },
    5000,
  );
  assert.equal(wavProblem(tone, plan), "");

  const silence = parseWav(pcmWav({ samples: new Array(3200).fill(0) }));
  assert.equal(wavProblem(silence, plan), "wav is silent");
  const dc = parseWav(pcmWav({ samples: new Array(3200).fill(4000) }));
  assert.equal(wavProblem(dc, plan), "wav is constant DC");

  assert.throws(() => wavPlan({ maxDurationMs: 250 }, 5000), /path is required/);
  assert.throws(() => wavPlan({ path: "/wav/tone.wav" }, 5000), /maxDurationMs/);
  assert.throws(() => parseWav(Buffer.from("not a wav")), /too short|RIFF/);
}

async function main() {
  planMath();
  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await makeDir("uat-wav-");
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

    const pass = await runFixture(page, demo, "wav-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));

    const silence = await runFixture(page, demo, "wav-silence.json", outputDir);
    assert.equal(silence.ok, false);
    assert.match(failedStep(silence).error, /silent/);

    const dc = await runFixture(page, demo, "wav-dc.json", outputDir);
    assert.equal(dc.ok, false);
    assert.match(failedStep(dc).error, /constant DC/);

    const format = await runFixture(page, demo, "wav-format.json", outputDir);
    assert.equal(format.ok, false);
    assert.match(failedStep(format).error, /sample rate was 16000/);

    const duration = await runFixture(page, demo, "wav-duration.json", outputDir);
    assert.equal(duration.ok, false);
    assert.match(failedStep(duration).error, /duration was 500 ms/);

    const redirect = await runFixture(page, demo, "wav-redirect.json", outputDir);
    assert.equal(redirect.ok, false);
    assert.match(failedStep(redirect).error, /refused a redirect/);

    const cross = await runFixture(page, demo, "wav-cross.json", outputDir);
    assert.equal(cross.ok, false);
    assert.match(failedStep(cross).error, /left the configured origin/);
    assert.equal(String(failedStep(cross).error).includes("example.invalid"), false);

    const bytes = await runFixture(page, demo, "wav-bytes.json", outputDir);
    assert.equal(bytes.ok, false);
    assert.match(failedStep(bytes).error, /maxBytes/);

    const missing = await runFixture(page, demo, "wav-missing.json", outputDir);
    assert.equal(missing.ok, false);
    assert.match(failedStep(missing).error, /status 404/);

    const timed = await runFixture(page, demo, "wav-timeout.json", outputDir);
    assert.equal(timed.ok, false);
    assert.match(failedStep(timed).error, /timed out/);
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

  const cliDir = await makeDir("uat-wav-cli-");
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/wav-pass.json",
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
    const dumped = JSON.stringify(passReport);
    assert.equal(dumped.includes("RIFF"), false);
    assert.equal(/https?:\/\//.test(dumped), false);

    const failDir = await makeDir("uat-wav-fail-");
    const failCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/wav-dc.json",
      "--browser",
      executable,
      "--output",
      failDir,
    ]);
    assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
    const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
    assert.equal(failReport.ok, false);
    assert.equal(failReport.browserExited, true);
    assert.match(failReport.handoff.detail, /constant DC/);
    assert.equal(/https?:\/\//.test(JSON.stringify(failReport)), false);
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
