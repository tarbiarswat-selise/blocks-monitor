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
  withPublicDefaults,
  appBuildArgs,
  enableAutoDeploy,
  type BlocksOsClient,
  type ProductIdentity,
  type ProductIdentityFn,
} from "../../server/local/engine/official/blocksOsRelease.ts";
import type { Exec } from "../../server/local/engine/official/attach.ts";
import { JobFailure, type JobRun } from "../../server/local/engine/run.ts";

const GROUP = "0123456789abcdef".repeat(2);
const TENANT = `D${GROUP}`;
const TOKEN = "gho_SECRET_TOKEN_never_shown";

type Call = { service: string; method: string; path: string; body?: unknown };

/** A Blocks Release + OS that answers like the real services (envelopes as in blocks-release BaseApiResponse). */
function fakeBlocks(o: { connected?: boolean; deployed?: boolean; auto?: boolean; statuses?: string[]; existingRepo?: boolean; secrets?: Record<string, string> | "error"; autoSticks?: boolean; stored?: Record<string, unknown>; events?: Array<Record<string, string>> } = {}) {
  const calls: Call[] = [];
  let linked = false;
  let deployed = o.deployed ?? false;
  let auto = o.auto ?? false;
  let secretSet: Record<string, string> | null = o.secrets === "error" ? null : (o.secrets ?? null);
  const statuses = [...(o.statuses ?? ["Running", "Succeeded"])];
  const ghRepo = { id: 4242, name: "ludo-abc123", full_name: "alice/ludo-abc123", html_url: "https://github.com/alice/ludo-abc123" };
  const releaseRow = () => ({
    itemId: "rel-1", repoName: ghRepo.full_name, branch: "dev", repoUrl: ghRepo.html_url, SourceRepoId: String(ghRepo.id),
    deploymentType: auto ? "Auto" : "Manual", deployedNamespace: deployed ? "ns-1" : "",
    defaultDeploymentUrl: "https://ludo-xyz.dev.blocksdevelopers.com", lastDeploymentStatus: deployed ? "Succeeded" : "",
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
        case "release POST /Build/repo-settings-update": {
          // ASP.NET's implicit [Required] on RepoUpdateRequest's non-nullable strings (<Nullable>enable</Nullable>)
          const req = ["RepoId", "HostingProviderId", "RegionId", "MachineConfigId", "DeploymentType", "CustomDomain", "LastDeploymentStatus"];
          const missing = req.filter((k) => !String((body as Record<string, unknown>)[k] ?? "").trim());
          if (missing.length) return { status: 400, json: { title: "One or more validation errors occurred.", status: 400, errors: Object.fromEntries(missing.map((k) => [k, [`The ${k} field is required.`]])) } };
          // the real service answers isSuccess true with "Failed to update." when its write did not go through
          if (o.autoSticks === false) return { status: 200, json: { isSuccess: true, message: "Failed to update." } };
          auto = (body as { DeploymentType?: string }).DeploymentType === "Auto";
          return { status: 200, json: { isSuccess: true, message: "Repository updated successfully." } };
        }
        case "release GET /Build/repo-details":
          return { status: 200, json: { isSuccess: true, data: { repo: { ...releaseRow(), ...(o.stored ?? {}) }, build: [{ itemId: "b-hook", commitId: "abc1234", createdDate: new Date().toISOString(), status: "Running" }], totalCount: 1 } } };
        case "release GET /RepoSecret/value":
          if (o.secrets === "error") return { status: 500, json: { isSuccess: false, message: "vault unavailable" } };
          return secretSet ? { status: 200, json: { isSuccess: true, data: { repoId: "rel-1", secretId: "s-1", secrets: secretSet } } } : { status: 404, json: { isSuccess: false, errors: { code: "NO_SECRET_FOR_REPO" } } };
        case "release POST /RepoSecret/save":
          secretSet = { ...(body as { Secrets: Record<string, string> }).Secrets };
          return { status: 200, json: { isSuccess: true, data: { repoId: "rel-1", secretId: "s-1", keyCount: Object.keys(secretSet).length, created: true } } };
        case "release POST /Build/manual":
          return { status: 200, json: { isSuccess: true, data: { buildId: "b-manual" } } };
        case "release GET /Build":
          return { status: 200, json: { isSuccess: true, data: { status: statuses.length > 1 ? statuses.shift() : statuses[0], events: o.events ?? [] } } };
      }
      return { status: 404, json: {} };
    },
  };
  return { client, calls, secretSet: () => secretSet };
}

