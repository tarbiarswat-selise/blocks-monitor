// The change analysis that reads the product's code and the project's research (kinds/changes/agentic.ts): the read-only
// session's CLI arguments (only Read, Grep and Glob; only the clones and the research library), the Claude runner's
// session on a fake CLI (argv, working folder, tool counts in the log, an end without an answer), the other runners
// refusing it, the plan and its switches, the research index in the material, and change.analyse with a stub runner:
// the session first, the single call as the fallback after a failure, a timeout or an unusable answer, and switched off.
// Never the real Claude CLI.
//   npx vitest run --config test/engine/vitest.config.ts test/engine/agenticAnalysis.test.ts
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "../../functions/_lib/gateway";
import { capKey } from "../../functions/_lib/ids";
import { parseChangeAnalysis } from "../../src/domain/changeAnalysis";
import { JOB_MAX_RUN_MS } from "../../src/domain/engineJob";
import { READ_TOOLS, REFUSED_TOOLS, claudeRunner, readSessionArgs, sessionActivity } from "../../server/local/engine/ai/claude.ts";
import { codexTextRunner } from "../../server/local/engine/ai/codex.ts";
import { setAiRunner, type AiRequest } from "../../server/local/engine/ai/index.ts";
import { indexLine, sizeText } from "../../server/local/engine/ai/material.ts";
import { ProjectView } from "../../server/local/engine/context.ts";
import { changeNames } from "../../server/local/engine/kinds/changes/ai.ts";
import {
  AGENTIC_TIMEOUT_MS, RESEARCH_INDEX_MAX, agenticEnabled, agenticInstructions, agenticPlan, agenticTimeoutMs, agenticTurns, relativeCodeAreas,
} from "../../server/local/engine/kinds/changes/agentic.ts";
import { appName } from "../../server/local/engine/official/app.ts";
import type { ProductCode } from "../../server/local/engine/official/fileMap.ts";
import { projectWorkspace } from "../../server/local/engine/projectFolder.ts";
import { makeWorld, type World } from "./harness";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madp-agentic-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const s = (v: unknown) => (typeof v === "string" ? v : "");
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const lines = (n: number): string => Array.from({ length: n }, (_, i) => `const line${i} = ${i};`).join("\n") + "\n";
const WRITERS = /^(Write|Edit|MultiEdit|NotebookEdit|Bash|WebFetch|WebSearch|Task|Agent)$|^mcp__/;

