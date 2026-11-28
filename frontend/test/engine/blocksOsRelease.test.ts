// Build and deploy on the user's own Blocks OS project (blocksOsRelease.ts): a fake Blocks OS client and a fake git, no
// network, no Blocks, no GitHub.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GITHUB_LINE,
  credentialEnv,
  deployOnBlocksOs,
  deployStateOf,
  ensureGithubRepo,
  linkRepo,
  usesBlocksOs,
  verdictOf,
  withBlocksOsHosts,
  type BlocksOsClient,
} from "../../server/local/engine/official/blocksOsRelease.ts";
import type { Exec } from "../../server/local/engine/official/attach.ts";
import { JobFailure, type JobRun } from "../../server/local/engine/run.ts";

const GROUP = "0123456789abcdef".repeat(2);
const TENANT = `D${GROUP}`;
const TOKEN = "gho_SECRET_TOKEN_never_shown";

type Call = { service: string; method: string; path: string; body?: unknown };

/** A Blocks Release + OS that answers like the real services (envelopes as in blocks-release BaseApiResponse). */
function fakeBlocks(o: { connected?: boolean; deployed?: boolean; auto?: boolean; statuses?: string[]; existingRepo?: boolean } = {}) {
  const calls: Call[] = [];
  let linked = false;
  let deployed = o.deployed ?? false;
  let auto = o.auto ?? false;
  const statuses = [...(o.statuses ?? ["Running", "Succeeded"])];
  const ghRepo = { id: 4242, name: "ludo-abc123", full_name: "alice/ludo-abc123", html_url: "https://github.com/alice/ludo-abc123" };
  const releaseRow = () => ({
    itemId: "rel-1", repoName: ghRepo.full_name, branch: "dev", repoUrl: ghRepo.html_url, SourceRepoId: String(ghRepo.id),
    deploymentType: auto ? "Auto" : "Manual", deployedNamespace: deployed ? "ns-1" : "",
    defaultDeploymentUrl: deployed ? "https://ludo-xyz.dev.blocksdevelopers.com" : "",
  });
  const client: BlocksOsClient = {
    tenantId: TENANT,
    domain: "",
    token: async () => "project-token",
    refresh: async () => undefined,
    async call(service, method, p, body) {
      calls.push({ service, method, path: p, body });
      const key = `${service} ${method} ${p.replace(/\?.*$/, "")}`;
      switch (key) {
        case "release GET /auth/isAuthorized":
          return o.connected === false ? { status: 200, json: { isSuccess: false } } : { status: 200, json: { isSuccess: true } };
        case "release GET /Github/repos":
          return { status: 200, json: { isSuccess: true, data: o.existingRepo ? [ghRepo] : [] } };
        case "release POST /Github/repos":
          return { status: 200, json: { isSuccess: true, data: ghRepo } };
        case "os POST /Project/AddAsset":
          linked = true;
          return { status: 200, json: { isSuccess: true, status: "Added" } };
        case "release GET /Build/repos-list":
          return { status: 200, json: { isSuccess: true, data: linked || o.deployed ? [releaseRow()] : [] } };
        case "release GET /Github/credential":
          return { status: 200, json: { username: "x-access-token", token: TOKEN, login: "alice" } };
        case "release GET /Build/settings":
          return { status: 200, json: { isSuccess: true, data: [{ id: "prov-1", name: "Azure", region: [{ id: "reg-1", name: "West EU", machineSpecs: [{ id: "m-1", cpu: "1", ram: "2Gi" }] }] }] } };
        case "release POST /Build/run-build":
          deployed = true;
          return { status: 200, json: { isSuccess: true, data: { buildId: "b-first" } } };
        case "release POST /Build/repo-settings-update":
          auto = (body as { DeploymentType?: string }).DeploymentType === "Auto";
          return { status: 200, json: { isSuccess: true } };
        case "release GET /Build/repo-details":
          return { status: 200, json: { isSuccess: true, data: { Repo: releaseRow(), Build: [{ itemId: "b-hook", commitId: "abc1234", createdDate: new Date().toISOString(), status: "Running" }], TotalCount: 1 } } };
        case "release POST /Build/manual":
          return { status: 200, json: { isSuccess: true, data: { buildId: "b-manual" } } };
        case "release GET /Build":
          return { status: 200, json: { isSuccess: true, data: { status: statuses.length > 1 ? statuses.shift() : statuses[0] } } };
      }
      return { status: 404, json: {} };
    },
  };
  return { client, calls };
}