const CLIENT_SECRET = "svc-secret-value-never-shown";
const SESSION = "session-secret-value-0123456789abcdef";
const IDENTITY: ProductIdentity = {
  oidcClientId: "oidc-public-1",
  serviceClientId: "svc-client-1",
  serviceClientSecret: CLIENT_SECRET,
  sessionSecret: SESSION,
  apiBaseUrl: "https://blocksapi.dev.slsblx.com",
  appDomain: "https://ludo-xyz.dev.blocksdevelopers.com",
  oidcUrl: "https://dev-iam.blocksdevelopers.com",
  oidcScope: "openid profile offline_access",
};
const identityCalls: Array<Record<string, unknown>> = [];
const fakeIdentity: ProductIdentityFn = async (o) => {
  identityCalls.push({ ...o, client: undefined, log: undefined });
  return IDENTITY;
};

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

const fast = { sleep: async () => undefined, pollMs: 0, probe: async () => 200, identity: fakeIdentity };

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

const DOCKERFILE = [
  "ARG ci_build=dev",
  "ARG VITE_BLOCKS_API_URL=https://api.seliseblocks.com",
  `ARG VITE_BLOCKS_X_BLOCKS_KEY=${TENANT}`,
  "ARG VITE_BLOCKS_APP_DOMAIN=https://dev-ludostar.seliseblocks.com",
  "ARG VITE_BLOCKS_OIDC_URL=https://iam.seliseblocks.com",
  "ARG VITE_BLOCKS_OIDC_CLIENT_ID=",
  'ARG VITE_BLOCKS_OIDC_SCOPE="openid profile"',
  "FROM node AS run",
  `ARG BLOCKS_TENANT_ID=${TENANT}`,
  "ARG BLOCKS_API_URL=https://api.seliseblocks.com",
  "ARG BLOCKS_CLIENT_ID",
  "ARG BLOCKS_CLIENT_SECRET",
  "ARG SESSION_SECRET",
  "ARG APP_ORIGINS",
  "ARG SECURE_COOKIES=true",
  "ARG VITE_BLOCKS_OIDC_CLIENT_ID=",
  "ARG VITE_BLOCKS_API_URL=https://api.seliseblocks.com",
  "",
].join("\n");