function gitRepo(dir: string, tracked: Record<string, string>): string {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-c", "init.defaultBranch=dev", "init", "-q"], { cwd: dir, env: gitEnv });
  for (const [rel, body] of Object.entries(tracked)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  execFileSync("git", ["add", "-f", "--", ...Object.keys(tracked)], { cwd: dir, env: gitEnv });
  return dir;
}

/** Every value that follows `name` in argv. */
const flag = (argv: readonly string[], name: string): string[] => argv.flatMap((a, i) => (a === name && i + 1 < argv.length ? [argv[i + 1]!] : []));

describe("the read-only session's arguments", () => {
  const a = path.join(tmp, "args", "repo-api");
  const b = path.join(tmp, "args", "sources");
  beforeAll(() => {
    fs.mkdirSync(a, { recursive: true });
    fs.mkdirSync(b, { recursive: true });
  });

  it("has only Read, Grep and Glob, refuses every writing tool, and reads only the folders it names", () => {
    const argv = readSessionArgs({ directories: [a, b, path.join(tmp, "missing"), "relative/dir", "/", `${a}/`, a], maxTurns: 40 });
    expect(flag(argv, "--tools")).toEqual(["Read,Grep,Glob"]);
    expect([...READ_TOOLS]).toEqual(["Read", "Grep", "Glob"]);
    expect(flag(argv, "--add-dir")).toEqual([a, b]); // nothing missing, relative or the root; each once
    expect(flag(argv, "--allowedTools")).toEqual([`Read(/${a}/**),Read(/${b}/**)`]);
    expect(flag(argv, "--permission-mode")).toEqual(["dontAsk"]);
    expect(flag(argv, "--max-turns")).toEqual(["40"]);
    const refused = flag(argv, "--disallowedTools")[0]!.split(",");
    for (const t of ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "WebFetch", "WebSearch", "Task"]) expect(refused).toContain(t);
    expect(refused).toEqual([...REFUSED_TOOLS]);
    // no tool that writes, runs or reaches out is available or allowed
    for (const t of [...flag(argv, "--tools")[0]!.split(","), ...flag(argv, "--allowedTools")[0]!.split(",").map((r) => r.replace(/\(.*$/, ""))]) {
      expect(t).not.toMatch(WRITERS);
    }
  });

  it("refuses to start without a folder it may read", () => {
    expect(() => readSessionArgs({ directories: [path.join(tmp, "missing"), "/", "rel"], maxTurns: 10 })).toThrow(/no folder to read/);
  });
});

describe("the Claude runner's read-only session (fake CLI)", () => {
  let root = "";
  let bin = "";
  let repo = "";
  let research = "";
  const logs: string[] = [];
  const line = (o: object) => JSON.stringify(o);
  const transcript = (result: object) => [
    line({ type: "system", subtype: "init", tools: ["Read", "Grep", "Glob"] }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Looking for the invoice screen." }, { type: "tool_use", id: "t1", name: "Grep", input: { pattern: "invoice" } }] } }),
    line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "src/pages/Invoices.tsx" }] } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "x" } }, { type: "tool_use", id: "t3", name: "Read", input: { file_path: "y" } }] } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t4", name: "StructuredOutput", input: { ok: true } }] } }),
    line(result),
  ].join("\n");

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(tmp, "cli-"));
    bin = path.join(root, "claude");
    repo = path.join(root, "clones", "shop-web");
    research = path.join(root, "brief", "sources");
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(research, { recursive: true });
    logs.length = 0;
    fs.writeFileSync(bin, [
      "#!/bin/sh",
      'dir=$(dirname "$0")',
      'printf "%s\\0" "$@" > "$dir/argv.bin"',
      'pwd > "$dir/cwd.txt"',
      "cat > /dev/null",
      'cat "$dir/out.jsonl"',
      'exit "$(cat "$dir/code")"',
      "",
    ].join("\n"), { mode: 0o755 });
    vi.stubEnv("MADP_FALLBACK_HOME", path.join(root, "madp-home"));
    vi.stubEnv("MADP_FALLBACK_KEY_FILE", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-oauth-login");
    vi.stubEnv("MF_ENGINE_AI_CLAUDE_BINARY", bin);
  });
  afterEach(() => vi.unstubAllEnvs());

  const cli = (out: string, code = 0) => {
    fs.writeFileSync(path.join(root, "out.jsonl"), `${out}\n`);
    fs.writeFileSync(path.join(root, "code"), String(code));
  };
  const argv = () => fs.readFileSync(path.join(root, "argv.bin"), "utf8").split("\0").slice(0, -1);
  const ask = (extra: Partial<AiRequest> = {}) =>
    claudeRunner({ system: "Analyse", prompt: "The request", schema: { type: "object" }, timeoutMs: 20_000, log: (l) => logs.push(l), readSession: { directories: [repo, research], maxTurns: 40 }, ...extra });

  it("runs with only the read tools over the clones and the research, in an empty folder of its own, and logs what it read", async () => {
    cli(transcript({ type: "result", subtype: "success", is_error: false, num_turns: 4, result: "", structured_output: { ok: true }, permission_denials: [{ tool_name: "Read" }] }));
    await expect(ask()).resolves.toEqual({ ok: true });
    const a = argv();
    expect(flag(a, "--tools")).toEqual(["Read,Grep,Glob"]);
    expect(flag(a, "--add-dir")).toEqual([repo, research]);
    expect(flag(a, "--allowedTools")).toEqual([`Read(/${repo}/**),Read(/${research}/**)`]);
    expect(flag(a, "--permission-mode")).toEqual(["dontAsk"]);
    expect(flag(a, "--mcp-config")).toEqual(['{"mcpServers":{}}']);
    expect(a).toContain("--strict-mcp-config");
    expect(flag(a, "--output-format")).toEqual(["stream-json"]);
    expect(flag(a, "--setting-sources")).toEqual([""]);
    expect(a.filter((x) => x === "--tools")).toHaveLength(1);
    expect(a.filter((x) => x === "--allowedTools")).toHaveLength(1);
    // the working folder is a fresh one of its own (removed afterwards), never a clone or the research
    const cwd = fs.readFileSync(path.join(root, "cwd.txt"), "utf8").trim();
    expect([repo, research]).not.toContain(cwd);
    expect(cwd.startsWith(path.join(os.tmpdir(), "madp-engine-ai"))).toBe(true);
    expect(fs.existsSync(cwd)).toBe(false);
    expect(logs).toContainEqual(expect.stringMatching(/^read-only session finished: 3 tool calls \(Read 2, Grep 1\), 1 refused, 4 turns, \d+\.\d s$/));
  });

  it("says why when the session ends without an answer (its turn cap), with what it read", async () => {
    cli(transcript({ type: "result", subtype: "error_max_turns", is_error: true, num_turns: 40 }), 1);
    await expect(ask()).rejects.toThrow("the read-only session ended without an answer (error_max_turns)");
    expect(logs).toContainEqual(expect.stringMatching(/^read-only session failed: 3 tool calls \(Read 2, Grep 1\), 40 turns/));
    cli(transcript({ type: "result", subtype: "error_max_budget_usd", is_error: true }), 0);
    await expect(ask()).rejects.toThrow("(error_max_budget_usd)");
  });

  it("is never a Make session as well, and needs a folder to read", async () => {
    cli(transcript({ type: "result", subtype: "success", is_error: false, structured_output: { ok: true } }));
    await expect(ask({ makeSession: { directory: root, mcpConfig: path.join(root, "mcp.json") } })).rejects.toThrow(/never both/);
    await expect(ask({ readSession: { directories: [path.join(root, "nowhere")], maxTurns: 5 } })).rejects.toThrow(/no folder to read/);
    expect(fs.existsSync(path.join(root, "argv.bin"))).toBe(false); // the CLI never started
  });

  it("the plain call stays tool-free", async () => {
    cli(line({ type: "result", subtype: "success", is_error: false, structured_output: { ok: true } }));
    await expect(ask({ readSession: undefined })).resolves.toEqual({ ok: true });
    const a = argv();
    expect(flag(a, "--tools")).toEqual([""]);
    expect(a).not.toContain("--add-dir");
    expect(flag(a, "--output-format")).toEqual(["json"]);
    expect(logs.some((l) => l.startsWith("read-only session"))).toBe(false);
  });

  it("counts tool calls from a transcript, and skips lines that are not JSON", () => {
    expect(sessionActivity(`noise\n${transcript({ type: "result", subtype: "success", num_turns: 2 })}\n{broken`)).toEqual({ tools: { Grep: 1, Read: 2 }, calls: 3, refused: 0, turns: 2, ended: "success" });
  });

  it("the other runners refuse a read-only session (the analysis then falls back)", async () => {
    await expect(codexTextRunner({ system: "x", prompt: "y", schema: {}, timeoutMs: 1000, readSession: { directories: [repo], maxTurns: 5 } })).rejects.toThrow(/no read-only file session/);
  });
});

