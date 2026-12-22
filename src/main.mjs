import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, openBrowser } from "./browser.mjs";
import { startDemo } from "./demo.mjs";
import { applyReviewedPatch } from "./patch.mjs";
import { writeReport } from "./report.mjs";
import { runScenario } from "./run.mjs";
import { isLoopback, loadScenario, preflight, resolveSecrets } from "./scenario.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoScenario = path.resolve(here, "../fixtures/demo/scenario.json");

function parseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--demo") out.demo = true;
    else if (arg === "--read-only") out.readOnly = true;
    else if (arg === "--apply") out.apply = true;
    else if (arg === "patch") out.command = "patch";
    else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`missing value for ${arg}`);
      }
      out[key] = value;
      index += 1;
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  return out;
}

function flag(args, name, fallback = "") {
  return args[name] === undefined ? fallback : args[name];
}

export async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (args.command === "patch") return patchCommand(args);

  const session = { browser: null, demo: null };
  let report = null;
  let outputDir = "";
  let disposing = null;
  const dispose = () => {
    if (!disposing) disposing = disposeOnce();
    return disposing;
  };
  const disposeOnce = async () => {
    const browserResult = session.browser
      ? await closeBrowser(session.browser)
      : { exited: true, pids: [] };
    session.browser = null;
    if (session.demo) {
      await session.demo.close();
      session.demo = null;
    }
    if (!report && outputDir) {
      report = {
        name: "run",
        ok: false,
        writes: false,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        steps: [],
        handoff: {
          status: "failed",
          step: "interrupt",
          detail: "stopped before the run finished",
          patchApplied: false,
        },
      };
    }
    if (report && outputDir) {
      report.browserExited = browserResult.exited;
      report.browserPids = browserResult.pids;
      if (!browserResult.exited) {
        report.ok = false;
        report.handoff = {
          status: "failed",
          step: "cleanup",
          detail: "browser process still running",
          patchApplied: false,
        };
      }
      await writeReport(outputDir, report);
    }
    return browserResult;
  };
  let code = 1;
  let shuttingDown = null;
  const shutdown = (next) => {
    if (!shuttingDown) {
      shuttingDown = (async () => {
        try {
          await dispose();
        } catch {
          /* still exit */
        }
        process.exit(next);
      })();
    }
    return shuttingDown;
  };
  process.once("SIGINT", () => {
    void shutdown(130);
  });
  process.once("SIGTERM", () => {
    void shutdown(143);
  });

  try {
    if (args.demo) {
      session.demo = await startDemo();
    }
    const scenarioFile = flag(args, "scenario", args.demo ? demoScenario : "");
    const baseUrl = flag(args, "base-url", session.demo ? session.demo.baseUrl : "");
    const browserPath = flag(args, "browser");
    outputDir = path.resolve(flag(args, "output", path.resolve("results")));
    const timeoutMs = Number(flag(args, "timeout", "15000"));
    if (!scenarioFile) throw new Error("pass --scenario or --demo");
    if (!baseUrl) throw new Error("pass --base-url or --demo");
    if (!browserPath) throw new Error("pass --browser with a Chromium-family executable");
    const scenario = await loadScenario(path.resolve(scenarioFile));
    if (args.readOnly) scenario.writes = false;
    preflight(scenario, baseUrl);
    const { steps, cleanup, secrets } = resolveSecrets(scenario);
    scenario.steps = steps;
    scenario.cleanup = cleanup;
    session.browser = await openBrowser({
      browserPath,
      headless: flag(args, "headed") !== "true",
    });
    report = await runScenario(session.browser.page, scenario, {
      baseUrl,
      outputDir,
      timeoutMs,
      loopback: isLoopback(baseUrl),
      secrets,
      cancelled: () => Boolean(shuttingDown),
    });
    code = report.ok ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    report = {
      name: "run",
      ok: false,
      writes: false,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      steps: [],
      handoff: {
        status: "failed",
        step: "startup",
        detail: message,
        patchApplied: false,
      },
      browserExited: true,
      browserPids: [],
    };
    code = 1;
  }
  const closed = await dispose();
  if (report && closed && closed.exited === false) code = 1;
  if (!shuttingDown) {
    console.log(JSON.stringify({ ok: code === 0, report: outputDir ? path.join(outputDir, "report.json") : "" }));
  }
  return code;
}

function patchCommand(args) {
  if (!args.apply) {
    console.error("pass --apply to commit a reviewed patch; this does not push or open a pull request");
    return 1;
  }
  try {
    const result = applyReviewedPatch({
      repo: flag(args, "repo"),
      patch: flag(args, "patch"),
      branch: flag(args, "branch"),
      message: flag(args, "message"),
    });
    console.log(JSON.stringify(result));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
