// The Claude call behind the engine's visible text: one print-mode run of the local Claude CLI (the same sign-in and
// isolation as the attachment extraction, server/api/extraction/claudeRunner.ts), with no tools, no MCP servers, no
// settings or hooks, its own short system prompt, and the answer constrained to a JSON schema. One call at a time per
// slot (at most AI_SLOTS at once), a hard timeout, and a stop when the job is cancelled.
//
// Settings (all optional):
//   MF_ENGINE_AI_MODEL       the model (default "sonnet")
//   MF_ENGINE_AI_EFFORT      the effort level (default "low": the answers are short, structured writing)
//                            (a call or a Figma session that names its own model or effort, such as the screen designer
//                            and its review, uses that instead: MF_ENGINE_FIGMA_MODEL / MF_ENGINE_FIGMA_EFFORT)
//   MF_ENGINE_AI_CLAUDE_BINARY / MF_EXTRACTION_CLAUDE_BINARY / MADP_CLAUDE_BIN   the CLI; else `claude` on the PATH,
//                            else ~/.local/bin/claude, else the newest Claude Code native binary of the VS Code extension
//
// Out of AI capacity (the subscription's usage limit, a rate limit, an overloaded API): the call runs once more on the
// operator's fallback API key when one is stored, else the job fails with code ai.capacity and a plain message
// (server/api/extraction/claudeCapacity.ts).
//
// A read-only session (AiRequest.readSession, the change analysis reading the product's code and the project's research)
// is the one exception to "no tools" outside the Figma sessions: the CLI gets only Read, Grep and Glob (readSessionArgs),
// every writing, shell, web, agent and MCP tool refused by name, the permission mode that refuses whatever no rule
// allows, and the folders it names as its only extra working directories (each also in a Read rule), in an empty
// temporary working directory. Its transcript is read for the tool calls it made (the job's log says how many of which).
import { execRunner as execFile } from "./runnerProcess.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { CAPACITY_CODE, isCapacityError, runWithCapacityFallback, type CliRun } from "../../../api/extraction/claudeCapacity.ts";
import { parseClaudeResult } from "../../../api/extraction/claudeRunner.ts";
import { runnerEnvironment } from "../../../api/extraction/runnerContract.ts";
import { JobFailure } from "../run.ts";
import { validateFigmaMcp } from "./figmaConfig.ts";
import { providerExitError } from "./providerLogs.ts";

/** A read-only Claude session over a few folders on the engine host (claude.ts readSessionArgs). */
export interface ReadSession {
  /** The only folders the session may read (absolute; each product repository, the research library). */
  directories: readonly string[];
  /** The most turns the session may take before it must answer. */
  maxTurns: number;
  /** The effort level (else MF_ENGINE_AI_EFFORT, else "low"). */
  effort?: string;
  maxBudgetUsd?: number;
}

