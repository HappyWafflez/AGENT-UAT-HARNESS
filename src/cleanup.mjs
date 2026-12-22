const WRITE_ACTIONS = new Set(["fill", "select", "press"]);
const CLEANUP_ACTIONS = new Set([
  "goto",
  "reload",
  "click",
  "wait",
  "assertText",
  "assertVisible",
  "assertHidden",
  "assertUrl",
]);
const MAX_CLEANUP_STEPS = 8;

export function cleanupClick(step) {
  return String(step && step.do || "") === "click";
}

export function stepWrites(step, cleanup = false) {
  const action = String(step && step.do || "");
  if (WRITE_ACTIONS.has(action) || step.writes === true) return true;
  return cleanup && cleanupClick(step);
}

export function cleanupSteps(scenario) {
  if (!scenario || scenario.cleanup === undefined || scenario.cleanup === null) return [];
  if (!Array.isArray(scenario.cleanup)) {
    throw new Error("cleanup must be an array of steps");
  }
  if (scenario.cleanup.length === 0) {
    throw new Error("cleanup needs at least one step");
  }
  if (scenario.cleanup.length > MAX_CLEANUP_STEPS) {
    throw new Error(`cleanup must have at most ${MAX_CLEANUP_STEPS} steps`);
  }
  let sawClick = false;
  let sawSignedOut = false;
  for (const step of scenario.cleanup) {
    if (!step || typeof step !== "object") {
      throw new Error("cleanup step must be an object");
    }
    const action = String(step.do || "");
    if (!CLEANUP_ACTIONS.has(action)) {
      throw new Error(`cleanup does not allow ${action || "(blank)"}`);
    }
    if (action === "click") {
      sawClick = true;
      if (step.writes !== true) {
        throw new Error(`cleanup click ${step.id || action} must set writes: true`);
      }
    }
    if (action === "assertText" || action === "assertVisible" || action === "assertHidden" || action === "assertUrl") {
      sawSignedOut = true;
    }
  }
  if (!sawClick) throw new Error("cleanup needs a sign-out click");
  if (!sawSignedOut) throw new Error("cleanup needs a signed-out assertion");
  return scenario.cleanup;
}
