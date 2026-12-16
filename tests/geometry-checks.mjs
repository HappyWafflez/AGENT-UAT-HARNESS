import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeBrowser, openBrowser } from "../src/browser.mjs";
import {
  aaMinimum,
  compositePair,
  contrastProblem,
  contrastRatio,
  contrastTarget,
  imageKind,
} from "../src/contrast.mjs";
import { startDemo } from "../src/demo.mjs";
import { runScenario } from "../src/run.mjs";
import { loadScenario } from "../src/scenario.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

async function runFixture(page, demo, name, outputDir) {
  const scenario = await loadScenario(path.join(root, "fixtures/demo", name));
  return runScenario(page, scenario, {
    baseUrl: demo.baseUrl,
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
    clicks: document.getElementById("clicks").textContent,
    moves: document.documentElement.dataset.moves,
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    hidden: document.getElementById("secret").hidden,
    disabled: document.getElementById("disabled").disabled,
    aria: document.getElementById("quiet").getAttribute("aria-disabled"),
  }));
}

function contrastInfo(items) {
  return {
    missing: false,
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    items: items.map((item) => ({
      name: "p#sample",
      kind: "text",
      hidden: false,
      inactive: false,
      badField: false,
      noPlaceholder: false,
      noText: false,
      showingPlaceholder: false,
      offscreen: false,
      foregroundUnparsed: false,
      textClip: false,
      fontSize: 16,
      fontWeight: 400,
      front: null,
      behind: null,
      clip: { x: 0, y: 0, width: 8, height: 8 },
      ...item,
    })),
  };
}

function solidLayer(label, color, image = "none") {
  return {
    label,
    backgroundColor: color,
    backgroundImage: image,
    opacity: "1",
    blend: "normal",
    filter: "none",
    backdrop: "none",
    mask: "none",
    backgroundClip: "border-box",
    host: true,
  };
}

function swatch(background, foreground, backgroundCount, foregroundCount) {
  const pixels = [];
  for (let index = 0; index < backgroundCount; index += 1) pixels.push([background, background, background, 255]);
  for (let index = 0; index < foregroundCount; index += 1) pixels.push([foreground, foreground, foreground, 255]);
  return { pixels };
}