export interface AiRequest {
  /** Explicit owner-engine capability; never populated from browser input. Other writers remain tool-free. */
  makeSession?: { directory: string; mcpConfig: string; binary?: string; model?: string; effort?: string; authDirectory?: string; readOnly?: boolean; inspectCapabilities?: boolean; maxBudgetUsd?: number; maxTurns?: number };
  /** The model and effort of this one call (the screen review), ahead of the session's and the engine's own. */
  model?: string;
  effort?: string;
  /** A read-only session over these folders (Read, Grep and Glob only); set by the engine's own code, never from input.
   *  Only the Claude runner has it: the other runners refuse a request that carries it. */
  readSession?: ReadSession;
  /** What the model is (its short system prompt). */
  system: string;
  /** The task with the project's material. */
  prompt: string;
  /** JSON schema of the answer (object at the top). */
  schema: object;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Pictures the model looks at with the prompt (PNG, JPEG, WebP or GIF; people's attachments, ai/attachments.ts). */
  images?: readonly AiImage[];
  /** The job's log, for what the runner did about the AI capacity (never a key or a prompt). */
  log?: (line: string) => void;
}

export interface AiImage {
  mimeType: string;
  data: Uint8Array;
  /** What the picture is, in the prompt's words ("hero.png, attached to the comment on Landing Hero"). */
  label?: string;
}

/** The image types Claude reads. */
export const AI_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** The stream-json user message: the pictures (each with its label), then the prompt. */
export function imageMessage(prompt: string, images: readonly AiImage[]): string {
  const content: object[] = [];
  images.forEach((img, i) => {
    content.push({ type: "text", text: `Picture ${i + 1}${img.label ? `: ${img.label}` : ""}` });
    content.push({ type: "image", source: { type: "base64", media_type: img.mimeType, data: Buffer.from(img.data).toString("base64") } });
  });
  content.push({ type: "text", text: prompt });
  return JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
}

/** The only tools a read-only session has. */
export const READ_TOOLS = ["Read", "Grep", "Glob"] as const;
/** The tools a read-only session refuses by name as well (besides having only READ_TOOLS and no MCP server). */
export const REFUSED_TOOLS = [
  "Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "BashOutput", "KillShell", "WebFetch", "WebSearch",
  "Task", "Agent", "TodoWrite", "ExitPlanMode", "SlashCommand", "Skill", "ListMcpResourcesTool", "ReadMcpResourceTool",
] as const;

/** The folders a read-only session may read: absolute, existing folders, never the file system's root, each once
 *  (pure apart from the existence check). */
export function readFolders(directories: readonly string[]): string[] {
  const out: string[] = [];
  for (const d of directories) {
    if (typeof d !== "string" || !isAbsolute(d) || /[\0\r\n,()]/.test(d)) continue;
    const dir = resolve(d);
    if (dir === resolve("/") || out.includes(dir)) continue;
    try {
      if (statSync(dir).isDirectory()) out.push(dir);
    } catch {
      /* not there */
    }
  }
  return out;
}

/** The CLI arguments of a read-only session: only Read, Grep and Glob; the rest refused; the permission mode that
 *  refuses whatever no rule allows; the folders as extra working directories with a Read rule each; a turn cap.
 *  Throws when no folder is left (the caller falls back to its tool-less call). */
export function readSessionArgs(s: ReadSession): string[] {
  const dirs = readFolders(s.directories);
  if (!dirs.length) throw new Error("no folder to read");
  return [
    "--tools", READ_TOOLS.join(","),
    "--disallowedTools", REFUSED_TOOLS.join(","),
    "--permission-mode", "dontAsk",
    ...dirs.flatMap((d) => ["--add-dir", d]),
    // "//" starts an absolute path in a permission rule; Read rules apply to Grep and Glob as well
    "--allowedTools", dirs.map((d) => `Read(/${d}/**)`).join(","),
    "--max-turns", String(Math.max(1, Math.round(s.maxTurns))),
    "--max-budget-usd", String(s.maxBudgetUsd ?? 5),
  ];
}

export interface SessionActivity {
  /** Tool calls by tool name (the structured answer itself not counted). */
  tools: Record<string, number>;
  calls: number;
  /** Calls the CLI refused (its permission_denials). */
  refused: number;
  turns: number | null;
  /** How the session ended (the result's subtype: "success", "error_max_turns"…), or null without a result. */
  ended: string | null;
}

/** What a session's stream-json transcript shows it did (pure; lines that are not JSON are skipped). */
export function sessionActivity(stdout: string): SessionActivity {
  const tools: Record<string, number> = {};
  let calls = 0;
  let refused = 0;
  let turns: number | null = null;
  let ended: string | null = null;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let e: { type?: unknown; subtype?: unknown; message?: { content?: unknown }; num_turns?: unknown; permission_denials?: unknown };
    try {
      e = JSON.parse(t) as typeof e;
    } catch {
      continue;
    }
    if (e.type === "assistant" && Array.isArray(e.message?.content)) {
      for (const c of e.message.content as { type?: unknown; name?: unknown }[]) {
        if (c?.type !== "tool_use" || typeof c.name !== "string" || c.name === "StructuredOutput") continue;
        tools[c.name] = (tools[c.name] ?? 0) + 1;
        calls += 1;
      }
    } else if (e.type === "result") {
      if (typeof e.num_turns === "number") turns = e.num_turns;
      if (Array.isArray(e.permission_denials)) refused = e.permission_denials.length;
      ended = typeof e.subtype === "string" ? e.subtype : null;
    }
  }
  return { tools, calls, refused, turns, ended };
}