describe("the plan, its switches and its limits", () => {
  const dir = path.join(tmp, "plan");
  const repoDir = path.join(dir, "shop-api");
  const kb = path.join(dir, "brief");
  beforeAll(() => {
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(path.join(kb, "sources", "file-1"), { recursive: true });
  });
  const code = (): ProductCode => ({ name: "shop", description: "", agentRules: [], repos: [{ key: "api", role: "api", dir: repoDir, entries: [] }, { key: "web", role: "web", entries: [] }], map: "" });
  const file = { ref: "DocFile:file-1", name: "Regeln.pdf", mime: "application/pdf", status: "ready", ready: true, by: "u", storageObjectId: "o", sizeBytes: 2048, extraction: { sourceId: "file-1", status: "ready", summary: "Die Regeln.", observationCount: 2 } };

  afterEach(() => setAiRunner(null));

  it("is on by default on the host, off in unit tests unless switched on, and MF_ANALYSIS_AGENTIC=0 turns it off", () => {
    expect(agenticEnabled({})).toBe(true);
    expect(agenticEnabled({ VITEST: "true" })).toBe(false);
    expect(agenticEnabled({ VITEST: "true", MF_ANALYSIS_AGENTIC: "1" })).toBe(true);
    expect(agenticEnabled({ MF_ANALYSIS_AGENTIC: "0" })).toBe(false);
    expect(agenticEnabled({ MF_ANALYSIS_AGENTIC: "off" })).toBe(false);
    expect(agenticPlan({ code: code(), kbDir: kb, files: [file], env: { MF_ANALYSIS_AGENTIC: "0" } })).toEqual({ plan: null, why: "reading the code is switched off (MF_ANALYSIS_AGENTIC=0)" });
  });

  it("reads only the clones on this host and the research library, with the time and turn caps", () => {
    setAiRunner(async () => ({}));
    const { plan } = agenticPlan({ code: code(), kbDir: kb, files: [file], env: { MF_ANALYSIS_AGENTIC: "1" } });
    expect(plan!.repos).toEqual([{ key: "api", role: "api", dir: repoDir }]); // web has no clone here
    expect(plan!.session.directories).toEqual([repoDir, path.join(kb, "sources")]);
    expect(plan!.research).toEqual({ dir: path.join(kb, "sources"), documents: [{ folder: "file-1", name: "Regeln.pdf" }] });
    expect(plan!.session.maxTurns).toBe(40);
    expect(plan!.timeoutMs).toBe(AGENTIC_TIMEOUT_MS);
    // no research library: the clones only
    expect(agenticPlan({ code: code(), kbDir: path.join(dir, "no-brief"), files: [], env: { MF_ANALYSIS_AGENTIC: "1" } }).plan!.session.directories).toEqual([repoDir]);
  });

  it("runs as one call without the code here, without a clone, or with a runner that cannot read files", () => {
    setAiRunner(async () => ({}));
    expect(agenticPlan({ code: null, kbDir: kb, files: [], env: { MF_ANALYSIS_AGENTIC: "1" } }).why).toBe("the product's code is not on this host");
    expect(agenticPlan({ code: { ...code(), repos: [{ key: "web", role: "web", entries: [] }] }, kbDir: kb, files: [], env: { MF_ANALYSIS_AGENTIC: "1" } }).why).toBe("no repository clone to read on this host");
    setAiRunner(null);
    expect(agenticPlan({ code: code(), kbDir: kb, files: [], env: { MF_ANALYSIS_AGENTIC: "1", AI_RUNNER: "codex" } }).why).toBe("the engine's AI runner cannot read files (only the Claude runner can)");
    expect(agenticPlan({ code: code(), kbDir: kb, files: [], env: { MF_ANALYSIS_AGENTIC: "1", AI_RUNNER: "claude" } }).plan).not.toBeNull();
  });

  it("keeps its caps within bounds, and the job's run time covers the session and the fallback", () => {
    expect(agenticTimeoutMs({})).toBe(600_000);
    expect(agenticTimeoutMs({ MF_ANALYSIS_AGENTIC_TIMEOUT_MS: "120000" })).toBe(120_000);
    expect(agenticTimeoutMs({ MF_ANALYSIS_AGENTIC_TIMEOUT_MS: "5" })).toBe(60_000);
    expect(agenticTurns({})).toBe(40);
    expect(agenticTurns({ MF_ANALYSIS_AGENTIC_MAX_TURNS: "500" })).toBe(100);
    const longest = agenticTimeoutMs({ MF_ANALYSIS_AGENTIC_TIMEOUT_MS: "1e12" });
    expect(JOB_MAX_RUN_MS["change.analyse"]).toBeGreaterThanOrEqual(longest + 2 * 240_000);
  });

  it("names the folders, the documents and how to work, and asks instead of guessing only while questions are allowed", () => {
    setAiRunner(async () => ({}));
    const { plan } = agenticPlan({ code: code(), kbDir: kb, files: [file], env: { MF_ANALYSIS_AGENTIC: "1" } });
    const text = agenticInstructions(plan!, 2);
    expect(text).toContain(`- \`api\` (api): ${repoDir}`);
    expect(text).toContain(`research library (the text of every document the client shared, as it was read; any language): ${path.join(kb, "sources")}`);
    expect(text).toContain('  - file-1/ : "Regeln.pdf"');
    expect(text).toMatch(/Search the research library for the domain terms/);
    expect(text).toMatch(/ask a precise question/);
    expect(agenticInstructions(plan!, 0)).toMatch(/Every question has been answered/);
    expect(agenticInstructions({ ...plan!, research: null }, 1)).toContain("no research library on this machine");
  });

  it("makes a path written from a clone's folder relative to that clone", () => {
    const repos = [{ key: "api", role: "api", dir: "/srv/p/shop-api" }, { key: "web", role: "web", dir: "/srv/p/shop-web" }];
    expect(relativeCodeAreas({ kind: "change", codeAreas: [{ repo: "api", path: "/srv/p/shop-web/src/App.tsx" }, { repo: "api", path: "src/routes/a.ts" }, "odd"] }, repos)).toEqual({
      kind: "change",
      codeAreas: [{ repo: "web", path: "src/App.tsx" }, { repo: "api", path: "src/routes/a.ts" }, "odd"],
    });
    expect(relativeCodeAreas(null, repos)).toBeNull();
  });
});

