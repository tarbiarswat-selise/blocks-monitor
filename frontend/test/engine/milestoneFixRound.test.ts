// The Lunch Poll case (28.11.2026, milestone 2) on the engine's job runner, with the real build.run writer
// (kinds/delivery.ts): a milestone deploys to dev, the design check after the deploy finds a screen below the approved
// design, and instead of stopping at "not finished after the deploy (accept-failed)" the engine
//   - queues a fix round of that milestone by itself (the same loop and policy as a change's: src/domain/changeChecks.ts
//     MILESTONE_FIX), holding the milestone's preview back meanwhile;
//   - hands the round's lane the failing screen as a concrete task: its approved PNG (.madp/design/<file>) and route, in
//     the task and in `--failed-checks`;
//   - redeploys and checks again; passed: the preview goes online and the milestone is ready to try as usual;
//   - with the rounds used (a project that allows one) and the screen still below the bar: no further round, the
//     preview goes online and a person decides on the build page.
// A fake official engine (a Python script as its python: the lanes commit into temp git repos); the product's set-up
// (ensureApp), the browser of the design check and the preview's publish are stubbed. No Blocks call, no AI.
//   npx vitest run --config test/engine/vitest.config.ts test/engine/milestoneFixRound.test.ts
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OfficialApp } from "../../server/local/engine/official/app.ts";
import type { DesignOutcome, ScreenResult } from "../../server/local/engine/official/designFidelity.ts";
import { readFound } from "../../server/local/engine/official/failingChecks.ts";
import { fixRoundOf, serializeChecksPolicy } from "../../src/domain/changeChecks";
import { afterDeployIssues } from "../../src/domain/afterDeploy";
import { nextMilestoneToBuild } from "../../src/domain/delivery";
import { makeWorld, type World } from "./harness";

const host = vi.hoisted(() => ({ app: null as OfficialApp | null, design: [] as unknown[] }));
vi.mock("../../server/local/engine/official/app.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../server/local/engine/official/app.ts")>()),
  ensureApp: async () => {
    if (!host.app) throw new Error("no product");
    return host.app;
  },
}));
// the design check's browser is other tests' (designFidelity.test.ts); here it answers what the script says
vi.mock("../../server/local/engine/official/designCheck.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../server/local/engine/official/designCheck.ts")>()),
  runDesignCheck: async () => (host.design.length ? host.design.shift() : null),
}));
vi.mock("../../server/local/engine/build/publish.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../server/local/engine/build/publish.ts")>()),
  publishPreview: async () => "https://lunch-poll.example.test",
}));

const s = (v: unknown) => (typeof v === "string" ? v : "");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=dev", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull } }).trim();
}

/** The official engine as a Python script: each lane takes the next "work" entry (files to commit per repo). Every call
 *  is logged with the files its options name. */
const FAKE = String.raw`#!/usr/bin/env python3
import json, os, subprocess, sys
args = sys.argv[4:]  # -B -m MADP.orchestrator.cli.project <lane> ...
def opt(name):
    return [args[i + 1] for i, a in enumerate(args) if a == name and i + 1 < len(args)]
def read(f):
    try:
        return open(f, encoding="utf-8").read()
    except OSError:
        return None
call = {"args": args}
for name in ("--description-file", "--task-file", "--failed-checks"):
    for f in opt(name):
        call[name] = read(f)
with open(os.environ["FAKE_CALLS"], "a", encoding="utf-8") as out:
    out.write(json.dumps(call) + "\n")
script_file = os.environ["FAKE_SCRIPT"]
script = json.load(open(script_file, encoding="utf-8"))
entry = script["work"].pop(0)
json.dump(script, open(script_file, "w", encoding="utf-8"))
def g(repo, *a):
    return subprocess.run(["git", "-c", "user.name=Lane", "-c", "user.email=lane@example.invalid", *a], cwd=repo,
                          check=True, capture_output=True, text=True).stdout.strip()
for key, change in entry.items():
    repo = os.environ["FAKE_REPO_" + key.upper()]
    for rel, body in change["files"].items():
        p = os.path.join(repo, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, "w", encoding="utf-8").write(body)
    g(repo, "add", "-A")
    g(repo, "commit", "-q", "-m", change["message"])
    sha = g(repo, "rev-parse", "HEAD")
    sys.stderr.write("▸ commit[%s]: %s (1.0s)\n" % (key, sha[:9]))
if opt("--fix-round"):
    print("fixround round %s: 1 deploy iteration(s) of at most 3; depth normal" % opt("--fix-round")[0])
sys.exit(0)
`;

