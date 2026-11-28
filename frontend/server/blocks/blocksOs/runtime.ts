// The Blocks OS path on this engine host (BLOCKS-OS-DESIGN.md): installed by the engine worker (worker.ts) with the
// Factory tenant's service gateway, so engine code deep in a job (dataTables.ts, the deploy path) gets a project's
// client without threading the gateway through every call:
//
//   installBlocksOs({ env, gateway })     once per worker generation (only when MF_BLOCKS_OS=true)
//   blocksOsClientFor(projectId)          the project's client (client.ts); null when the path is not installed
//   startBlocksOsKeepAlive(...)           every 15 min: renews the grants of projects with queued / running engine
//                                         jobs or a Blocks OS build under way (refresh tokens are 30 min sliding)
import type { RawGateway, Row } from "../../../functions/_lib/gateway";
import { BlocksOsGrantExpired, createBlocksOsClient, type BlocksOsClient, type BlocksOsClientOptions } from "./client.ts";
import { blocksOsEnabled, isBlocksOsProject } from "./productTenant.ts";

type Env = Record<string, string | undefined>;

interface Installed {
  env: Env;
  gateway: Pick<RawGateway, "get" | "update">;
  fetch?: BlocksOsClientOptions["fetch"];
  log?: (line: string) => void;
}

const slot = ((globalThis as Record<string, unknown>).__mfBlocksOsRuntime ??= { current: null }) as { current: Installed | null };

/** The worker's gateway must be the UNSCRUBBED service gateway (the privacy guard would rewrite the ciphertext). */
export function installBlocksOs(o: Installed): boolean {
  if (!blocksOsEnabled(o.env)) {
    slot.current = null;
    return false;
  }
  slot.current = o;
  return true;
}

export function uninstallBlocksOs(): void {
  slot.current = null;
}

export const blocksOsInstalled = (): boolean => slot.current !== null;

/** The installed host environment (for productTenantOf / isBlocksOsProject in engine code). */
export const blocksOsEnv = (): Env => slot.current?.env ?? process.env;

/** The project's Blocks OS client, or null when this host does not run the Blocks OS path. */
export async function blocksOsClientFor(projectId: string): Promise<BlocksOsClient | null> {
  const s = slot.current;
  if (!s) return null;
  return createBlocksOsClient({ env: s.env, gateway: s.gateway, projectId, ...(s.fetch ? { fetch: s.fetch } : {}), ...(s.log ? { log: s.log } : {}) });
}

export const KEEP_ALIVE_MS = 15 * 60_000;
const ACTIVE_JOB = new Set(["queued", "claimed", "running"]);
const BUILDING = /^(queued|pending|building|running|deploying|in[-_ ]?progress)$/i;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A Blocks OS build (BlocksOsDeployState JSON, written by the deploy path) still under way. */
export function buildInProgress(row: Row): boolean {
  try {
    const state = JSON.parse(text(row.BlocksOsDeployState) || "{}") as Record<string, unknown>;
    return BUILDING.test(text(state.status));
  } catch {
    return false;
  }
}

/** The projects whose grants the keep-alive renews: linked Blocks OS projects with active work (pure). */
export function keepAliveProjects(jobs: readonly Row[], projects: readonly Row[], env: Env): string[] {
  const byId = new Map(projects.map((p) => [text(p.ItemId), p]));
  const ids = new Set<string>();
  for (const j of jobs) if (ACTIVE_JOB.has(text(j.Status)) && text(j.ProjectId)) ids.add(text(j.ProjectId));
  for (const p of projects) if (buildInProgress(p)) ids.add(text(p.ItemId));
  return [...ids].filter((id) => {
    const p = byId.get(id);
    return p ? isBlocksOsProject(p, env) && text(p.BlocksOsGrantStatus) !== "expired" && text(p.BlocksOsGrantStatus) !== "refused" : false;
  });
}

export interface KeepAlive {
  tick(): Promise<{ renewed: string[]; expired: string[]; failed: string[] }>;
  stop(): void;
}

export function startBlocksOsKeepAlive(o: {
  rows(schema: string): readonly Row[];
  log(line: string): void;
  intervalMs?: number;
  /** Tests: no timer. */
  timer?: boolean;
}): KeepAlive {
  let running = false;
  const tick: KeepAlive["tick"] = async () => {
    const out = { renewed: [] as string[], expired: [] as string[], failed: [] as string[] };
    if (running || !slot.current) return out;
    running = true;
    try {
      for (const id of keepAliveProjects(o.rows("EngineJob"), o.rows("Project"), slot.current.env)) {
        try {
          const client = await blocksOsClientFor(id);
          if (!client) break;
          await client.refresh();
          out.renewed.push(id);
        } catch (e) {
          if (e instanceof BlocksOsGrantExpired) out.expired.push(id);
          else out.failed.push(id);
          o.log(`[engine] context of ${id.slice(0, 8)}: Blocks OS sign-in ${e instanceof BlocksOsGrantExpired ? "has expired; the person signs in again" : `not renewed now (${e instanceof Error ? e.message.slice(0, 120) : "error"})`}`);
        }
      }
      if (out.renewed.length) o.log(`[engine] Blocks OS sign-ins renewed: ${out.renewed.length}`);
      return out;
    } finally {
      running = false;
    }
  };
  const handle = o.timer === false ? null : setInterval(() => void tick().catch(() => undefined), o.intervalMs ?? KEEP_ALIVE_MS);
  (handle as { unref?: () => void } | null)?.unref?.();
  return { tick, stop: () => { if (handle) clearInterval(handle); } };
}