/** The job's log line for a session's activity (pure). */
export function activityLine(a: SessionActivity, seconds: number, outcome: string): string {
  const named = Object.entries(a.tools).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([k, n]) => `${k} ${n}`).join(", ");
  return `read-only session ${outcome}: ${a.calls === 1 ? "1 tool call" : `${a.calls} tool calls`}${named ? ` (${named})` : ""}${a.refused ? `, ${a.refused} refused` : ""}${a.turns !== null ? `, ${a.turns} turns` : ""}, ${seconds.toFixed(1)} s`;
}

/** Answers the parsed JSON object; rejects on a launch error, a timeout, a cancel or an answer that is not JSON. */
export type AiRunner = (req: AiRequest) => Promise<unknown>;

const AI_SLOTS = 3;
let busy = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (busy >= AI_SLOTS) await new Promise<void>((r) => waiting.push(r));
  busy += 1;
  try {
    return await fn();
  } finally {
    busy -= 1;
    waiting.shift()?.();
  }
}

let binaryCache: string | null = null;

/** The Claude CLI to run (see the settings above). */
export function claudeBinary(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.MF_ENGINE_AI_CLAUDE_BINARY || env.MF_EXTRACTION_CLAUDE_BINARY || env.MADP_CLAUDE_BIN;
  if (set) return set;
  if (binaryCache) return binaryCache;
  for (const dir of String(env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, "claude"))) return (binaryCache = join(dir, "claude"));
  }
  const local = join(homedir(), ".local", "bin", "claude");
  if (existsSync(local)) return (binaryCache = local);
  const ext = join(homedir(), ".vscode", "extensions");
  try {
    const found = readdirSync(ext)
      .filter((d) => /^anthropic\.claude-code-\d/.test(d))
      .map((d) => join(ext, d, "resources", "native-binary", "claude"))
      .filter((p) => existsSync(p))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (found.length) return (binaryCache = found[found.length - 1]!);
  } catch {
    /* no VS Code extensions */
  }
  return "claude";
}

