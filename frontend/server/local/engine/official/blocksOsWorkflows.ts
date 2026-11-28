// Products on a Blocks OS project are built and checked by Blocks Release. The GitHub connection Blocks Release grants
// has no `workflow` scope, so GitHub refuses any push that creates or changes .github/workflows/*. This keeps those files
// out of every push: they stay on disk (ignored through .git/info/exclude), are never staged, and commits not pushed yet
// that touched them are folded into one commit without them.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WORKFLOWS = ".github/workflows";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).trim();
}

/** Commits as the author of the commit being replaced (the engine host has no git identity of its own). */
function commitAs(repo: string, author: { name: string; email: string }, messages: string[]): void {
  const args = ["-c", `user.name=${author.name || "MADP engine"}`, "-c", `user.email=${author.email || "engine@madp.invalid"}`, "commit", "--quiet", "--no-verify"];
  for (const m of messages.filter(Boolean)) args.push("-m", m);
  git(repo, args);
}

/** The git working copies of a product folder (the folder itself and its children, two levels deep). */
export function productRepos(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string, depth: number) => {
    if (fs.existsSync(path.join(d, ".git"))) { out.push(d); return; }
    if (depth === 0) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) visit(path.join(d, e.name), depth - 1);
  };
  visit(dir, 3);
  return out;
}

/** Makes one working copy push-safe; answers what it changed (for the job log). */
export function keepWorkflowsOutOfPushes(repo: string, branch = "dev"): string[] {
  const done: string[] = [];
  const exclude = path.join(repo, ".git", "info", "exclude");
  try {
    const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
    if (!current.split("\n").includes(`${WORKFLOWS}/`)) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${WORKFLOWS}/\n`);
      done.push("workflow files ignored");
    }
  } catch { /* a worktree's .git is a file: the main copy's exclude applies */ }
  const upstream = `origin/${branch}`;
  let hasUpstream = true;
  try { git(repo, ["rev-parse", "--verify", "--quiet", upstream]); } catch { hasUpstream = false; }
  const unpushed = hasUpstream ? git(repo, ["rev-list", `${upstream}..HEAD`, "--", WORKFLOWS]) : "";
  if (unpushed) {
    const messages = git(repo, ["log", "--format=%s", `${upstream}..HEAD`]).split("\n").filter(Boolean).reverse();
    const author = { name: git(repo, ["log", "-1", "--format=%an"]), email: git(repo, ["log", "-1", "--format=%ae"]) };
    git(repo, ["reset", "--soft", upstream]);
    git(repo, ["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", WORKFLOWS]);
    const staged = git(repo, ["diff", "--cached", "--name-only"]);
    if (staged) {
      const subject = messages.length === 1 ? messages[0]! : `${messages[0] ?? "Build"} (+${Math.max(0, messages.length - 1)} more)`;
      commitAs(repo, author, [subject, messages.slice(1).join("\n"), "CI runs on Blocks Release; workflow files are kept out of the repository."]);
    }
    done.push(`unpushed commits folded without ${WORKFLOWS}`);
  } else if (git(repo, ["ls-files", WORKFLOWS])) {
    const author = { name: git(repo, ["log", "-1", "--format=%an"]), email: git(repo, ["log", "-1", "--format=%ae"]) };
    git(repo, ["rm", "-r", "--cached", "--quiet", WORKFLOWS]);
    commitAs(repo, author, ["chore: CI runs on Blocks Release", "Workflow files are kept out of the repository (the Blocks GitHub connection cannot push them)."]);
    done.push(`${WORKFLOWS} untracked`);
  }
  return done;
}
