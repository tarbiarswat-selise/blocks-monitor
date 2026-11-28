// Build and deploy on the user's own Blocks OS project (Blocks developer platform), used when the engine host runs with
// MF_BLOCKS_OS=true AND the Factory project names a Blocks OS project (Project.BlocksOsProjectRef). Every other project
// keeps the legacy Blocks CLI path (app.ts, firstDeploy.ts, the lanes' own deploy) unchanged.
//
// The flow, against Blocks Release (dev-release /api) and Blocks OS (dev-os /api) with the engine grant of the project
// (blocks/blocksOs/client.ts: the user's impersonated project token, the root x-blocks-key):
//   1. GitHub connected?  GET /api/auth/isAuthorized. The person connects GitHub to SELISE Blocks once; until then the
//      job fails with one plain line (GITHUB_LINE).
//   2. The repository: Project.RepoOwner/RepoName when they name one (found with GET /api/Github/repos?Search=), else a
//      new private one under the user's GitHub (POST /api/Github/repos {Name, Private}), else the one already recorded
//      in Project.BlocksOsDeployState.
//   3. Linked to the project: POST dev-os /api/Project/AddAsset {tenantGroupId, resource:{resourceId, name, link}}
//      (tenantGroupId = the tenant id without its leading "D"); Blocks OS then makes one Release repo row per
//      environment, dev on branch `dev` (GET /api/Build/repos-list).
//   4. The code: `git push origin HEAD:refs/heads/dev` with the user's push credential (GET /api/Github/credential). The
//      token goes to git through the environment only (a credential helper that reads it from an env variable): never
//      in the remote URL, the command line, a file or the log.
//   5. Deploy. First time (the Release repo has no deployment yet): GET /api/Build/settings (first provider / region /
//      machine) -> POST /api/Build/run-build, then POST /api/Build/repo-settings-update DeploymentType=Auto, so every
//      later push to `dev` deploys through the Release webhook. Later: the push; when the repo is not on Auto, or no
//      webhook build shows up in time, POST /api/Build/manual.
//   6. The verdict: GET /api/Build?buildId= until a terminal status (the CLI's own vocabulary), with a timeout; the URL
//      from the repo row (customDeploymentUrl / defaultDeploymentUrl); a short smoke check of it.
// The outcome is kept on Project.BlocksOsDeployState (JSON {repoId, repoFullName, repoUrl, buildId, status, url, at,
// error}) and as the product's dev address (OfficialApp.url -> the Release / Preview rows' Url, as today).
import fs from "node:fs";
import path from "node:path";
import { BlocksOsGrantExpired, type BlocksOsClient } from "../../../blocks/blocksOs/client.ts";
import { isBlocksOsProject } from "../../../blocks/blocksOs/productTenant.ts";
import { blocksOsClientFor, blocksOsEnv } from "../../../blocks/blocksOs/runtime.ts";
import { JobFailure, type JobRun } from "../run.ts";
import { runCommand, type Exec } from "./attach.ts";
import { GIT_AUTHOR, deployOrder, parseRegistry, registryRepos } from "./hostRegistry.ts";

type Row = Record<string, unknown>;
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const pick = (r: Row, keys: string[]): string => keys.map((k) => text(r[k])).find(Boolean) ?? "";

/** The project's Blocks OS client (blocks/blocksOs/client.ts). Paths are relative to each service's /api. */
export type { BlocksOsClient, BlocksOsService } from "../../../blocks/blocksOs/client.ts";

export interface BlocksOsDeployState {
  repoId: string;
  repoFullName: string;
  repoUrl: string;
  buildId: string;
  status: string;
  url: string;
  at: string;
  error: string;
}

export const GITHUB_LINE = "Connect GitHub to SELISE Blocks once (Blocks project → Repositories) so the team can publish your app.";

/** The engine host runs the Blocks OS mode (MF_BLOCKS_OS=true). */
export const blocksOsOn = (env: Record<string, string | undefined> = blocksOsEnv()): boolean => String(env.MF_BLOCKS_OS ?? "").trim().toLowerCase() === "true";

/** This project deploys on its own Blocks OS project: the host's mode is on and the project names one
 *  (productTenant.ts; every other project keeps the legacy CLI path). */
export function usesBlocksOs(project: Row, env: Record<string, string | undefined> = blocksOsEnv()): boolean {
  return isBlocksOsProject(project, env);
}