export const claudeRunner: AiRunner = (req) =>
  slot(async () => {
    if (req.signal?.aborted) throw new Error("cancelled");
    const base = join(tmpdir(), "madp-engine-ai");
    mkdirSync(base, { recursive: true });
    const session = req.makeSession;
    const reading = req.readSession;
    if (session && reading) throw new Error("a request is a Make session or a read-only session, never both");
    // the read-only session's arguments first: with no folder to read it fails before anything runs
    const readArgs = reading ? readSessionArgs(reading) : [];
    if (session && (!isAbsolute(session.mcpConfig) || !existsSync(session.mcpConfig) || !isAbsolute(session.directory))) throw new Error("Invalid Figma engine configuration");
    if (session) {
      validateFigmaMcp(session.mcpConfig);
      if (session.authDirectory && (!isAbsolute(session.authDirectory) || !existsSync(session.authDirectory))) throw new Error("Invalid Figma authorization profile");
    }
    const dir = session?.directory ?? mkdtempSync(join(base, "run-"));
    mkdirSync(dir, { recursive: true });
    try {
      const images = (req.images ?? []).filter((i) => (AI_IMAGE_TYPES as readonly string[]).includes(i.mimeType) && i.data.length > 0);
      // with pictures the prompt goes in as one stream-json user message (the CLI then answers in stream-json too)
      // a read-only session answers in stream-json too, so its tool calls can be counted
      const io = images.length || reading ? [...(images.length ? ["--input-format", "stream-json"] : []), "--output-format", "stream-json", "--verbose"] : ["--output-format", "json"];
      // the Make session's MCP servers with the names its config file actually gives them (its tool names are
      // mcp__<name>__…), so the allowlist matches whatever the owner engine configured
      const args = [
        "--print", ...io,
        "--model", req.model || session?.model || process.env.MF_ENGINE_AI_MODEL?.trim() || "sonnet",
        "--effort", req.effort || reading?.effort?.trim() || session?.effort || process.env.MF_ENGINE_AI_EFFORT?.trim() || "low",
        "--system-prompt", req.system,
        "--json-schema", JSON.stringify(req.schema),
        // a Figma session also reads Figma's skills, which the Figma MCP serves as resources (skill://figma/...)
        ...(reading ? readArgs : ["--tools", session && !session.readOnly ? "Read,Write,Edit,Bash,ListMcpResourcesTool,ReadMcpResourceTool" : ""]),
        "--strict-mcp-config", "--mcp-config", session?.mcpConfig ?? '{"mcpServers":{}}',
        ...(session
          ? ["--permission-mode", "dontAsk",
             "--max-budget-usd", String(session.maxBudgetUsd ?? 5), "--max-turns", String(session.maxTurns ?? 80),
             "--allowedTools", session.readOnly ? "mcp__figma__whoami" : "Read,Write,Edit,Bash,ListMcpResourcesTool,ReadMcpResourceTool,mcp__figma__*" ]
          : []),
        "--setting-sources", "", "--settings", '{"disableAllHooks":true}',
        "--no-session-persistence", "--disable-slash-commands",
      ];
      const input = images.length ? imageMessage(req.prompt, images) : req.prompt;
      const once = (env: NodeJS.ProcessEnv) => new Promise<CliRun>((resolve) => {
        const child = execFile(
          session?.binary || claudeBinary(),
          args,
          { cwd: dir, env, windowsHide: true, timeout: req.timeoutMs, killSignal: "SIGKILL", maxBuffer: (reading ? 64 : 10) * 1024 * 1024, signal: req.signal },
          (error, out, errOut) => resolve({ error, stdout: typeof out === "string" ? out : String(out ?? ""), stderr: typeof errOut === "string" ? errOut : String(errOut ?? "") }),
        );
        child.stdin?.on("error", () => { /* the callback reports the failure */ });
        child.stdin?.end(input);
      });
      let r: CliRun;
      const started = Date.now();
      try {
        r = await runWithCapacityFallback({
          env: { ...runnerEnvironment("claude", process.env, session ? ["figma_oauth_token"] : []), ...(session?.authDirectory ? { CLAUDE_CONFIG_DIR: session.authDirectory } : {}) },
          run: once,
          log: req.log,
        });
      } catch (e) {
        if (isCapacityError(e)) throw new JobFailure(e.message, CAPACITY_CODE);
        throw e;
      }
      // a read-only session: what it looked at goes to the job's log, and an end without an answer (its turn or budget
      // cap) is said in the session's own words
      const activity = reading ? sessionActivity(r.stdout) : null;
      if (activity) {
        const killed = !!(r.error as { killed?: boolean } | null)?.killed;
        req.log?.(activityLine(activity, (Date.now() - started) / 1000, r.error ? (killed ? "stopped at its time limit" : "failed") : "finished"));
      }
      const unfinished = activity?.ended && activity.ended !== "success" ? `the read-only session ended without an answer (${activity.ended})` : "";
      if (r.error) {
        const e = r.error as NodeJS.ErrnoException & { killed?: boolean };
        if (e.code === "ENOENT") throw new Error("Claude CLI not found (set MF_ENGINE_AI_CLAUDE_BINARY)");
        if (e.name === "AbortError" || req.signal?.aborted) throw new Error("cancelled");
        if (session) {
          throw providerExitError({
            directory: dir, runner: "claude",
            base: e.killed ? `timed out after ${Math.round(req.timeoutMs / 1000)} s` : "Claude CLI failed",
            stderr: r.stderr,
          });
        }
        throw new Error(e.killed ? `timed out after ${Math.round(req.timeoutMs / 1000)} s` : unfinished || "Claude CLI failed");
      }
      if (unfinished) throw new Error(unfinished);
      const stdout = r.stdout;
      return JSON.parse(parseClaudeResult(stdout, true)) as unknown;
    } finally {
      if (!session) rmSync(dir, { recursive: true, force: true });
    }
  });
