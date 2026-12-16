import { spawnSync } from "node:child_process";

import { chromium } from "playwright-core";

const LAUNCH_ARGS = [
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
];

function childPids(pid) {
  const result = spawnSync("ps", ["-o", "pid=", "--ppid", String(pid)], {
    encoding: "utf8",
  });
  if (result.status !== 0 || !result.stdout) return [];
  return result.stdout
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((value) => Number.isInteger(value) && value > 1);
}

export function descendants(pid, seen = new Set()) {
  if (!pid || pid <= 1 || seen.has(pid)) return seen;
  seen.add(pid);
  for (const child of childPids(pid)) descendants(child, seen);
  return seen;
}

export function isAlive(pid) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalPid(pid, signal) {
  if (!isAlive(pid)) return;
  try {
    process.kill(pid, signal);
  } catch {
    /* already gone */
  }
}

function browserPid(browser) {
  const value = browser && browser.process;
  if (typeof value === "function") {
    try {
      return value.call(browser)?.pid || null;
    } catch {
      return null;
    }
  }
  if (value && typeof value.pid === "number") return value.pid;
  return null;
}

export async function openBrowser({ browserPath, headless }) {
  const before = descendants(process.pid);
  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: headless !== false,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: LAUNCH_ARGS,
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const pid = browserPid(browser);
  const tracked = new Set();
  for (const child of descendants(process.pid)) {
    if (!before.has(child) && child !== process.pid) tracked.add(child);
  }
  if (pid) descendants(pid, tracked);
  return { browser, context, page, pid, tracked };
}

export async function closeBrowser(session) {
  if (!session || session.closed) return { exited: true, pids: [] };
  session.closed = true;
  const tracked = new Set(session.tracked || []);
  if (session.pid) descendants(session.pid, tracked);
  try {
    await session.context?.close();
  } catch {
    /* closing */
  }
  try {
    await session.browser?.close();
  } catch {
    /* closing */
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const alive = [...tracked].filter(isAlive);
    if (alive.length === 0) return { exited: true, pids: [] };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (const pid of tracked) signalPid(pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 400));
  for (const pid of tracked) signalPid(pid, "SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 200));
  const left = [...tracked].filter(isAlive);
  return { exited: left.length === 0, pids: left };
}