describe("the research index", () => {
  it("names the folder, the size and what the reading found, in one line", () => {
    expect(sizeText(0)).toBe("");
    expect(sizeText(900)).toBe("900 B");
    expect(sizeText(12_345)).toBe("12 KB");
    expect(sizeText(3 * 1024 * 1024)).toBe("3.0 MB");
    const f = { name: "Tarife.pdf", sizeBytes: 12_345, extraction: { sourceId: "x", status: "ready", summary: "Die Tarife\n  für 2026.", observationCount: 1 } };
    expect(indexLine("F2", f, "Research/Pricing")).toBe('[F2] File "Research/Pricing/Tarife.pdf" (12 KB): Die Tarife für 2026.');
    expect(indexLine("F3", { ...f, sizeBytes: 0, extraction: null }, "")).toBe('[F3] File "Tarife.pdf"');
  });
});

// ── change.analyse ───────────────────────────────────────────────────────────────────────────────────────────────────

const PROJECT = "Service Technician Portal";

function answerOf(names: ReturnType<typeof changeNames>, over: Record<string, unknown> = {}) {
  return {
    kind: "change",
    scopeChange: false,
    summary: "Invoices can be filtered by their due date, so overdue ones are found at once.",
    impact: { features: names.features.slice(0, 1), stories: [], screens: [], milestones: [] },
    conflicts: [],
    risks: ["The invoice list's API route is shared with the ledger export; its answer must stay the same."],
    acceptanceCriteria: ["The invoice list filters by due date.", "The ledger export is unchanged."],
    tickets: [{ title: "Due-date filter", description: "web: src/pages/Invoices.tsx gets a due-date filter; api: src/routes/invoices.ts accepts dueBefore." }],
    questions: [],
    ...over,
  };
}