/** Project.BlocksOsDeployState as stored (null when none or unreadable). */
export function deployStateOf(v: unknown): BlocksOsDeployState | null {
  if (typeof v !== "string" || !v.trim()) return null;
  try {
    const r = rec(JSON.parse(v));
    const keys = ["repoId", "repoFullName", "repoUrl", "buildId", "status", "url", "at", "error"] as const;
    return Object.fromEntries(keys.map((k) => [k, text(r[k])])) as unknown as BlocksOsDeployState;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ release API steps (pure on the client)

const data = (json: unknown): unknown => {
  const r = rec(json);
  return "data" in r ? r.data : json;
};
/** Every object in a JSON document (depth-first, a few levels): server envelopes vary. */
function objects(v: unknown, depth = 0, out: Row[] = []): Row[] {
  if (depth > 5) return out;
  if (Array.isArray(v)) for (const x of v) objects(x, depth + 1, out);
  else if (v && typeof v === "object") {
    out.push(v as Row);
    for (const x of Object.values(v as Row)) if (x && typeof x === "object") objects(x, depth + 1, out);
  }
  return out;
}

export interface GithubRepo {
  id: string;
  fullName: string;
  url: string;
}
const repoOf = (r: Row): GithubRepo => ({
  id: pick(r, ["id", "resourceId"]),
  fullName: pick(r, ["full_name", "fullName"]),
  url: pick(r, ["html_url", "htmlUrl", "url"]),
});

export async function githubConnected(c: BlocksOsClient): Promise<boolean> {
  const r = await c.call("release", "GET", "/auth/isAuthorized");
  return r.status >= 200 && r.status < 300 && rec(r.json).isSuccess !== false;
}

async function findGithubRepo(c: BlocksOsClient, fullName: string): Promise<GithubRepo | null> {
  const name = fullName.split("/").pop() ?? fullName;
  const r = await c.call("release", "GET", `/Github/repos?Search=${encodeURIComponent(name)}&PageNumber=1&PageSize=100`);
  if (r.status === 404) throw new JobFailure(GITHUB_LINE, "blocks_os.github");
  const want = fullName.toLowerCase();
  const hit = objects(r.json).map(repoOf).find((x) => x.id && x.fullName.toLowerCase() === want);
  return hit ?? null;
}

/** The product's GitHub repository: the one the project names, else a new private one under the user's GitHub. */
export async function ensureGithubRepo(c: BlocksOsClient, o: { name: string; owner?: string; repoName?: string; description?: string; known?: string }): Promise<GithubRepo> {
  const named = o.owner && o.repoName ? `${o.owner}/${o.repoName}` : o.known || "";
  if (named) {
    const hit = await findGithubRepo(c, named);
    if (hit) return { ...hit, url: hit.url || `https://github.com/${hit.fullName}` };
    if (o.owner && o.repoName) {
      throw new JobFailure(`The repository ${named} is not reachable with the GitHub account connected to SELISE Blocks. Connect the account that owns it, or clear the repository on the project, then start it again.`, "blocks_os.repo_unreachable");
    }
  }
  const made = await c.call("release", "POST", "/Github/repos", { Name: o.name, Private: true, Description: o.description ?? "" });
  if (made.status === 404) throw new JobFailure(GITHUB_LINE, "blocks_os.github");
  const repo = repoOf(rec(data(made.json)));
  if (made.status >= 200 && made.status < 300 && repo.id && repo.fullName) return { ...repo, url: repo.url || `https://github.com/${repo.fullName}` };
  // a repository of that name exists already under the user's GitHub (an earlier, interrupted set-up): use it
  const again = objects((await c.call("release", "GET", `/Github/repos?Search=${encodeURIComponent(o.name)}&PageNumber=1&PageSize=100`)).json)
    .map(repoOf)
    .find((x) => x.id && x.fullName.split("/").pop()?.toLowerCase() === o.name.toLowerCase());
  if (again) return { ...again, url: again.url || `https://github.com/${again.fullName}` };
  throw new JobFailure("A GitHub repository for the app could not be created through SELISE Blocks. Start it again in a few minutes; if it fails again, ask the engine team to look into it.", "blocks_os.repo_create");
}

export interface ReleaseRepo {
  id: string;
  name: string;
  branch: string;
  url: string;
  deploymentType: string;
  deployed: boolean;
  appUrl: string;
}
const releaseRepoOf = (r: Row): ReleaseRepo => ({
  id: pick(r, ["itemId", "ItemId", "id", "repoId"]),
  name: pick(r, ["repoName", "RepoName", "name"]),
  branch: pick(r, ["branch", "Branch"]),
  url: pick(r, ["repoUrl", "RepoUrl"]),
  deploymentType: pick(r, ["deploymentType", "DeploymentType"]),
  deployed: Boolean(pick(r, ["deployedNamespace", "DeployedNamespace", "lastDeploymentDate", "LastDeploymentDate"])),
  appUrl: pick(r, ["customDeploymentUrl", "CustomDeploymentUrl", "defaultDeploymentUrl", "DefaultDeploymentUrl"]),
});

/** The project's Release repo for the GitHub repository on branch dev (null when not linked). */
export async function releaseRepo(c: BlocksOsClient, repo: GithubRepo): Promise<ReleaseRepo | null> {
  const r = await c.call("release", "GET", "/Build/repos-list");
  const rows = (Array.isArray(data(r.json)) ? (data(r.json) as unknown[]) : []).map(rec);
  const full = repo.fullName.toLowerCase();
  const mine = rows
    .filter((x) => text(x.SourceRepoId ?? x.sourceRepoId) === repo.id || pick(x, ["repoName", "RepoName"]).toLowerCase() === full || pick(x, ["repoUrl", "RepoUrl"]).toLowerCase() === repo.url.toLowerCase())
    .map(releaseRepoOf)
    .filter((x) => x.id);
  return mine.find((x) => x.branch === "dev") ?? mine.find((x) => !x.branch) ?? null;
}

/** The GitHub repository linked to the user's Blocks project (AddAsset), answered as its dev Release repo. */
export async function linkRepo(c: BlocksOsClient, repo: GithubRepo, sleep: (ms: number) => Promise<void>): Promise<ReleaseRepo> {
  const linked = await releaseRepo(c, repo);
  if (linked) return linked;
  const tenantGroupId = c.tenantId.replace(/^D/, "");
  const r = await c.call("os", "POST", "/Project/AddAsset", { tenantGroupId, resource: { resourceId: repo.id, name: repo.fullName, link: repo.url } });
  if (r.status < 200 || r.status >= 300 || rec(r.json).isSuccess === false) {
    throw new JobFailure("The app's repository could not be linked to your Blocks project. Start it again in a few minutes; if it fails again, ask the engine team to look into it.", "blocks_os.link");
  }
  for (let i = 0; i < 5; i += 1) {
    const now = await releaseRepo(c, repo);
    if (now) return now;
    await sleep(3_000);
  }
  throw new JobFailure("The app's repository was linked to your Blocks project, but Blocks Release does not show it yet. Start it again in a few minutes.", "blocks_os.link");
}

export interface PushCredential {
  username: string;
  token: string;
}
/** The user's push credential (never logged, never stored). */
export async function pushCredential(c: BlocksOsClient): Promise<PushCredential> {
  const r = await c.call("release", "GET", "/Github/credential");
  const body = rec(data(r.json));
  const token = pick(body, ["token", "Token"]);
  if (r.status === 404 || !token) throw new JobFailure(GITHUB_LINE, "blocks_os.github");
  return { username: pick(body, ["username", "Username"]) || "x-access-token", token };
}

/** The env that gives one git process the credential: the global config ignored, one helper that answers from an env
 *  variable (the token never appears in an argument, a URL or a file). */
export function credentialEnv(cred: PushCredential): Record<string, string> {
  return {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: '!f() { test "$1" = get || exit 0; echo "username=$MF_BLOCKS_OS_GIT_USER"; echo "password=$MF_BLOCKS_OS_GIT_TOKEN"; }; f',
    MF_BLOCKS_OS_GIT_USER: cred.username,
    MF_BLOCKS_OS_GIT_TOKEN: cred.token,
  };
}

/** The lane's env on a Blocks OS project: its own git pushes (deploy_ops.git_env -> `gh auth git-credential`) use the
 *  user's GitHub token through GH_TOKEN; the lane's AI agents never get it (git_auth.agent_env drops token variables). */
export async function blocksOsLaneEnv(c: BlocksOsClient): Promise<Record<string, string>> {
  const cred = await pushCredential(c);
  return { GH_TOKEN: cred.token, GITHUB_TOKEN: cred.token };
}

/** The local clone's origin is the repository (a plain https URL), and its HEAD goes to branch dev (never forced). */
export async function pushDev(exec: Exec, repoPath: string, repo: GithubRepo, cred: PushCredential): Promise<string> {
  const git = (args: string[], env?: Record<string, string>, timeoutMs = 60_000) => exec("git", ["-C", repoPath, ...args], { timeoutMs, ...(env ? { env } : {}) });
  const remote = `https://github.com/${repo.fullName}.git`;
  const had = await git(["remote", "get-url", "origin"]);
  const set = had.code === 0 ? await git(["remote", "set-url", "origin", remote]) : await git(["remote", "add", "origin", remote]);
  if (set.code !== 0) throw new JobFailure("The app's copy on the engine host could not be pointed at its GitHub repository. Ask the engine team to look into it.", "blocks_os.push");
  const pushed = await git(["push", "origin", "HEAD:refs/heads/dev"], credentialEnv(cred), 10 * 60_000);
  if (pushed.code !== 0) {
    throw new JobFailure(`The push of the app to GitHub (${repo.fullName}, branch dev) did not go through. Check that the GitHub account connected to SELISE Blocks may write to it, then start it again.`, "blocks_os.push");
  }
  return (await git(["rev-parse", "HEAD"])).stdout.trim();
}

export interface Hosting {
  hostingProviderId?: string;
  regionId?: string;
  machineConfigId?: string;
}
/** The first hosting provider / region / machine of Build/settings (the CLI's own default choice); none = the server's
 *  defaults. */
export async function hostingSettings(c: BlocksOsClient): Promise<Hosting> {
  const r = await c.call("release", "GET", "/Build/settings");
  const providers = Array.isArray(data(r.json)) ? (data(r.json) as unknown[]).map(rec) : [];
  const provider = providers[0];
  if (!provider) return {};
  const regions = (Array.isArray(provider.region) ? provider.region : Array.isArray(provider.regions) ? provider.regions : []).map(rec);
  const region = regions[0] ?? {};
  const machines = (Array.isArray(region.machineSpecs) ? region.machineSpecs : Array.isArray(region.machineConfigs) ? region.machineConfigs : []).map(rec);
  const machine = machines[0] ?? {};
  const id = (x: Row) => pick(x, ["id", "itemId", "Id"]) || undefined;
  return { hostingProviderId: id(provider), regionId: id(region), machineConfigId: id(machine) };
}

const buildIdOf = (json: unknown): string => {
  for (const r of [rec(json), rec(rec(json).data)]) {
    const id = pick(r, ["buildId", "BuildId", "itemId", "ItemId", "id", "buildID"]);
    if (id) return id;
  }
  return "";
};

const SUCCESS = new Set(["succeeded", "success", "completed"]);
const FAILURE = new Set(["failed", "error", "cancelled", "cancelledrunfinally", "stoppedrunfinally", "pipelinerunstopping", "pipelineruncancelled", "pipelineruncouldntcancel", "pipelineruntimeout", "timeout", "deleted"]);
/** Blocks Release's terminal statuses (the CLI's classifyBuildStatus, blocks-cli lib/release.ts). */
export function verdictOf(status: string): "succeeded" | "failed" | "running" {
  const s = status.toLowerCase();
  return SUCCESS.has(s) ? "succeeded" : FAILURE.has(s) ? "failed" : "running";
}
function statusOf(json: unknown, depth = 0): string {
  const r = rec(json);
  if (text(r.status)) return text(r.status);
  if (text(r.Status)) return text(r.Status);
  if (depth < 3) for (const k of ["data", "build", "Build"]) if (r[k] && typeof r[k] === "object") {
    const s = statusOf(r[k], depth + 1);
    if (s) return s;
  }
  return "";
}

/** The first deployment: run-build with the hosting settings, then Auto deploys for every later push. */
export async function firstBuild(c: BlocksOsClient, repo: ReleaseRepo, log: (line: string) => void): Promise<string> {
  const hosting = await hostingSettings(c);
  const r = await c.call("release", "POST", "/Build/run-build", { RepoId: repo.id, ...hosting });
  const id = buildIdOf(r.json);
  if (r.status < 200 || r.status >= 300 || !id) {
    throw new JobFailure("The first deployment of the app on your Blocks project could not be started. Start it again in a few minutes; if it fails again, ask the engine team to look into it.", "blocks_os.first_deploy");
  }
  // the same hosting ids again: the update writes what it is given
  const auto = await c.call("release", "POST", "/Build/repo-settings-update", { RepoId: repo.id, HostingProviderId: hosting.hostingProviderId ?? "", RegionId: hosting.regionId ?? "", MachineConfigId: hosting.machineConfigId ?? "", DeploymentType: "Auto" });
  if (auto.status < 200 || auto.status >= 300 || rec(auto.json).isSuccess === false) log("blocks os release: automatic deploys could not be switched on; later builds deploy by hand");
  return id;
}

/** A later deployment after the push: the webhook's build on an Auto repo (waited for a little), else a manual one. */
export async function laterBuild(c: BlocksOsClient, repo: ReleaseRepo, o: { since: number; commit: string; sleep: (ms: number) => Promise<void>; now: () => number; waitMs?: number }): Promise<string> {
  if (repo.deploymentType.toLowerCase() === "auto") {
    const until = o.now() + (o.waitMs ?? 90_000);
    while (o.now() < until) {
      const r = await c.call("release", "GET", `/Build/repo-details?RepoId=${encodeURIComponent(repo.id)}&branch=dev&pageNumber=1&pageSize=5`);
      const builds = rec(data(r.json)).Build ?? rec(data(r.json)).build;
      const rows = (Array.isArray(builds) ? builds : []).map(rec);
      const hit = rows.find((b) => {
        const commit = pick(b, ["commitId", "CommitId", "commitHash", "CommitHash", "commitSha", "CommitSha"]);
        if (commit && o.commit) return o.commit.startsWith(commit) || commit.startsWith(o.commit);
        const at = Date.parse(pick(b, ["createdDate", "CreatedDate", "startTime", "StartTime"]));
        return Number.isFinite(at) && at >= o.since - 30_000;
      });
      const id = hit ? pick(hit, ["itemId", "ItemId", "id", "buildId"]) : "";
      if (id) return id;
      await o.sleep(5_000);
    }
  }
  const r = await c.call("release", "POST", "/Build/manual", { RepoId: repo.id });
  const id = buildIdOf(r.json);
  if (r.status < 200 || r.status >= 300 || !id) {
    throw new JobFailure("The deployment of the app on your Blocks project could not be started. Start it again in a few minutes; if it fails again, ask the engine team to look into it.", "blocks_os.deploy");
  }
  return id;
}

/** Polls the build until a terminal status or the timeout ("timeout"). */
export async function waitBuild(c: BlocksOsClient, buildId: string, o: { sleep: (ms: number) => Promise<void>; now: () => number; timeoutMs: number; pollMs: number; tick?: () => Promise<void> | void }): Promise<{ status: string; verdict: "succeeded" | "failed" | "timeout" }> {
  const until = o.now() + o.timeoutMs;
  let status = "";
  for (;;) {
    await o.tick?.();
    const r = await c.call("release", "GET", `/Build?buildId=${encodeURIComponent(buildId)}`);
    status = statusOf(r.json) || status;
    const v = verdictOf(status);
    if (v !== "running") return { status, verdict: v };
    if (o.now() >= until) return { status: status || "running", verdict: "timeout" };
    await o.sleep(o.pollMs);
  }
}

// ------------------------------------------------------------------ the product app's Blocks settings

/** The Blocks hosts the generated app talks to on the Blocks developer platform (MF_BLOCKS_OS_*). */
export function appHosts(env: Record<string, string | undefined> = blocksOsEnv()): { api: string; iam: string } {
  const clean = (v: string | undefined) => String(v ?? "").trim().replace(/\/+$/, "");
  return { api: clean(env.MF_BLOCKS_OS_APP_API_URL), iam: clean(env.MF_BLOCKS_OS_IAM_URL) || "https://dev-iam.blocksdevelopers.com" };
}

const APP_CONFIG_FILES = ["Dockerfile", ".env.example", "server/config.ts"];
/** The app template's legacy Blocks hosts replaced by the platform's (pure). The tenant (x-blocks-key, BLOCKS_TENANT_ID)
 *  is already the user's Blocks OS tenant: the scaffold fills it from --tenant-id. */
export function withBlocksOsHosts(src: string, hosts: { api: string; iam: string }): string {
  let out = src.replace(/https:\/\/iam\.seliseblocks\.com/g, hosts.iam);
  if (hosts.api) out = out.replace(/https:\/\/api\.seliseblocks\.com/g, hosts.api);
  return out;
}

/** The scaffolded app pointed at the user's Blocks OS project; committed when something changed. */
export async function pointAppAtBlocksOs(exec: Exec, repoPath: string, log: (line: string) => void, env: Record<string, string | undefined> = blocksOsEnv()): Promise<boolean> {
  const hosts = appHosts(env);
  if (!hosts.api) log("blocks os app: MF_BLOCKS_OS_APP_API_URL is not set; the app keeps the template's API address");
  let changed = false;
  for (const rel of APP_CONFIG_FILES) {
    const file = path.join(repoPath, rel);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, "utf8");
    const after = withBlocksOsHosts(before, hosts);
    if (after !== before) {
      fs.writeFileSync(file, after);
      changed = true;
    }
  }
  if (!changed) return false;
  const who = { GIT_AUTHOR_NAME: GIT_AUTHOR.name, GIT_AUTHOR_EMAIL: GIT_AUTHOR.email, GIT_COMMITTER_NAME: GIT_AUTHOR.name, GIT_COMMITTER_EMAIL: GIT_AUTHOR.email };
  await exec("git", ["-C", repoPath, "add", "-A"], { timeoutMs: 60_000 });
  const c = await exec("git", ["-C", repoPath, "commit", "-m", "chore: point the app at its Blocks project"], { timeoutMs: 60_000, env: who });
  return c.code === 0;
}

// ------------------------------------------------------------------ the scaffold of a new product (no Blocks CLI)

/** The official engine's own `madp new-app` plan, its local steps only (copy the template with the tokens filled, git
 *  init, npm install, render, first commit, registry). The CLI steps (sign-in, project read, login client, GitHub
 *  through gh, data, release) are left out: on Blocks OS this file does them through the platform's APIs. */
export const SCAFFOLD_DRIVER = [
  "import sys",
  "from MADP.orchestrator.cli import new_app as na",
  "ctx = na.make_ctx(sys.argv[1:])",
  "na.preflight(ctx)",
  "keep = ('scaffold-app', 'git-init-app', 'npm-install-app', 'render-app', 'git-add-app', 'git-commit-app', 'register')",
  "for s in na.build_plan(ctx):",
  "    if s.id in keep:",
  "        na._execute(s, ctx)",
  "print('MADP_SCAFFOLD ok', flush=True)",
].join("\n");

// ------------------------------------------------------------------ the whole deploy

export interface BlocksOsDeployDeps {
  client?: BlocksOsClient;
  exec?: Exec;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** The smoke check's GET (status code; 0 when it did not answer). */
  probe?: (url: string) => Promise<number>;
  timeoutMs?: number;
  pollMs?: number;
}

export interface BlocksOsTarget {
  /** The product's MADP registry (its one repo is deployed). */
  registry: string;
  /** The GitHub repository name for a new one. */
  name: string;
  /** Set on OfficialApp to the deployed address. */
  url?: string;
}

const probeUrl = async (url: string): Promise<number> => {
  try {
    const r = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000) });
    return r.status;
  } catch {
    return 0;
  }
};

