import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keepWorkflowsOutOfPushes, productRepos } from "../../server/local/engine/official/blocksOsWorkflows.ts";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wf-"));
  const origin = path.join(root, "origin.git");
  git(root, "init", "--quiet", "--bare", "-b", "dev", origin);
  const repo = path.join(root, "product", "app");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "--quiet", "-b", "dev");
  fs.writeFileSync(path.join(repo, "README.md"), "x\n");
  git(repo, "add", "-A"); git(repo, "commit", "--quiet", "-m", "scaffold");
  git(repo, "remote", "add", "origin", origin); git(repo, "push", "--quiet", "origin", "dev");
  return { root, repo };
}

describe("workflow files on Blocks OS products", () => {
  it("folds unpushed commits that added a workflow into one commit without it, and ignores the folder", () => {
    const { root, repo } = setup();
    fs.mkdirSync(path.join(repo, ".github/workflows"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".github/workflows/ci.yml"), "on: push\n");
    fs.writeFileSync(path.join(repo, "game.ts"), "export const x = 1;\n");
    git(repo, "add", "-A"); git(repo, "commit", "--quiet", "-m", "feat: board");
    expect(productRepos(path.join(root, "product"))).toEqual([repo]);
    const done = keepWorkflowsOutOfPushes(repo);
    expect(done.join(" ")).toMatch(/folded/);
    expect(git(repo, "log", "--format=%s", "origin/dev..HEAD")).toBe("feat: board");
    expect(git(repo, "ls-files", ".github")).toBe("");
    expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("game.ts");
    expect(fs.existsSync(path.join(repo, ".github/workflows/ci.yml"))).toBe(true);
    git(repo, "add", "-A");
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
    fs.rmSync(root, { recursive: true, force: true });
  });
  it("leaves a clean copy as it is (only the ignore line)", () => {
    const { root, repo } = setup();
    const head = git(repo, "rev-parse", "HEAD");
    keepWorkflowsOutOfPushes(repo);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