const BAR = 0.62;
const ok = (n: number): ScreenResult => ({ file: `screen-${n}.png`, name: `Screen ${n}`, route: `/s${n}`, status: "ok", similarity: { colour: 0.9, layout: 0.8, score: 0.85 }, note: "" });
const VOTE_BELOW: ScreenResult = { file: "vote.png", name: "Vote", route: "/vote", status: "below", similarity: { colour: 0.5, layout: 0.4, score: 0.445 }, note: "" };
/** 1 of 9 screens below the bar (the Lunch Poll case), or all 9 at it. */
const designBelow = (): DesignOutcome => ({ repo: "web", bar: BAR, screens: [...[1, 2, 3, 4, 5, 6, 7, 8].map(ok), VOTE_BELOW] });
const designOk = (): DesignOutcome => ({ repo: "web", bar: BAR, screens: [...[1, 2, 3, 4, 5, 6, 7, 8].map(ok), { ...VOTE_BELOW, status: "ok", similarity: { colour: 0.9, layout: 0.85, score: 0.87 } }] });

interface Call { args: string[]; "--description-file"?: string; "--task-file"?: string; "--failed-checks"?: string }

describe("the Lunch Poll case: a milestone whose design check fails is fixed by the engine itself", () => {
  let w: World;
  let root = "";
  let calls = "";
  let scriptFile = "";
  const env: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string) => {
    if (!(k in env)) env[k] = process.env[k];
    process.env[k] = v;
  };

  /** A product on the engine host with an empty web and api repo, its lanes scripted. */
  function product(name: string, work: unknown[]): { web: string } {
    const dir = path.join(root, name);
    const api = path.join(dir, "api");
    const web = path.join(dir, "web");
    for (const r of [api, web]) {
      fs.mkdirSync(r, { recursive: true });
      git(r, "init", "-q", "-b", "dev");
      fs.writeFileSync(path.join(r, "README.md"), "Lunch Poll\n");
      git(r, "add", "-A");
      git(r, "commit", "-q", "-m", "first");
    }
    const registry = path.join(dir, `${name}.yml`);
    fs.writeFileSync(registry, [
      `project: ${name}`, "default_env: dev", "environments:", "  dev:", "    branch: dev", `    cli_config_dir: ${path.join(root, "store")}`,
      "repos:", "  api:", `    path: ${api}`, `    repo: example-org/${name}-api`, "    role: api",
      "  web:", `    path: ${web}`, `    repo: example-org/${name}-web`, "    role: web", "",
    ].join("\n"));
    host.app = { name, dir, registry, org: "example-org", repos: { api, web }, tenant: "", url: "https://lunch-poll.example.test" };
    fs.writeFileSync(scriptFile, JSON.stringify({ work }));
    fs.writeFileSync(calls, "");
    setEnv("FAKE_REPO_API", api);
    setEnv("FAKE_REPO_WEB", web);
    return { web };
  }

  beforeAll(async () => {
    w = await makeWorld();
    // the seeded jobs that are queued run first, as board-only builds (the real ones below are this test's own)
    await w.settle();
    root = fs.mkdtempSync(path.join(os.tmpdir(), "madp-milestone-fix-"));
    // the official engine: the options the Factory hands a fix round
    const home = path.join(root, "engine");
    const cli = path.join(home, "MADP", "orchestrator", "cli");
    fs.mkdirSync(cli, { recursive: true });
    fs.writeFileSync(path.join(cli, "project.py"), "");
    for (const f of ["quick.py", "feature.py"]) {
      fs.writeFileSync(path.join(cli, f), ['"--change-record"', '"--live-check"', '"--failed-checks"', '"--fix-round"'].map((x) => `p.add_argument(${x})`).join("\n"));
    }
    const py = path.join(root, "fake-python.py");
    fs.writeFileSync(py, FAKE, { mode: 0o755 });
    calls = path.join(root, "calls.jsonl");
    scriptFile = path.join(root, "script.json");
    setEnv("MF_MADP_ENGINE_HOME", home);
    setEnv("MF_MADP_PYTHON", py);
    setEnv("FAKE_CALLS", calls);
    setEnv("FAKE_SCRIPT", scriptFile);
    setEnv("MF_ENGINE_BUILD", "claude");
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w?.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const lanes = (): Call[] => fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call);
  const valueOf = (args: string[], name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  /** The next milestone of the project to build (as the Build step picks it), with its tickets planned. */
  function nextMilestone(pid: string) {
    const ms = w.rows("Milestone", pid);
    const counts: Record<string, number> = {};
    for (const t of w.rows("Ticket", pid)) if (t.MilestoneId) counts[s(t.MilestoneId)] = (counts[s(t.MilestoneId)] ?? 0) + 1;
    const next = nextMilestoneToBuild(ms.map((m) => ({ id: s(m.ItemId), number: Number(m.Number), name: s(m.Name), sortOrder: Number(m.SortOrder), status: s(m.Status) })), counts);
    const m = next.milestone && !next.messageKey ? ms.find((x) => x.ItemId === next.milestone!.id) : undefined;
    if (!m) throw new Error(`no milestone to build: ${ms.map((x) => `${s(x.Name)} ${s(x.Status)} ${counts[s(x.ItemId)] ?? 0}`).join(", ")}`);
    return m;
  }
  const buildsOf = (pid: string, mid: string) => w.rows("EngineJob", pid).filter((j) => j.Kind === "build.run" && JSON.parse(s(j.InputJson)).milestoneId === mid)
    .sort((a, b) => s(a.CreatedDate).localeCompare(s(b.CreatedDate)));
  const previewsOf = (pid: string, mid: string) => w.rows("EngineJob", pid).filter((j) => j.Kind === "preview.deploy" && JSON.parse(s(j.InputJson)).milestoneId === mid);

  it("fix round 1 gets the screen's PNG and route as its task, redeploys, passes: the milestone is ready to try", async () => {
    const PROJECT = "Driver Delivery App";
    const pid = s(w.project(PROJECT).ItemId);
    product("lunch-poll", [
      { web: { message: "feat: build milestone", files: { "src/pages/Vote.tsx": "export const Vote = () => null;\n" } } },
      { web: { message: "fix: the vote screen", files: { "src/pages/Vote.tsx": "export const Vote = () => 'as drawn';\n" } } },
    ]);
    host.design = [designBelow(), designOk()];
    const m = nextMilestone(pid);
    const mid = s(m.ItemId);
    const base = await w.queue({ project: PROJECT, kind: "build.run", input: { projectId: pid, milestoneId: mid }, key: "lunch-base" });
    await w.settle();

    const builds = buildsOf(pid, mid);
    const why = builds.map((j) => `${j.Status}: ${s(j.Message)} ${s(j.ErrorCode)}`).join("\n") + `\n${w.log.slice(-20).join("\n")}`;
    expect(builds, why).toHaveLength(2);
    const baseJob = w.get("EngineJob", base);
    expect(baseJob.Status, why).toBe("succeeded");
    // the build is on dev, its checks failed (the design check: 1 of 9 screens), and a fix round started by itself
    expect(s(baseJob.ErrorCode)).toBe("after-deploy:accept-failed=1/9");
    expect(s(baseJob.Message)).toContain("is on dev; fixing what its checks found, round 1 of 2.");
    // what the checks found is kept for the round: the screen with its PNG and route
    expect(readFound(host.app!, base)?.checks).toEqual([expect.objectContaining({ repo: "web", name: 'screen "Vote" at /vote', screen: expect.objectContaining({ file: "vote.png", route: "/vote", bar: BAR, score: 0.445 }) })]);

    const fix = builds[1]!;
    expect(fixRoundOf({ kind: "build.run", inputJson: s(fix.InputJson) })).toEqual({ changeRequestId: "", milestoneId: mid, afterJobId: base, baseJobId: base, round: 1, auto: true, version: "" });
    expect(fix.Status, why).toBe("succeeded");
    expect(afterDeployIssues(fix.ErrorCode)).toEqual([]);
    expect(s(fix.Message)).toContain("fix round 1 is on dev: its checks pass now");

    // two lanes: the milestone's build, then the fix round (one repo: the quick lane with depth)
    const [build, fixLane] = lanes();
    expect([build, fixLane].map((c) => c?.args[0])).toEqual(["feature", "quick"]);
    expect(build!.args).not.toContain("--failed-checks");
    expect(valueOf(fixLane!.args, "--fix-round")).toBe("1");
    expect(valueOf(fixLane!.args, "--title")).toMatch(/^fix: milestone \d+: /);
    // the screen as a concrete task: its approved PNG, its route, how far off it is, how it is checked again
    const task = fixLane!["--task-file"]!;
    expect(task).toContain("## Fix what the checks found (fix round 1)");
    expect(task).toContain("This milestone is deployed on the development environment");
    expect(task).toContain('### web: screen "Vote" at /vote (design check)');
    expect(task).toContain("the deployed screen looks 45% like its approved design; the bar is 62%");
    expect(task).toContain("Open the approved design `.madp/design/vote.png`");
    expect(task).toContain("rebuild the screen at route `/vote` to match it");
    expect(task).toContain("compares it with `.madp/design/vote.png` again");
    expect(task).not.toContain("## Build these");
    // and in what the engine reads (`--failed-checks`), with the screen
    const reported = JSON.parse(fixLane!["--failed-checks"]!) as { checks: Array<{ repo: string; file: string; verdict: string; screen?: { file: string; route: string } }> };
    expect(reported.checks).toEqual([expect.objectContaining({ repo: "web", file: "", verdict: "failed", screen: expect.objectContaining({ file: "vote.png", route: "/vote" }) })]);

    // the preview waited for the round, then went online: the milestone is ready to try
    const previews = previewsOf(pid, mid);
    expect(previews.map((j) => JSON.parse(s(j.InputJson)).version), why).toHaveLength(1);
    expect(s(previews[0]!.RequestKey)).toContain(s(fix.ItemId));
    expect(previews[0]!.Status).toBe("succeeded");
    expect(w.get("Milestone", mid).Status).toBe("preview-ready");
  });

  it("with the rounds used and the screen still below the bar: no further round, the preview goes online, a person decides", async () => {
    const PROJECT = "Spare Parts Webshop";
    const pid = s(w.project(PROJECT).ItemId);
    // a project that lets the engine start one round by itself
    await w.gw.update("Project", pid, { ChecksPolicy: serializeChecksPolicy({ autoFixRounds: 1, autoRevert: true }) });
    await w.settle();
    product("lunch-poll-2", [
      { web: { message: "feat: build milestone", files: { "src/pages/Vote.tsx": "export const Vote = () => null;\n" } } },
      { web: { message: "fix: the vote screen", files: { "src/pages/Vote.tsx": "export const Vote = () => 'closer';\n" } } },
    ]);
    host.design = [designBelow(), designBelow()];
    const m = nextMilestone(pid);
    const mid = s(m.ItemId);
    const base = await w.queue({ project: PROJECT, kind: "build.run", input: { projectId: pid, milestoneId: mid }, key: "lunch-base-2" });
    await w.settle();

    const builds = buildsOf(pid, mid);
    const why = builds.map((j) => `${j.Status}: ${s(j.Message)} ${s(j.ErrorCode)}`).join("\n") + `\n${w.log.slice(-20).join("\n")}`;
    expect(builds, why).toHaveLength(2);
    expect(s(w.get("EngineJob", base).Message)).toContain("fixing what its checks found, round 1 of 1");
    const fix = builds[1]!;
    expect(fix.Status, why).toBe("succeeded");
    expect(s(fix.ErrorCode)).toBe("after-deploy:accept-failed=1/9");
    expect(s(fix.Message)).toContain("its checks still fail");
    expect(s(fix.Message)).toContain("the automatic fix rounds are used, so a person decides.");
    // never a revert, never a second round; the preview of the round went online for the person to try
    expect(w.rows("EngineJob", pid).some((j) => s(j.InputJson).includes('"revertChecks":true'))).toBe(false);
    const previews = previewsOf(pid, mid);
    expect(previews, why).toHaveLength(1);
    expect(s(previews[0]!.RequestKey)).toContain(s(fix.ItemId));
    expect(w.get("Milestone", mid).Status).toBe("preview-ready");
  });
});