/** A git that records its calls (and the env of each). */
function fakeGit(o: { pushCode?: number } = {}) {
  const calls: Array<{ args: string[]; env?: Record<string, string> }> = [];
  const exec: Exec = async (cmd, args, opts) => {
    calls.push({ args: [cmd, ...args], env: opts.env });
    if (args.includes("get-url")) return { code: 2, stdout: "", stderr: "" };
    if (args.includes("push")) return { code: o.pushCode ?? 0, stdout: "", stderr: "" };
    if (args.includes("rev-parse")) return { code: 0, stdout: "abc1234def5678\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  return { exec, calls };
}

let tmp = "";
let registry = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blocks-os-release-"));
  registry = path.join(tmp, "ludo-abc123.yml");
  fs.writeFileSync(registry, `project: ludo-abc123\nenvironments:\n  dev:\n    branch: dev\n    tenant_id: ${TENANT}\nrepos:\n  app:\n    path: ${path.join(tmp, "ludo-abc123")}\n    repo: alice/ludo-abc123\n    branch: dev\n    role: web\n`);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function fakeRun(project: Record<string, unknown> = {}) {
  const updates: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const steps: string[] = [];
  const p = { name: "Ludo", project: { ItemId: "p1", BlocksOsProjectRef: TENANT, ...project } };
  const run = {
    projectId: "p1",
    p,
    log: (l: string) => logs.push(l),
    check: () => undefined,
    heartbeat: async () => undefined,
    update: async (schema: string, id: string, patch: Record<string, unknown>) => {
      updates.push({ schema, id, ...patch });
      if (schema === "Project") Object.assign(p.project, patch);
    },
  } as unknown as JobRun;
  return { run, updates, logs, steps, step: async (_p: number, l: string) => void steps.push(l) };
}

const fast = { sleep: async () => undefined, pollMs: 0, probe: async () => 200 };

describe("Blocks OS release flow", () => {
  it("first deploy: GitHub check, new private repo, link, push with the credential in env only, run-build, Auto, poll, URL", async () => {
    const b = fakeBlocks();
    const g = fakeGit();
    const r = fakeRun();
    const app = { registry, name: "ludo-abc123", url: "" };
    const state = await deployOnBlocksOs(r.run, app, r.step, { ...fast, client: b.client, exec: g.exec });

    const seq = b.calls.map((c) => `${c.service} ${c.method} ${c.path.replace(/\?.*$/, "")}`);
    expect(seq.slice(0, 2)).toEqual(["release GET /auth/isAuthorized", "release POST /Github/repos"]);
    expect(b.calls.find((c) => c.path === "/Github/repos" && c.method === "POST")!.body).toMatchObject({ Name: "ludo-abc123", Private: true });
    expect(b.calls.find((c) => c.path === "/Project/AddAsset")!.body).toEqual({ tenantGroupId: GROUP, resource: { resourceId: "4242", name: "alice/ludo-abc123", link: "https://github.com/alice/ludo-abc123" } });
    expect(b.calls.find((c) => c.path === "/Build/run-build")!.body).toEqual({ RepoId: "rel-1", hostingProviderId: "prov-1", regionId: "reg-1", machineConfigId: "m-1" });
    expect(b.calls.find((c) => c.path === "/Build/repo-settings-update")!.body).toMatchObject({ RepoId: "rel-1", DeploymentType: "Auto", HostingProviderId: "prov-1" });
    expect(seq).not.toContain("release POST /Build/manual");

    // the push: a plain https origin, branch dev, never forced; the token only in the push's env
    const push = g.calls.find((c) => c.args.includes("push"))!;
    expect(push.args).toEqual(["git", "-C", path.join(tmp, "ludo-abc123"), "push", "origin", "HEAD:refs/heads/dev"]);
    expect(push.env?.MF_BLOCKS_OS_GIT_TOKEN).toBe(TOKEN);
    expect(g.calls.find((c) => c.args.includes("add") && c.args.includes("origin"))!.args.at(-1)).toBe("https://github.com/alice/ludo-abc123.git");
    for (const c of g.calls) expect(c.args.join(" ")).not.toContain(TOKEN);
    expect([...r.logs, ...r.steps].join("\n")).not.toContain(TOKEN);

    expect(state).toMatchObject({ repoId: "rel-1", repoFullName: "alice/ludo-abc123", buildId: "b-first", status: "Succeeded", url: "https://ludo-xyz.dev.blocksdevelopers.com", error: "" });
    expect(app.url).toBe("https://ludo-xyz.dev.blocksdevelopers.com");
    const saved = deployStateOf(r.updates.filter((u) => u.schema === "Project").at(-1)!.BlocksOsDeployState);
    expect(saved).toMatchObject({ buildId: "b-first", url: "https://ludo-xyz.dev.blocksdevelopers.com" });
    expect(JSON.stringify(r.updates)).not.toContain(TOKEN);
  });

  it("later deploy on an Auto repo: the push's webhook build is awaited, no manual build", async () => {
    const b = fakeBlocks({ deployed: true, auto: true, existingRepo: true });
    const g = fakeGit();
    const r = fakeRun({ BlocksOsDeployState: JSON.stringify({ repoFullName: "alice/ludo-abc123" }) });
    const state = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: g.exec });
    const seq = b.calls.map((c) => `${c.method} ${c.path.replace(/\?.*$/, "")}`);
    expect(seq).not.toContain("POST /Github/repos");
    expect(seq).not.toContain("POST /Project/AddAsset");
    expect(seq).not.toContain("POST /Build/run-build");
    expect(seq).not.toContain("POST /Build/manual");
    expect(state.buildId).toBe("b-hook");
  });

  it("later deploy on a Manual repo: Build/manual", async () => {
    const b = fakeBlocks({ deployed: true, auto: false, existingRepo: true });
    const r = fakeRun({ RepoOwner: "alice", RepoName: "ludo-abc123" });
    const state = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: fakeGit().exec });
    expect(state.buildId).toBe("b-manual");
  });

  it("GitHub not connected: the job fails with the plain line, nothing else is called", async () => {
    const b = fakeBlocks({ connected: false });
    const r = fakeRun();
    const err = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: fakeGit().exec }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobFailure);
    expect((err as JobFailure).message).toBe(GITHUB_LINE);
    expect(b.calls.map((c) => c.path)).toEqual(["/auth/isAuthorized"]);
    expect(deployStateOf(r.run.p.project.BlocksOsDeployState)?.error).toBe("blocks_os.github");
  });

  it("a failed build and a failed push are recorded and fail in plain words", async () => {
    const failed = fakeRun();
    const e1 = await deployOnBlocksOs(failed.run, { registry, name: "ludo-abc123" }, failed.step, { ...fast, client: fakeBlocks({ statuses: ["Running", "Failed"] }).client, exec: fakeGit().exec }).catch((e: unknown) => e);
    expect((e1 as JobFailure).code).toBe("blocks_os.deploy");
    expect(deployStateOf(failed.run.p.project.BlocksOsDeployState)).toMatchObject({ status: "Failed", error: "build_failed" });

    const pushless = fakeRun();
    const e2 = await deployOnBlocksOs(pushless.run, { registry, name: "ludo-abc123" }, pushless.step, { ...fast, client: fakeBlocks().client, exec: fakeGit({ pushCode: 128 }).exec }).catch((e: unknown) => e);
    expect((e2 as JobFailure).code).toBe("blocks_os.push");
  });

  it("a build that never ends times out", async () => {
    let t = 0;
    const r = fakeRun();
    const err = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, now: () => (t += 60_000), timeoutMs: 5 * 60_000, client: fakeBlocks({ statuses: ["Running"] }).client, exec: fakeGit().exec }).catch((e: unknown) => e);
    expect((err as JobFailure).code).toBe("blocks_os.deploy");
    expect(deployStateOf(r.run.p.project.BlocksOsDeployState)?.error).toBe("timeout");
  });
});