describe("change.analyse reading the code and the research", () => {
  let w: World;
  let root = "";
  let prevRoot: string | undefined;
  let pid = "";
  let api = "";
  let web = "";
  let sources = "";
  let fileId = "";
  let calls: AiRequest[] = [];
  let crNumber = 120;
  const install = (fn: (r: AiRequest) => unknown) => setAiRunner(async (r) => { calls.push(r); return fn(r); });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(tmp, "engine-root-"));
    prevRoot = process.env.MF_ENGINE_ROOT;
    process.env.MF_ENGINE_ROOT = root;
    w = await makeWorld({ engine: { projectFolder: (ws, id, o) => projectWorkspace(root, ws, id, o) } });
    const p = w.project(PROJECT);
    pid = s(p.ItemId);
    const stamp = { WorkspaceId: p.WorkspaceId, ReaderIds: p.ReaderIds, CreatedByUserId: p.CreatedByUserId, UpdatedByUserId: p.CreatedByUserId };
    // the product's code: its registry and two clones
    const madp = path.join(projectWorkspace(root, s(p.WorkspaceId), pid).dir, "madp");
    const name = appName(PROJECT, pid);
    api = gitRepo(path.join(madp, `${name}-api`), { "src/routes/invoices.ts": lines(40), "package.json": "{}\n" });
    web = gitRepo(path.join(madp, `${name}-web`), { "src/pages/Invoices.tsx": lines(120), "package.json": "{}\n" });
    fs.writeFileSync(path.join(madp, `${name}.yml`), ["project: x", "repos:", "  web:", "    role: web", "  api:", "    role: api", ""].join("\n"));
    // the research: one read document in a folder, and many more files than the index lists
    const folder = w.store.insert("DocFolder", { ProjectId: pid, ParentId: "", Name: "Research", Kind: "folder", SortOrder: 1, Status: "active", ...stamp, RequestKey: capKey("test:agentic-folder") } as Row);
    const doc = w.store.insert("DocFile", {
      ProjectId: pid, FolderId: s(folder.ItemId), Name: "Mahnwesen.md", StoredName: "1.md", Mime: "text/markdown", SizeBytes: 12_345, StorageObjectId: "", Status: "ready", SortOrder: 1,
      ...stamp, RequestKey: capKey("test:agentic-doc"),
    } as Row);
    fileId = s(doc.ItemId);
    for (let i = 0; i < RESEARCH_INDEX_MAX + 5; i++) {
      w.store.insert("DocFile", {
        ProjectId: pid, FolderId: "", Name: `Protokoll ${String(i).padStart(2, "0")}.txt`, StoredName: `${i + 2}.txt`, Mime: "text/plain", SizeBytes: 900, StorageObjectId: "", Status: "ready", SortOrder: i + 2,
        ...stamp, RequestKey: capKey(`test:agentic-more-${i}`),
      } as Row);
    }
    const { knowledgeBaseDir } = await import("../../server/api/knowledgeBase.ts");
    sources = path.join(knowledgeBaseDir(s(p.WorkspaceId), pid), "sources");
    fs.mkdirSync(path.join(sources, fileId), { recursive: true });
    fs.writeFileSync(path.join(sources, fileId, "meta.json"), JSON.stringify({ sourceId: fileId, status: "ready", summary: "Mahnstufen: erste Mahnung nach 10 Tagen, zweite nach 20 Tagen.", observationCount: 2 }));
    fs.writeFileSync(path.join(sources, fileId, "full-text.md"), "# Mahnwesen\nErste Mahnung nach 10 Tagen.\n");
  });
  afterAll(() => {
    if (prevRoot === undefined) delete process.env.MF_ENGINE_ROOT;
    else process.env.MF_ENGINE_ROOT = prevRoot;
    w?.close();
  });
  beforeEach(() => vi.stubEnv("MF_ANALYSIS_AGENTIC", "1"));
  afterEach(() => {
    setAiRunner(null);
    vi.unstubAllEnvs();
    calls = [];
  });

  async function analyse(title: string): Promise<{ job: Row; crId: string; log: string[] }> {
    const p = w.project(PROJECT);
    crNumber += 1;
    const from = w.log.length;
    const res = await w.gw.insert("ChangeRequest", {
      WorkspaceId: p.WorkspaceId, ReaderIds: p.ReaderIds, CreatedByUserId: p.CreatedByUserId, UpdatedByUserId: p.CreatedByUserId,
      ProjectId: pid, Number: crNumber, Lane: "enhance", FeatureRef: "", Title: title, Description: "mahnungen sollen früher raus",
      Status: "analysing", Version: "", RequestedByUserId: p.CreatedByUserId, EngineJobId: "", RequestKey: `t:agentic:${crNumber}`,
    });
    const crId = res.itemId!;
    const id = await w.queue({ project: PROJECT, kind: "change.analyse", input: { projectId: pid, changeRequestId: crId }, target: { type: "ChangeRequest", id: crId }, key: `agentic-${crId}` });
    await w.settle();
    return { job: w.get("EngineJob", id), crId, log: w.log.slice(from) };
  }
  const names = () => changeNames(new ProjectView(w.store, pid));
  const indexOf = (prompt: string): string[] => {
    const at = prompt.indexOf("The project's research index");
    expect(at, "the research index is in the ask").toBeGreaterThan(-1);
    return prompt.slice(at).split("\n\n")[0]!.split("\n");
  };

  it("reads the clones and the research first, read-only, and keeps the answer it grounds in real files", async () => {
    const before = fs.readdirSync(api).concat(fs.readdirSync(web));
    install(() => answerOf(names(), { codeAreas: [{ repo: "api", path: `${web}/src/pages/Invoices.tsx` }, { repo: "api", path: "src/routes/invoices.ts" }] }));
    const { job, crId, log } = await analyse("Dunning earlier");
    expect(job.Status, `${s(job.Message)}\n${log.join("\n")}`).toBe("succeeded");
    expect(calls).toHaveLength(1);
    const ask = calls[0]!;
    expect(ask.readSession).toEqual({ directories: [web, api, sources], maxTurns: 40, effort: "medium" });
    expect(ask.timeoutMs).toBeGreaterThan(590_000); // its own cap, not the short calls' one
    expect(ask.system).toContain("read-only tools (Read, Grep, Glob)");
    // everything the single call has, with the instructions in front
    expect(ask.prompt.startsWith("HOW TO WORK ON THIS REQUEST")).toBe(true);
    expect(ask.prompt).toContain(`- \`web\` (web): ${web}`);
    expect(ask.prompt).toContain(`): ${sources}`);
    expect(ask.prompt).toContain(`  - ${fileId}/ : "Mahnwesen.md"`);
    expect(ask.prompt).toContain("What the person wrote:\nmahnungen sollen früher raus");
    expect(ask.prompt).toContain("FILE MAP");
    expect(ask.prompt).toContain("src/pages/ (1 file, 120 lines): Invoices.tsx 120");
    expect((ask.schema as { properties: Record<string, unknown> }).properties.codeAreas).toBeDefined();
    // the research index: folder, size and gist; capped
    const index = indexOf(ask.prompt);
    expect(index).toContainEqual(expect.stringMatching(/^\[F\d+\] File "Research\/Mahnwesen\.md" \(12 KB\): Mahnstufen: erste Mahnung nach 10 Tagen/));
    expect(index.filter((l) => l.startsWith("[F")).length).toBe(RESEARCH_INDEX_MAX);
    expect(index[index.length - 1]).toMatch(/^… and \d+ more files \(not listed here\)$/);

    const a = parseChangeAnalysis(w.get("ChangeRequest", crId).Analysis)!;
    expect(a.codeAreas).toEqual(["web: src/pages/Invoices.tsx", "api: src/routes/invoices.ts"]);
    expect(w.get("ChangeRequest", crId).Status).toBe("review");
    expect(log).toContainEqual(expect.stringMatching(/reading with read-only tools: web, api, research library \(1 document\); at most 40 turns and 600 s/));
    expect(log).toContainEqual(expect.stringMatching(/AI change analysis, reading the code: Claude answer used/));
    expect(fs.readdirSync(api).concat(fs.readdirSync(web))).toEqual(before);
  });

  it("falls back to the single call at once when the session times out (never runs it twice)", async () => {
    install((r) => {
      if (r.readSession) throw new Error("timed out after 600 s");
      return answerOf(names(), { codeAreas: [{ repo: "web", path: "src/pages/Invoices.tsx" }] });
    });
    const { job, crId, log } = await analyse("Dunning earlier, slow");
    expect(job.Status, `${s(job.Message)}\n${log.join("\n")}`).toBe("succeeded");
    expect(calls.map((c) => !!c.readSession)).toEqual([true, false]);
    // the fallback is the single call as before: no tools, no host paths, the same schema
    const single = calls[1]!;
    expect(single.prompt).not.toContain("HOW TO WORK ON THIS REQUEST");
    expect(single.prompt).not.toContain(root);
    expect(single.system).not.toContain("read-only tools");
    expect(single.timeoutMs).toBeLessThanOrEqual(240_000);
    expect(single.schema).toEqual(calls[0]!.schema);
    expect(indexOf(single.prompt)).toContainEqual(expect.stringContaining('File "Research/Mahnwesen.md" (12 KB)'));
    expect(log).toContainEqual(expect.stringMatching(/AI change analysis, reading the code: FALLBACK to the single-call analysis \(timed out after 600 s\)/));
    expect(log.some((l) => /reading the code: retrying once/.test(l))).toBe(false);
    expect(parseChangeAnalysis(w.get("ChangeRequest", crId).Analysis)!.codeAreas).toEqual(["web: src/pages/Invoices.tsx"]);
  });

  it("falls back after an unusable answer and its one retry", async () => {
    install((r) => (r.readSession ? { kind: "nonsense" } : answerOf(names())));
    const { job, log } = await analyse("Dunning earlier, confused");
    expect(job.Status, `${s(job.Message)}\n${log.join("\n")}`).toBe("succeeded");
    expect(calls.map((c) => !!c.readSession)).toEqual([true, true, false]);
    expect(calls[1]!.timeoutMs).toBeLessThanOrEqual(calls[0]!.timeoutMs); // the retry gets what is left of the cap
    expect(log).toContainEqual(expect.stringMatching(/reading the code: retrying once/));
    expect(log).toContainEqual(expect.stringMatching(/reading the code: FALLBACK to the single-call analysis/));
  });

  it("falls back when the session cannot start (a runner without file reading)", async () => {
    install((r) => {
      if (r.readSession) throw new Error("the Codex runner has no read-only file session");
      return answerOf(names());
    });
    const { job, log } = await analyse("Dunning earlier, other runner");
    expect(job.Status).toBe("succeeded");
    expect(calls.map((c) => !!c.readSession)).toEqual([true, false]);
    expect(log).toContainEqual(expect.stringMatching(/FALLBACK to the single-call analysis \(the Codex runner has no read-only file session\)/));
  });

  it("MF_ANALYSIS_AGENTIC=0: the single call only, and the log says why", async () => {
    vi.stubEnv("MF_ANALYSIS_AGENTIC", "0");
    install(() => answerOf(names()));
    const { job, log } = await analyse("Dunning earlier, switched off");
    expect(job.Status).toBe("succeeded");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.readSession).toBeUndefined();
    expect(calls[0]!.prompt).not.toContain("HOW TO WORK ON THIS REQUEST");
    expect(log).toContainEqual(expect.stringMatching(/single-call analysis \(reading the code is switched off \(MF_ANALYSIS_AGENTIC=0\)\)/));
  });

  it("fails honestly when neither the session nor the single call answers", async () => {
    install(() => ({}));
    const { job, crId } = await analyse("Dunning earlier, nothing");
    expect(job.Status).toBe("failed");
    expect(calls.map((c) => !!c.readSession)).toEqual([true, true, false, false]);
    expect(w.get("ChangeRequest", crId).Status).toBe("failed");
  });
});