/** The project's Blocks OS client from the engine grant (blocks/blocksOs/client.ts). */
export async function projectClient(run: JobRun): Promise<BlocksOsClient> {
  const client = await blocksOsClientFor(run.projectId);
  if (!client) throw new JobFailure("This engine host is not set up to build on your own Blocks project yet. Ask the engine team to switch it on, then start it again.", "blocks_os.not_installed");
  return client;
}

/** Push the product's code to its dev branch and deploy it on the user's Blocks OS project (the steps above). Answers
 *  the recorded state; sets `app.url`. Fails the job in plain words; a grant that is gone asks the person to sign in. */
export async function deployOnBlocksOs(run: JobRun, app: BlocksOsTarget, step: (pct: number, line: string) => Promise<void>, deps: BlocksOsDeployDeps = {}): Promise<BlocksOsDeployState> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const exec = deps.exec ?? runCommand;
  const before = deployStateOf(run.p.project.BlocksOsDeployState);
  let state: BlocksOsDeployState = { repoId: "", repoFullName: "", repoUrl: "", buildId: "", status: "", url: "", at: "", error: "", ...(before ?? {}) };
  const save = async (patch: Partial<BlocksOsDeployState>) => {
    state = { ...state, ...patch, at: new Date(now()).toISOString() };
    await run.update("Project", run.projectId, { BlocksOsDeployState: JSON.stringify(state) }).catch((e: unknown) => run.log(`blocks os release: the deploy state was not written (${String(e).slice(0, 120)})`));
  };
  try {
    const c = deps.client ?? (await projectClient(run));
    const repos = deployOrder(registryRepos(parseRegistry(fs.readFileSync(app.registry, "utf8"))));
    if (repos.length !== 1) throw new JobFailure("This product has more than one repository; deploying it on its own Blocks project needs the one-repo layout. Ask the engine team to look into it.", "blocks_os.layout");
    const local = repos[0]!;

    await step(10, "Checking that GitHub is connected to your Blocks project.");
    if (!(await githubConnected(c))) throw new JobFailure(GITHUB_LINE, "blocks_os.github");

    const p = run.p.project;
    const gh = await ensureGithubRepo(c, { name: app.name, owner: text(p.RepoOwner), repoName: text(p.RepoName), known: state.repoFullName, description: `${run.p.name} (made with MADP Factory)` });
    const linked = await linkRepo(c, gh, sleep);
    await save({ repoId: linked.id, repoFullName: gh.fullName, repoUrl: gh.url, error: "" });
    run.log(`blocks os release: repository ${gh.fullName} linked (release repo ${linked.id})`);

    await step(12, `Publishing the code to GitHub (${gh.fullName}, branch dev).`);
    const since = now();
    const commit = await pushDev(exec, local.path, gh, await pushCredential(c));
    run.check();

    const first = !linked.deployed;
    await step(14, first ? "First deployment on your Blocks project." : "Deploying on your Blocks project.");
    const buildId = first ? await firstBuild(c, linked, (l) => run.log(l)) : await laterBuild(c, linked, { since, commit, sleep, now });
    await save({ buildId, status: "running" });
    const beat = () => run.heartbeat().catch(() => undefined);
    const done = await waitBuild(c, buildId, { sleep, now, timeoutMs: deps.timeoutMs ?? 30 * 60_000, pollMs: deps.pollMs ?? 10_000, tick: async () => { run.check(); await beat(); } });
    if (done.verdict !== "succeeded") {
      await save({ status: done.status, error: done.verdict === "timeout" ? "timeout" : "build_failed" });
      throw new JobFailure(
        done.verdict === "timeout"
          ? "The deployment on your Blocks project did not finish in time. It may still be running; start it again in a few minutes."
          : `The deployment on your Blocks project ended "${done.status || "failed"}". Start it again in a few minutes; if it fails again, ask the engine team to look into it.`,
        "blocks_os.deploy",
      );
    }
    const after = await releaseRepo(c, gh);
    const url = (after?.appUrl || "").replace(/\/+$/, "").replace(/^(?!https?:\/\/)(.+)$/, "https://$1");
    if (url) {
      const probe = deps.probe ?? probeUrl;
      let code = 0;
      for (let i = 0; i < 6 && !(code >= 200 && code < 400); i += 1) {
        code = await probe(`${url}/health/live`);
        if (!(code >= 200 && code < 400)) code = await probe(`${url}/`);
        if (!(code >= 200 && code < 400)) await sleep(5_000);
      }
      if (!(code >= 200 && code < 400)) {
        await save({ status: done.status, url, error: "smoke_failed" });
        throw new JobFailure("The app is deployed on your Blocks project, but it did not answer the smoke test. Start it again in a few minutes; if it still does not answer, ask the engine team to look into it.", "blocks_os.smoke");
      }
      app.url = url;
    }
    await save({ status: done.status, url, error: "" });
    run.log(`blocks os release: ${gh.fullName} ${commit.slice(0, 12)} build ${buildId} ${done.status}${url ? ` at ${url}` : ""}`);
    return state;
  } catch (e) {
    // a grant that is gone (BlocksOsGrantExpired, a JobFailure: "Sign in again so the team can keep building.")
    if (e instanceof BlocksOsGrantExpired) await save({ error: "grant_expired" });
    else if (e instanceof JobFailure && !state.error) await save({ error: e.code });
    throw e;
  }
}
