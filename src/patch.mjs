import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

function git(repo, args) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "git failed").trim();
    throw new Error(detail);
  }
  return (result.stdout || "").trim();
}

export function applyReviewedPatch({ repo, patch, branch, message }) {
  const checkout = path.resolve(repo);
  const patchFile = path.resolve(patch);
  if (!existsSync(checkout) || !existsSync(patchFile)) {
    throw new Error("repository and patch file must exist");
  }
  git(checkout, ["rev-parse", "--is-inside-work-tree"]);
  const dirty = git(checkout, ["status", "--porcelain"]);
  if (dirty) {
    throw new Error("repository has uncommitted work; leave it in place");
  }
  const existing = git(checkout, ["branch", "--list", branch]);
  if (existing) throw new Error("branch already exists");
  const previous = git(checkout, ["rev-parse", "--abbrev-ref", "HEAD"]);
  git(checkout, ["checkout", "-b", branch]);
  try {
    git(checkout, ["apply", "--check", patchFile]);
    git(checkout, ["apply", "--index", patchFile]);
    git(checkout, ["commit", "-m", message]);
  } catch (error) {
    try {
      git(checkout, ["reset", "--hard"]);
      git(checkout, ["checkout", previous]);
      git(checkout, ["branch", "-D", branch]);
    } catch {
      /* leave the checkout for the operator if reset also fails */
    }
    throw error;
  }
  const sha = git(checkout, ["rev-parse", "HEAD"]);
  return {
    ok: true,
    branch,
    sha,
    pushed: false,
    pullRequest: false,
  };
}