describe("Blocks OS release: the app's build arguments", () => {
  it("before the first build: identity -> the repo's secret set (every build arg), public defaults committed, then push and run-build", async () => {
    identityCalls.length = 0;
    const repoDir = path.join(tmp, "ludo-abc123");
    fs.mkdirSync(path.join(repoDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "Dockerfile"), DOCKERFILE);
    fs.writeFileSync(path.join(repoDir, "scripts", "data-sync.mjs"), 'const SERVICE_ROLE = process.env.MF_BLOCKS_BROKER_URL && process.env.MF_BLOCKS_DATA_SERVICE_ROLE || "ludo-svc";\n');
    const b = fakeBlocks();
    const g = fakeGit();
    const r = fakeRun();
    await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: g.exec });

    // the identity is asked for with the Release repo's deployment domain, the product's folder and its service role
    expect(identityCalls[0]).toMatchObject({ projectId: "p1", name: "ludo-abc123", dir: tmp, appDomain: "https://ludo-xyz.dev.blocksdevelopers.com", serviceRole: "ludo-svc" });

    // every build argument in the secret set, saved before the build
    expect(b.secretSet()).toEqual({
      VITE_BLOCKS_API_URL: "https://blocksapi.dev.slsblx.com",
      VITE_BLOCKS_X_BLOCKS_KEY: TENANT,
      VITE_BLOCKS_APP_DOMAIN: "https://ludo-xyz.dev.blocksdevelopers.com",
      VITE_BLOCKS_OIDC_URL: "https://dev-iam.blocksdevelopers.com",
      VITE_BLOCKS_OIDC_CLIENT_ID: "oidc-public-1",
      VITE_BLOCKS_OIDC_SCOPE: "openid profile",
      BLOCKS_TENANT_ID: TENANT,
      BLOCKS_API_URL: "https://blocksapi.dev.slsblx.com",
      SECURE_COOKIES: "true",
      BLOCKS_CLIENT_ID: "svc-client-1",
      BLOCKS_CLIENT_SECRET: CLIENT_SECRET,
      SESSION_SECRET: SESSION,
      APP_ORIGINS: "https://ludo-xyz.dev.blocksdevelopers.com",
    });
    const seq = b.calls.map((c) => `${c.method} ${c.path.replace(/\?.*$/, "")}`);
    expect(seq.indexOf("POST /RepoSecret/save")).toBeGreaterThan(seq.indexOf("POST /Project/AddAsset"));
    expect(seq.indexOf("POST /RepoSecret/save")).toBeLessThan(seq.indexOf("POST /Build/run-build"));

    // the Dockerfile's public defaults point at the project; no secret ever reaches the repository
    const df = fs.readFileSync(path.join(repoDir, "Dockerfile"), "utf8");
    expect(df).toContain("ARG VITE_BLOCKS_API_URL=https://blocksapi.dev.slsblx.com\n");
    expect(df).toContain("ARG BLOCKS_API_URL=https://blocksapi.dev.slsblx.com\n");
    expect(df).toContain("ARG VITE_BLOCKS_APP_DOMAIN=https://ludo-xyz.dev.blocksdevelopers.com\n");
    expect(df).toContain("ARG VITE_BLOCKS_OIDC_URL=https://dev-iam.blocksdevelopers.com\n");
    expect(df.match(/ARG VITE_BLOCKS_OIDC_CLIENT_ID=oidc-public-1\n/g)).toHaveLength(2);
    expect(df).toContain("ARG BLOCKS_CLIENT_ID\n");
    expect(df).toContain("ARG BLOCKS_CLIENT_SECRET\nARG SESSION_SECRET\n");
    expect(df).not.toContain(CLIENT_SECRET);
    expect(df).not.toContain(SESSION);
    const gitSeq = g.calls.map((c) => c.args.slice(3, 4)[0]);
    expect(gitSeq.indexOf("commit")).toBeGreaterThan(-1);
    expect(gitSeq.indexOf("commit")).toBeLessThan(gitSeq.indexOf("push"));

    // secrets: never in a log line, a step, a state write or a git argument
    const seen = [...r.logs, ...r.steps, JSON.stringify(r.updates), ...g.calls.map((c) => c.args.join(" "))].join("\n");
    expect(seen).not.toContain(CLIENT_SECRET);
    expect(seen).not.toContain(SESSION);
    expect(r.logs.join("\n")).toContain("build settings saved (");
  });

  it("later deploys merge over the person's own keys and save nothing when the set is already right", async () => {
    const mine = { EXTRA_FLAG: "kept", VITE_BLOCKS_API_URL: "https://api.seliseblocks.com" };
    const b = fakeBlocks({ deployed: true, auto: true, existingRepo: true, secrets: mine });
    const r = fakeRun({ BlocksOsDeployState: JSON.stringify({ repoFullName: "alice/ludo-abc123" }) });
    await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: fakeGit().exec });
    expect(b.secretSet()).toMatchObject({ EXTRA_FLAG: "kept", VITE_BLOCKS_API_URL: "https://blocksapi.dev.slsblx.com", SESSION_SECRET: SESSION });

    const again = fakeBlocks({ deployed: true, auto: true, existingRepo: true, secrets: b.secretSet()! });
    await deployOnBlocksOs(fakeRun().run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: again.client, exec: fakeGit().exec });
    expect(again.calls.some((c) => c.path === "/RepoSecret/save")).toBe(false);
  });

  it("a secret set that cannot be read is never overwritten: the job stops before any push or build", async () => {
    const b = fakeBlocks({ secrets: "error" });
    const g = fakeGit();
    const r = fakeRun();
    const err = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, client: b.client, exec: g.exec }).catch((e: unknown) => e);
    expect((err as JobFailure).code).toBe("blocks_os.build_args");
    expect(b.calls.some((c) => c.path === "/RepoSecret/save" || c.path === "/Build/run-build")).toBe(false);
    expect(g.calls.some((c) => c.args.includes("push"))).toBe(false);
  });

  it("appBuildArgs refuses an incomplete identity; withPublicDefaults only touches declared public keys", () => {
    expect(() => appBuildArgs({ ...IDENTITY, serviceClientSecret: "" }, { tenantId: TENANT, appDomain: "x.example", env: {} })).toThrow(/BLOCKS_CLIENT_SECRET/);
    const args = appBuildArgs(IDENTITY, { tenantId: TENANT, appDomain: "ludo.example/", origins: ["https://ludo.example", "custom.example"], env: {} });
    expect(args.APP_ORIGINS).toBe("https://ludo.example,https://custom.example");
    expect(args.VITE_BLOCKS_APP_DOMAIN).toBe("https://ludo.example");
    const env = "VITE_BLOCKS_API_URL=https://api.seliseblocks.com\nBLOCKS_CLIENT_SECRET=\nVITE_BLOCKS_OIDC_SCOPE=openid profile\n";
    expect(withPublicDefaults(env, { VITE_BLOCKS_API_URL: "https://a.example", VITE_BLOCKS_OIDC_SCOPE: "openid profile" }, "dotenv")).toBe('VITE_BLOCKS_API_URL=https://a.example\nBLOCKS_CLIENT_SECRET=\nVITE_BLOCKS_OIDC_SCOPE="openid profile"\n');
  });
});