function contrastMath() {
  assert.equal(aaMinimum(16, 400), 4.5);
  assert.equal(aaMinimum(24, 400), 3);
  assert.equal(aaMinimum(19, 700), 3);
  assert.equal(aaMinimum(19, 400), 4.5);
  assert.equal(aaMinimum(18.66, 700), 3);
  assert.equal(aaMinimum(18.65, 700), 4.5);
  assert.equal(aaMinimum(18.66, 600), 4.5);
  assert.ok(Math.abs(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }) - 21) < 0.01);
  const faded = compositePair(
    [
      { backgroundColor: "rgb(255, 255, 255)", opacity: "0.35" },
      { backgroundColor: "rgb(0, 0, 0)", opacity: "1" },
    ],
    { r: 0, g: 0, b: 0, a: 1 },
  );
  assert.ok(Math.abs(faded.background.r - 89.25) < 0.01);
  assert.equal(imageKind("none"), "none");
  assert.equal(imageKind("linear-gradient(#fff, #000)"), "gradient");
  assert.equal(imageKind('url("data:image/svg+xml,a")'), "image");
  assert.deepEqual(contrastTarget({ selector: " input#name::placeholder " }), {
    selector: "input#name",
    pseudo: "placeholder",
  });
  assert.throws(() => contrastTarget({ selector: "a#open", pseudo: "before" }), /pseudo must be placeholder/);
  assert.throws(() => contrastTarget({ selector: "input::placeholder span" }), /must be the selector suffix/);

  const pass = contrastProblem(
    contrastInfo([{ foreground: "rgb(0, 0, 0)", layers: [solidLayer("p#sample", "rgb(255, 255, 255)")] }]),
    [swatch(255, 0, 80, 16)],
  );
  assert.equal(pass, null);
  const low = contrastProblem(
    contrastInfo([{
      name: "a#faint",
      foreground: "rgb(154, 154, 154)",
      layers: [solidLayer("a#faint", "rgb(255, 255, 255)")],
    }]),
    [swatch(255, 154, 80, 16)],
  );
  assert.match(low, /a#faint text contrast is \d+\.\d+:1 and AA needs 4\.50:1 at 16px weight 400/);
  assert.doesNotMatch(low, /inconclusive/);
  const gradient = contrastProblem(
    contrastInfo([{
      name: "div#band",
      foreground: "rgb(0, 0, 0)",
      layers: [solidLayer("div#band", "rgb(255, 255, 255)", "linear-gradient(#fff, #000)")],
    }]),
    [swatch(255, 0, 80, 16)],
  );
  assert.match(gradient, /inconclusive: gradient background on div#band/);
  assert.doesNotMatch(gradient, /\d+\.\d+:1/);
  const inactive = contrastProblem(
    contrastInfo([{ name: "button#off", inactive: true, foreground: "rgb(255, 255, 255)", layers: [solidLayer("button#off", "rgb(11, 58, 130)")] }]),
    [swatch(11, 255, 80, 16)],
  );
  assert.match(inactive, /button#off is inactive and was not measured/);
  assert.doesNotMatch(inactive, /\d+\.\d+:1/);
}

function noRatio(error) {
  assert.doesNotMatch(error, /\d+\.\d+:1/);
}

async function contrastState(page) {
  return page.evaluate(() => ({
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    moves: document.documentElement.dataset.moves,
  }));
}

async function main() {
  contrastMath();
  const executable = browserPath();
  const before = headlessLines();
  const outputDir = await mkdtemp(path.join(tmpdir(), "uat-geometry-"));
  let demo = null;
  let session = null;
  let failure = null;
  try {
    demo = await startDemo();
    session = await openBrowser({ browserPath: executable, headless: true });
    const page = session.page;
    const viewport = await runFixture(page, demo, "geometry-viewport.json", outputDir);
    assert.equal(viewport.ok, true, JSON.stringify(viewport.handoff));

    const pass = await runFixture(page, demo, "geometry-pass.json", outputDir);
    assert.equal(pass.ok, true, JSON.stringify(pass.handoff));
    const shot = await stat(path.join(outputDir, "in-view.png"));
    assert.ok(shot.size > 1000);
    let state = await pageState(page);
    assert.equal(state.clicks, "1");
    assert.equal(state.moves, "0");
    assert.equal(state.scrollX, 0);
    assert.equal(state.scrollY, 0);

    const clipped = await runFixture(page, demo, "geometry-viewport-clip.json", outputDir);
    assert.equal(clipped.ok, false);
    assert.match(failedStep(clipped).error, /clipped by the viewport on the right/);
    assert.match(failedStep(clipped).error, /1600,80/);

    const nested = await runFixture(page, demo, "geometry-nested-clip.json", outputDir);
    assert.equal(nested.ok, false);
    assert.match(failedStep(nested).error, /clipped horizontally by div#clip-pane/);
    assert.doesNotMatch(failedStep(nested).error, /NaN/);

    const overlay = await runFixture(page, demo, "geometry-overlay.json", outputDir);
    assert.equal(overlay.ok, false);
    assert.match(failedStep(overlay).error, /top element is svg#badge > rect/);
    assert.doesNotMatch(failedStep(overlay).error, /SVGAnimatedString/);
    state = await pageState(page);
    assert.equal(state.clicks, "0");
    assert.equal(state.moves, "0");

    const disabled = await runFixture(page, demo, "geometry-disabled.json", outputDir);
    assert.equal(disabled.ok, false);
    assert.match(failedStep(disabled).error, /button#disabled is disabled/);
    state = await pageState(page);
    assert.equal(state.disabled, true);

    const aria = await runFixture(page, demo, "geometry-aria-disabled.json", outputDir);
    assert.equal(aria.ok, false);
    assert.match(failedStep(aria).error, /button#quiet is disabled/);
    state = await pageState(page);
    assert.equal(state.aria, "true");

    const hidden = await runFixture(page, demo, "geometry-hidden.json", outputDir);
    assert.equal(hidden.ok, false);
    assert.match(failedStep(hidden).error, /is hidden and was left unchanged/);
    state = await pageState(page);
    assert.equal(state.hidden, true);

    const refused = await runFixture(page, demo, "geometry-click-refused.json", outputDir);
    assert.equal(refused.ok, false);
    assert.match(failedStep(refused).error, /top element is div#overlay/);
    state = await pageState(page);
    assert.equal(state.clicks, "0");
    assert.equal(state.moves, "0");
    assert.equal(state.scrollX, 0);

    const refusedDisabled = await runFixture(page, demo, "geometry-click-disabled.json", outputDir);
    assert.equal(refusedDisabled.ok, false);
    assert.match(failedStep(refusedDisabled).error, /button#disabled is disabled/);
    state = await pageState(page);
    assert.equal(state.clicks, "0");
    assert.equal(state.disabled, true);

    const shotRefused = await runFixture(page, demo, "geometry-screenshot-refused.json", outputDir);
    assert.equal(shotRefused.ok, false);
    assert.match(failedStep(shotRefused).error, /clipped by the viewport on the right/);
    await assert.rejects(stat(path.join(outputDir, "clipped.png")));

    const axis = await runFixture(page, demo, "geometry-scroll-axis.json", outputDir);
    assert.equal(axis.ok, false);
    assert.match(failedStep(axis).error, /scroll axis must be y/);
    state = await pageState(page);
    assert.equal(state.scrollX, 80);
    assert.equal(state.scrollY, 0);

    const scrolled = await runFixture(page, demo, "geometry-scroll.json", outputDir);
    assert.equal(scrolled.ok, true, JSON.stringify(scrolled.handoff));
    state = await pageState(page);
    assert.equal(state.scrollX, 80);
    assert.ok(state.scrollY > 0);
    assert.equal(state.clicks, "0");

    const labels = await runFixture(page, demo, "labels-pass.json", outputDir);
    assert.equal(labels.ok, true, JSON.stringify(labels.handoff));
    const scaled = await page.evaluate(() => {
      const el = document.querySelector("#fit-a");
      const ctm = el.getScreenCTM();
      return {
        x: Math.hypot(ctm.a, ctm.b),
        y: Math.hypot(ctm.c, ctm.d),
        moves: document.documentElement.dataset.moves,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
      };
    });
    assert.ok(scaled.x > 1.2 && scaled.y > 1.2);
    assert.equal(scaled.moves, "0");
    assert.equal(scaled.scrollX, 0);
    assert.equal(scaled.scrollY, 0);

    const clip = await runFixture(page, demo, "labels-clip.json", outputDir);
    assert.equal(clip.ok, false);
    assert.equal(clip.steps.find((step) => step.id === "svg").ok, true);
    assert.equal(clip.steps.find((step) => step.id === "visible").ok, true);
    assert.match(failedStep(clip).error, /text#spill/);
    assert.match(failedStep(clip).error, /svg#clip/);
    assert.match(failedStep(clip).error, /after scale 3,3/);
    assert.match(failedStep(clip).error, /clipped horizontally/);

    const pile = await runFixture(page, demo, "labels-overlap.json", outputDir);
    assert.equal(pile.ok, false);
    assert.equal(pile.steps.find((step) => step.id === "visible").ok, true);
    assert.equal(pile.steps.find((step) => step.id === "bounds").ok, true);
    assert.match(failedStep(pile).error, /text#pile-a and text#pile-b overlap by/);
    assert.match(failedStep(pile).error, /scale 2,2/);
    const afterLabels = await page.evaluate(() => ({
      moves: document.documentElement.dataset.moves,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    }));
    assert.equal(afterLabels.moves, "0");
    assert.equal(afterLabels.scrollX, 0);
    assert.equal(afterLabels.scrollY, 0);

    const contrastPass = await runFixture(page, demo, "contrast-pass.json", outputDir);
    assert.equal(contrastPass.ok, true, JSON.stringify(contrastPass.handoff));

    const low = await runFixture(page, demo, "contrast-low.json", outputDir);
    assert.equal(low.ok, false);
    assert.match(failedStep(low).error, /a#faint text contrast is \d+\.\d+:1 and AA needs 4\.50:1/);
    assert.doesNotMatch(failedStep(low).error, /inconclusive/);

    const pale = await runFixture(page, demo, "contrast-button.json", outputDir);
    assert.equal(pale.ok, false);
    assert.match(failedStep(pale).error, /button#pale text contrast is \d+\.\d+:1 and AA needs 4\.50:1/);

    const small = await runFixture(page, demo, "contrast-size.json", outputDir);
    assert.equal(small.ok, false);
    assert.match(failedStep(small).error, /AA needs 4\.50:1 at 16px weight 400/);
    assert.doesNotMatch(failedStep(small).error, /AA needs 3\.00:1/);

    const regular = await runFixture(page, demo, "contrast-weight.json", outputDir);
    assert.equal(regular.ok, false);
    assert.match(failedStep(regular).error, /AA needs 4\.50:1 at 19px weight 400/);

    const hint = await runFixture(page, demo, "contrast-placeholder.json", outputDir);
    assert.equal(hint.ok, false);
    assert.match(failedStep(hint).error, /input#hint placeholder contrast is \d+\.\d+:1 and AA needs 4\.50:1/);

    const showing = await runFixture(page, demo, "contrast-showing.json", outputDir);
    assert.equal(showing.ok, false);
    assert.match(failedStep(showing).error, /inconclusive: placeholder is showing/);
    noRatio(failedStep(showing).error);

    const gradient = await runFixture(page, demo, "contrast-gradient.json", outputDir);
    assert.equal(gradient.ok, false);
    assert.match(failedStep(gradient).error, /inconclusive: gradient background on div#band/);
    noRatio(failedStep(gradient).error);

    const image = await runFixture(page, demo, "contrast-image.json", outputDir);
    assert.equal(image.ok, false);
    assert.match(failedStep(image).error, /inconclusive: image background on div#photo/);
    noRatio(failedStep(image).error);

    const through = await runFixture(page, demo, "contrast-through.json", outputDir);
    assert.equal(through.ok, false);
    assert.match(failedStep(through).error, /inconclusive: gradient background shows through from div#wash/);
    noRatio(failedStep(through).error);

    const veil = await runFixture(page, demo, "contrast-veil.json", outputDir);
    assert.equal(veil.ok, false);
    assert.match(failedStep(veil).error, /inconclusive: painted pixels do not match the solid background/);
    noRatio(failedStep(veil).error);

    const faded = await runFixture(page, demo, "contrast-opacity.json", outputDir);
    assert.equal(faded.ok, false);
    assert.match(failedStep(faded).error, /text contrast is \d+\.\d+:1 and AA needs 4\.50:1/);
    assert.match(failedStep(faded).error, /background 89,89,89/);
    assert.doesNotMatch(failedStep(faded).error, /inconclusive/);

    const ghost = await runFixture(page, demo, "contrast-semi.json", outputDir);
    assert.equal(ghost.ok, false);
    assert.match(failedStep(ghost).error, /foreground 128,128,128/);
    assert.match(failedStep(ghost).error, /AA needs 4\.50:1/);
    assert.doesNotMatch(failedStep(ghost).error, /21\.00:1/);
    assert.doesNotMatch(failedStep(ghost).error, /inconclusive/);

    const paper = await runFixture(page, demo, "contrast-wash.json", outputDir);
    assert.equal(paper.ok, false);
    assert.match(failedStep(paper).error, /background 209,209,209/);
    assert.doesNotMatch(failedStep(paper).error, /21\.00:1/);
    assert.doesNotMatch(failedStep(paper).error, /inconclusive/);

    const soft = await runFixture(page, demo, "contrast-filter.json", outputDir);
    assert.equal(soft.ok, false);
    assert.match(failedStep(soft).error, /inconclusive: filter on p#soft/);
    noRatio(failedStep(soft).error);

    const mix = await runFixture(page, demo, "contrast-blend.json", outputDir);
    assert.equal(mix.ok, false);
    assert.match(failedStep(mix).error, /inconclusive: blend mode on p#mix/);
    noRatio(failedStep(mix).error);

    const glass = await runFixture(page, demo, "contrast-backdrop.json", outputDir);
    assert.equal(glass.ok, false);
    assert.match(failedStep(glass).error, /inconclusive: backdrop filter on p#glass/);
    noRatio(failedStep(glass).error);

    const open = await runFixture(page, demo, "contrast-open.json", outputDir);
    assert.equal(open.ok, false);
    assert.match(failedStep(open).error, /inconclusive: background is not an opaque solid/);
    noRatio(failedStep(open).error);

    const away = await runFixture(page, demo, "contrast-offscreen.json", outputDir);
    assert.equal(away.ok, false);
    assert.match(failedStep(away).error, /inconclusive: outside the viewport and was not scrolled/);
    noRatio(failedStep(away).error);
    const parked = await contrastState(page);
    assert.equal(parked.scrollX, 0);
    assert.equal(parked.scrollY, 0);
    assert.equal(parked.moves, "0");

    const inactive = await runFixture(page, demo, "contrast-inactive.json", outputDir);
    assert.equal(inactive.ok, false);
    assert.match(failedStep(inactive).error, /button#off is inactive and was not measured/);
    noRatio(failedStep(inactive).error);

    const quiet = await runFixture(page, demo, "contrast-aria.json", outputDir);
    assert.equal(quiet.ok, false);
    assert.match(failedStep(quiet).error, /button#quiet is inactive and was not measured/);
    noRatio(failedStep(quiet).error);

    const secret = await runFixture(page, demo, "contrast-hidden.json", outputDir);
    assert.equal(secret.ok, false);
    assert.match(failedStep(secret).error, /button#secret is hidden and was left unchanged/);

    const pseudo = await runFixture(page, demo, "contrast-pseudo.json", outputDir);
    assert.equal(pseudo.ok, false);
    assert.match(failedStep(pseudo).error, /pseudo must be placeholder/);
  } catch (error) {
    failure = error;
  }
  if (session) {
    try {
      const closed = await closeBrowser(session);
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
  }

  const cliDir = await mkdtemp(path.join(tmpdir(), "uat-geometry-cli-"));
  try {
    const passCli = await runNode([
      "bin/uat.mjs",
      "--demo",
      "--scenario",
      "fixtures/demo/geometry-pass.json",
      "--browser",
      executable,
      "--output",
      cliDir,
    ]);
    assert.equal(passCli.code, 0, passCli.stderr || passCli.stdout);
    const passReport = JSON.parse(await readFile(path.join(cliDir, "report.json"), "utf8"));
    assert.equal(passReport.ok, true);
    assert.equal(passReport.browserExited, true);

    const failDir = await mkdtemp(path.join(tmpdir(), "uat-geometry-fail-"));
    try {
      const failCli = await runNode([
        "bin/uat.mjs",
        "--demo",
        "--scenario",
        "fixtures/demo/geometry-viewport-clip.json",
        "--browser",
        executable,
        "--output",
        failDir,
      ]);
      assert.equal(failCli.code, 1, failCli.stderr || failCli.stdout);
      const failReport = JSON.parse(await readFile(path.join(failDir, "report.json"), "utf8"));
      assert.equal(failReport.ok, false);
      assert.equal(failReport.browserExited, true);
      assert.match(failReport.handoff.detail, /clipped by the viewport on the right/);
    } finally {
      await rm(failDir, { recursive: true, force: true });
    }

    const demoDir = await mkdtemp(path.join(tmpdir(), "uat-demo-"));
    try {
      const demoCli = await runNode(
        ["bin/uat.mjs", "--demo", "--browser", executable, "--output", demoDir],
        90000,
      );
      assert.equal(demoCli.code, 0, demoCli.stderr || demoCli.stdout);
      const demoReport = JSON.parse(await readFile(path.join(demoDir, "report.json"), "utf8"));
      assert.equal(demoReport.ok, true);
      assert.equal(demoReport.browserExited, true);
      assert.equal(demoReport.steps.length, 33);
    } finally {
      await rm(demoDir, { recursive: true, force: true });
    }

    const labelDir = await mkdtemp(path.join(tmpdir(), "uat-labels-"));
    try {
      const labelCli = await runNode([
        "bin/uat.mjs",
        "--demo",
        "--scenario",
        "fixtures/demo/labels-pass.json",
        "--browser",
        executable,
        "--output",
        labelDir,
      ]);
      assert.equal(labelCli.code, 0, labelCli.stderr || labelCli.stdout);
      const labelReport = JSON.parse(await readFile(path.join(labelDir, "report.json"), "utf8"));
      assert.equal(labelReport.ok, true);
      assert.equal(labelReport.browserExited, true);

      const labelFailDir = await mkdtemp(path.join(tmpdir(), "uat-labels-fail-"));
      try {
        const labelFail = await runNode([
          "bin/uat.mjs",
          "--demo",
          "--scenario",
          "fixtures/demo/labels-clip.json",
          "--browser",
          executable,
          "--output",
          labelFailDir,
        ]);
        assert.equal(labelFail.code, 1, labelFail.stderr || labelFail.stdout);
        const labelFailReport = JSON.parse(await readFile(path.join(labelFailDir, "report.json"), "utf8"));
        assert.equal(labelFailReport.ok, false);
        assert.equal(labelFailReport.browserExited, true);
        assert.match(labelFailReport.handoff.detail, /after scale 3,3/);
        assert.match(labelFailReport.handoff.detail, /svg#clip/);
      } finally {
        await rm(labelFailDir, { recursive: true, force: true });
      }
    } finally {
      await rm(labelDir, { recursive: true, force: true });
    }

    const contrastDir = await mkdtemp(path.join(tmpdir(), "uat-contrast-"));
    try {
      const contrastCli = await runNode([
        "bin/uat.mjs",
        "--demo",
        "--scenario",
        "fixtures/demo/contrast-pass.json",
        "--browser",
        executable,
        "--output",
        contrastDir,
      ]);
      assert.equal(contrastCli.code, 0, contrastCli.stderr || contrastCli.stdout);
      const contrastReport = JSON.parse(await readFile(path.join(contrastDir, "report.json"), "utf8"));
      assert.equal(contrastReport.ok, true);
      assert.equal(contrastReport.browserExited, true);

      const contrastFailDir = await mkdtemp(path.join(tmpdir(), "uat-contrast-fail-"));
      try {
        const contrastFail = await runNode([
          "bin/uat.mjs",
          "--demo",
          "--scenario",
          "fixtures/demo/contrast-low.json",
          "--browser",
          executable,
          "--output",
          contrastFailDir,
        ]);
        assert.equal(contrastFail.code, 1, contrastFail.stderr || contrastFail.stdout);
        const contrastFailReport = JSON.parse(await readFile(path.join(contrastFailDir, "report.json"), "utf8"));
        assert.equal(contrastFailReport.ok, false);
        assert.equal(contrastFailReport.browserExited, true);
        assert.match(contrastFailReport.handoff.detail, /AA needs 4\.50:1/);

        const contrastGrayDir = await mkdtemp(path.join(tmpdir(), "uat-contrast-gray-"));
        try {
          const contrastGray = await runNode([
            "bin/uat.mjs",
            "--demo",
            "--scenario",
            "fixtures/demo/contrast-gradient.json",
            "--browser",
            executable,
            "--output",
            contrastGrayDir,
          ]);
          assert.equal(contrastGray.code, 1, contrastGray.stderr || contrastGray.stdout);
          const contrastGrayReport = JSON.parse(await readFile(path.join(contrastGrayDir, "report.json"), "utf8"));
          assert.equal(contrastGrayReport.ok, false);
          assert.equal(contrastGrayReport.browserExited, true);
          assert.match(contrastGrayReport.handoff.detail, /inconclusive: gradient background on div#band/);
          assert.doesNotMatch(contrastGrayReport.handoff.detail, /\d+\.\d+:1/);
        } finally {
          await rm(contrastGrayDir, { recursive: true, force: true });
        }
      } finally {
        await rm(contrastFailDir, { recursive: true, force: true });
      }
    } finally {
      await rm(contrastDir, { recursive: true, force: true });
    }

    const blockedDir = await mkdtemp(path.join(tmpdir(), "uat-blocked-"));
    try {
      const blocked = await runNode([
        "bin/uat.mjs",
        "--scenario",
        "fixtures/demo/write-blocked.json",
        "--base-url",
        "http://127.0.0.1:9",
        "--browser",
        executable,
        "--output",
        blockedDir,
      ]);
      assert.equal(blocked.code, 1);
      assert.match(blocked.stderr, /did not opt in with writes: true/);
    } finally {
      await rm(blockedDir, { recursive: true, force: true });
    }
  } catch (error) {
    failure = failure || error;
  } finally {
    await rm(outputDir, { recursive: true, force: true });
    await rm(cliDir, { recursive: true, force: true });
  }

  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = headlessLines();
  const started = after.filter((line) => !before.includes(line));
  if (started.length) {
    failure = failure || new Error(`headless browser still running\n${started.join("\n")}`);
  }
  if (failure) throw failure;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