describe("Blocks OS release pieces", () => {
  it("an existing repository the project names is used, never created", async () => {
    const b = fakeBlocks({ existingRepo: true });
    const repo = await ensureGithubRepo(b.client, { name: "x", owner: "alice", repoName: "ludo-abc123" });
    expect(repo).toEqual({ id: "4242", fullName: "alice/ludo-abc123", url: "https://github.com/alice/ludo-abc123" });
    expect(b.calls.some((c) => c.method === "POST")).toBe(false);
    await expect(ensureGithubRepo(fakeBlocks().client, { name: "x", owner: "bob", repoName: "nope" })).rejects.toMatchObject({ code: "blocks_os.repo_unreachable" });
  });

  it("an already linked repository is not linked again", async () => {
    const b = fakeBlocks({ deployed: true });
    const rel = await linkRepo(b.client, { id: "4242", fullName: "alice/ludo-abc123", url: "https://github.com/alice/ludo-abc123" }, async () => undefined);
    expect(rel).toMatchObject({ id: "rel-1", branch: "dev", deployed: true });
    expect(b.calls.some((c) => c.path === "/Project/AddAsset")).toBe(false);
  });

  it("the credential helper reads the token from the env, never from its own text", () => {
    const env = credentialEnv({ username: "x-access-token", token: TOKEN });
    expect(env.GIT_CONFIG_VALUE_1).not.toContain(TOKEN);
    expect(env.GIT_CONFIG_VALUE_0).toBe("");
    expect(env.MF_BLOCKS_OS_GIT_TOKEN).toBe(TOKEN);
  });

  it("the app template's Blocks hosts point at the platform", () => {
    const src = "ARG VITE_BLOCKS_API_URL=https://api.seliseblocks.com\nARG VITE_BLOCKS_OIDC_URL=https://iam.seliseblocks.com\n";
    expect(withBlocksOsHosts(src, { api: "https://dev-api.example", iam: "https://dev-iam.blocksdevelopers.com" })).toBe("ARG VITE_BLOCKS_API_URL=https://dev-api.example\nARG VITE_BLOCKS_OIDC_URL=https://dev-iam.blocksdevelopers.com\n");
    expect(withBlocksOsHosts(src, { api: "", iam: "https://i" })).toContain("https://api.seliseblocks.com");
  });

  it("verdicts and the per-project switch", () => {
    expect(verdictOf("Succeeded")).toBe("succeeded");
    expect(verdictOf("PipelineRunTimeout")).toBe("failed");
    expect(verdictOf("Running")).toBe("running");
    expect(usesBlocksOs({ BlocksOsProjectRef: TENANT }, { MF_BLOCKS_OS: "true" })).toBe(true);
    expect(usesBlocksOs({ BlocksOsProjectRef: TENANT }, {})).toBe(false);
    expect(usesBlocksOs({ BlocksProjectRef: TENANT }, { MF_BLOCKS_OS: "true" })).toBe(false);
  });
});
