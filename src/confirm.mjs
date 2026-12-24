// Explicit native confirm. Default remains dismiss.

export function confirmPlan(step) {
  if (!step || step.confirm === undefined || step.confirm === null || step.confirm === "") {
    return null;
  }
  if (typeof step.confirm !== "string") {
    throw new Error("confirm must be an exact message");
  }
  if (String(step.do || "") !== "click") {
    throw new Error("confirm is allowed only on click");
  }
  if (step.writes !== true) {
    throw new Error("confirm requires writes: true");
  }
  return step.confirm;
}

export function dialogDecision({ type, message, expected, accepted, writes, loopback }) {
  const kind = String(type || "");
  if (kind === "prompt") {
    return { accept: false, problem: "prompt dialogs are refused" };
  }
  if (kind !== "confirm") {
    return { accept: false, problem: `unexpected ${kind || "dialog"}` };
  }
  if (!expected) {
    return { accept: false, problem: "unexpected confirm dialog" };
  }
  if (accepted) {
    return { accept: false, problem: "extra confirm dialog" };
  }
  if (!writes || !loopback) {
    return { accept: false, problem: "confirm acceptance runs only in write-enabled loopback mode" };
  }
  if (String(message ?? "") !== expected) {
    return { accept: false, problem: `confirm message was ${String(message ?? "")}` };
  }
  return { accept: true, problem: null };
}

export function attachDialogGuard(page, { writes, loopback }) {
  const state = {
    expected: null,
    accepted: false,
    problem: null,
  };

  async function onDialog(dialog) {
    const decision = dialogDecision({
      type: dialog.type(),
      message: dialog.message(),
      expected: state.expected,
      accepted: state.accepted,
      writes,
      loopback,
    });
    if (decision.accept) {
      state.accepted = true;
      await dialog.accept();
      return;
    }
    if (!state.problem) state.problem = decision.problem;
    await dialog.dismiss();
  }

  page.on("dialog", onDialog);

  return {
    arm(expected) {
      state.expected = expected || null;
      state.accepted = false;
      state.problem = null;
    },
    finish() {
      const problem = state.problem || (state.expected && !state.accepted ? "confirm dialog did not appear" : null);
      state.expected = null;
      state.accepted = false;
      state.problem = null;
      return problem;
    },
    close() {
      page.off("dialog", onDialog);
    },
  };
}