describe("Blocks OS release: automatic deploys and the smoke test", () => {
  const rel = { id: "rel-1", name: "alice/ludo-abc123", branch: "dev", url: "", deploymentType: "Manual", deployed: true, appUrl: "", defaultUrl: "", customUrl: "" };

  it("Auto is sent with the repo's whole stored settings and checked by reading the repo back", async () => {
    const stored = { deploySettings: { hostingProvider: { id: "prov-9" }, region: { id: "reg-9" }, machineConfig: { id: "m-9" } }, customDeploymentUrl: "ludo.example", isCustomDomainOnly: false };
    const b = fakeBlocks({ deployed: true, stored });
    expect(await enableAutoDeploy(b.client, rel, { hostingProviderId: "prov-1" }, { log: () => undefined, sleep: async () => undefined })).toBe(true);
    expect(b.calls.find((c) => c.path === "/Build/repo-settings-update")!.body).toEqual({ RepoId: "rel-1", HostingProviderId: "prov-9", RegionId: "reg-9", MachineConfigId: "m-9", DeploymentType: "Auto", CustomDomain: "ludo.example", LastDeploymentStatus: "Succeeded", IsCustomDomainOnly: false });
  });

  it("with no custom domain the default domain is sent as the only domain, so the validator's required fields are all there", async () => {
    const stored = { deploySettings: { hostingProvider: { id: "prov-9" }, region: { id: "reg-9" }, machineConfig: { id: "m-9" } } };
    const b = fakeBlocks({ deployed: true, stored });
    expect(await enableAutoDeploy(b.client, rel, {}, { log: () => undefined, sleep: async () => undefined })).toBe(true);
    expect(b.calls.find((c) => c.path === "/Build/repo-settings-update")!.body).toEqual({ RepoId: "rel-1", HostingProviderId: "prov-9", RegionId: "reg-9", MachineConfigId: "m-9", DeploymentType: "Auto", CustomDomain: "https://ludo-xyz.dev.blocksdevelopers.com", LastDeploymentStatus: "Succeeded", IsCustomDomainOnly: true });
  });

  it("a 400 from the request validator is logged with its field messages", async () => {
    const b = fakeBlocks({ deployed: true });
    const real = b.client.call.bind(b.client);
    b.client.call = async (s, m, p, body) => (p === "/Build/repo-settings-update" ? real(s, m, p, { ...(body as object), LastDeploymentStatus: "" }) : real(s, m, p, body));
    const logs: string[] = [];
    expect(await enableAutoDeploy(b.client, rel, { hostingProviderId: "prov-1", regionId: "reg-1", machineConfigId: "m-1" }, { log: (l) => logs.push(l), sleep: async () => undefined, tries: 1 })).toBe(false);
    expect(logs.join("\n")).toMatch(/HTTP 400: One or more validation errors occurred\. LastDeploymentStatus: The LastDeploymentStatus field is required\./);
  });

  it("nothing is sent while the stored repo lacks a required value (no hosting known)", async () => {
    const b = fakeBlocks({ deployed: true });
    const logs: string[] = [];
    expect(await enableAutoDeploy(b.client, rel, {}, { log: (l) => logs.push(l), sleep: async () => undefined })).toBe(false);
    expect(b.calls.filter((c) => c.path === "/Build/repo-settings-update")).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/not sent: the stored repo has no HostingProviderId, RegionId, MachineConfigId/);
  });

  it("an answer of success that did not stick is retried, then logged with the server's words", async () => {
    const b = fakeBlocks({ deployed: true, autoSticks: false });
    const logs: string[] = [];
    expect(await enableAutoDeploy(b.client, rel, { hostingProviderId: "prov-1", regionId: "reg-1", machineConfigId: "m-1" }, { log: (l) => logs.push(l), sleep: async () => undefined })).toBe(false);
    expect(b.calls.filter((c) => c.path === "/Build/repo-settings-update")).toHaveLength(3);
    expect(logs.join("\n")).toMatch(/automatic deploys could not be switched on \(HTTP 200: Failed to update\. \(the repo still reads Manual\)\)/);
  });

  it("the smoke test waits for a starting container (growing pauses) before it decides", async () => {
    let t = 0;
    const answers = [503, 503, 503, 503, 503, 503, 200];
    const waits: number[] = [];
    const r = fakeRun();
    const app = { registry, name: "ludo-abc123", url: "" };
    await deployOnBlocksOs(r.run, app, r.step, { ...fast, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, probe: async () => answers.shift() ?? 200, client: fakeBlocks().client, exec: fakeGit().exec });
    expect(app.url).toBe("https://ludo-xyz.dev.blocksdevelopers.com");
    expect(waits.slice(-3)).toEqual([5_000, 10_000, 20_000]);
  });

  it("a container that never answers fails after ~5 minutes with the Release log tail, secrets masked", async () => {
    let t = 0;
    const events = [
      { eventGroup: "build", eventType: "Log", message: "INFO building image\nINFO pushed image" },
      { eventGroup: "deploy", eventType: "Failed", message: `Error: Missing required environment variable BLOCKS_CLIENT_ID\nsecret was ${CLIENT_SECRET} gho_abcdefghijklmnop1234` },
    ];
    const r = fakeRun();
    const err = await deployOnBlocksOs(r.run, { registry, name: "ludo-abc123" }, r.step, { ...fast, now: () => t, sleep: async (ms) => { t += ms; }, probe: async () => 503, client: fakeBlocks({ events }).client, exec: fakeGit().exec }).catch((e: unknown) => e);
    expect((err as JobFailure).code).toBe("blocks_os.smoke");
    expect(t).toBeGreaterThanOrEqual(5 * 60_000);
    expect(t).toBeLessThan(6 * 60_000);
    const msg = (err as JobFailure).message;
    expect(msg).toContain("HTTP 503");
    expect(msg).toContain("[deploy/Failed] Error: Missing required environment variable BLOCKS_CLIENT_ID");
    expect(msg).not.toContain(CLIENT_SECRET);
    expect(msg).not.toContain("gho_abcdefghijklmnop1234");
    expect(r.logs.join("\n")).not.toContain(CLIENT_SECRET);
    expect(deployStateOf(r.run.p.project.BlocksOsDeployState)?.error).toBe("smoke_failed");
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

describe("build settings of a public product", () => {
  it("carry no login settings and still pass the completeness check", async () => {
    const { appBuildArgs } = await import("../../server/local/engine/official/blocksOsRelease.ts");
    const args = appBuildArgs({ access: "public", oidcClientId: "", apiBaseUrl: "https://api.example", appDomain: "https://app.example", serviceClientId: "svc", serviceClientSecret: "s", sessionSecret: "x" } as never, { tenantId: "Dabc", appDomain: "https://app.example", env: {} });
    expect(Object.keys(args).some((k) => k.startsWith("VITE_BLOCKS_OIDC"))).toBe(false);
    expect(args.BLOCKS_CLIENT_ID).toBe("svc");
  });
});
