// The engine's HTTP client for the person's OWN Blocks OS project (BLOCKS-OS-DESIGN.md, 28.11). No Blocks CLI and no
// platform Blocks account: the web server stores an engine grant on the Factory Project row (BlocksOsGrantCiphertext,
// AES-256-GCM, functions/_lib/blocksOsGrant.ts) made by impersonation with the signed-in person's session; this client
//
//   - reads Project.BlocksOsProjectRef / BlocksOsProjectDomain / BlocksOsGrantCiphertext / BlocksOsGrantStatus with the
//     Factory's service identity (the gateway passed in: the UNSCRUBBED one, the privacy guard would mangle ciphertext),
//   - refreshes the project-scoped access token at <iam>/api/oidc/token (no tenant in the URL; x-blocks-key = root key, as the Blocks CLI does) when it has less than
//     2 minutes left (refresh tokens rotate: the new one is written back, encrypted, before the token is used),
//     one refresh per project at a time in this process (refreshes of other projects run in parallel),
//   - calls iam / os / release / data with Authorization: Bearer <project token> and x-blocks-key: <root key>,
//   - on a refusal marks BlocksOsGrantStatus "expired" and throws BlocksOsGrantExpired, whose job message is plain.
//
// Hosts and keys come from the engine host's environment (MF_BLOCKS_OS_*); tokens and keys are never logged.
// Paths are relative to the service's /api ("/Project/Get", "/schemas/define"); a leading "/api" is tolerated.
import { asGrant, decryptGrant, encryptGrant, grantAad, type BlocksOsGrant } from "../../../functions/_lib/blocksOsGrant.ts";
export type { BlocksOsGrant };
import type { RawGateway, Row } from "../../../functions/_lib/gateway";
import { JobFailure } from "../../local/engine/run.ts";

export type BlocksOsService = "iam" | "os" | "release" | "data";
type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export interface BlocksOsClient {
  /** The product's Blocks OS dev tenant ("D" + 32 hex). */
  readonly tenantId: string;
  /** Its dev web address (https://…), "" when not known yet (ensureBlocksOsProject reads and saves it). */
  readonly domain: string;
  call(service: BlocksOsService, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }>;
  /** A project access token with at least 2 minutes left (refreshing it when needed). */
  token(): Promise<string>;
  /** Refreshes now (the worker's keep-alive: the refresh token is 30 minutes sliding). */
  refresh(): Promise<void>;
}

export const GRANT_EXPIRED_MESSAGE = "Sign in again so the team can keep building.";

/** The grant was refused or has run out: the person signs in again (the web server then makes a new one). */
export class BlocksOsGrantExpired extends JobFailure {
  constructor(readonly projectId: string) {
    super(GRANT_EXPIRED_MESSAGE, "blocks_os.grant_expired");
    this.name = "BlocksOsGrantExpired";
  }
}

export const GRANT_FIELDS = ["ItemId", "BlocksOsProjectRef", "BlocksOsProjectDomain", "BlocksOsGrantCiphertext", "BlocksOsGrantStatus", "BlocksOsGrantAt"] as const;
const TENANT = /^D[0-9a-f]{32}$/i;
const REFRESH_MARGIN_MS = 2 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const DEFAULT_HOSTS: Record<BlocksOsService, string> = {
  iam: "https://dev-iam.blocksdevelopers.com",
  os: "https://dev-os.blocksdevelopers.com",
  release: "https://dev-release.blocksdevelopers.com",
  data: "https://dev-data.blocksdevelopers.com",
};
const HOST_ENV: Record<BlocksOsService, string> = {
  iam: "MF_BLOCKS_OS_IAM_URL", os: "MF_BLOCKS_OS_URL", release: "MF_BLOCKS_OS_RELEASE_URL", data: "MF_BLOCKS_OS_DATA_URL",
};

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});

export function blocksOsConfig(env: Env) {
  const rootKey = text(env.MF_BLOCKS_OS_ROOT_KEY);
  const clientId = text(env.MF_BLOCKS_OS_CLIENT_ID);
  const grantKey = text(env.MF_BLOCKS_OS_GRANT_KEY);
  if (!rootKey || !clientId || !/^[0-9a-f]{64}$/i.test(grantKey)) {
    throw new JobFailure("This engine host is not set up for Blocks OS projects yet, so nothing was built. Ask the engine team to set it up.", "blocks_os.not_configured");
  }
  const base = (s: BlocksOsService): string => {
    const raw = (text(env[HOST_ENV[s]]) || DEFAULT_HOSTS[s]).replace(/\/+$/, "");
    return raw.endsWith("/api") ? raw : `${raw}/api`;
  };
  return { rootKey, clientId, grantKey, base };
}

/** A token's tenant_id claim ("" when it cannot be read). Never logged. */
function tokenTenant(token: string): string {
  try {
    const part = token.split(".")[1];
    if (!part) return "";
    return text(rec(JSON.parse(Buffer.from(part, "base64url").toString("utf8"))).tenant_id);
  } catch {
    return "";
  }
}

/** `unsaved`: rotated here but not on the row yet (the row's refresh token is spent; this one wins until it is saved). */
interface Cached { ciphertext: string; grant: BlocksOsGrant; unsaved?: boolean }
/** Per Factory project: the last grant this process read or rotated, and the refresh under way. Kept across code
 *  reloads of the worker (globalThis), so a reload never refreshes twice with one rotating refresh token. */
const shared = ((globalThis as Record<string, unknown>).__mfBlocksOsGrants ??= { cache: new Map(), locks: new Map() }) as {
  cache: Map<string, Cached>;
  locks: Map<string, Promise<unknown>>;
};

/** Runs `fn` after every earlier task of this project's lock (in-process serialisation of refreshes). */
function withLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const before = shared.locks.get(projectId) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  shared.locks.set(projectId, tail);
  void tail.then(() => { if (shared.locks.get(projectId) === tail) shared.locks.delete(projectId); });
  return run;
}

/** Test hook: forgets every cached grant and lock. */
export function resetBlocksOsClients(): void {
  shared.cache.clear();
  shared.locks.clear();
}

export interface BlocksOsClientOptions {
  env: Env;
  /** The Factory tenant's Data Gateway as the service identity, WITHOUT the engine's privacy guard (it must not touch
   *  the ciphertext). */
  gateway: Pick<RawGateway, "get" | "update">;
  /** The Factory Project ItemId. */
  projectId: string;
  fetch?: FetchLike;
  now?: () => number;
  log?: (line: string) => void;
}

export async function createBlocksOsClient(o: BlocksOsClientOptions): Promise<BlocksOsClient> {
  const cfg = blocksOsConfig(o.env);
  const doFetch: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => undefined);
  const projectId = o.projectId;
  const short = projectId.slice(0, 8);

  const readRow = async (): Promise<Row> => {
    const row = await o.gateway.get("Project", projectId, GRANT_FIELDS);
    if (!row) throw new JobFailure("The project could not be found, so nothing was built.", "blocks_os.project_missing");
    return row;
  };
  const tenantOf = (row: Row): string => {
    const t = text(row.BlocksOsProjectRef);
    if (!TENANT.test(t)) throw new JobFailure("The product's Blocks project is not linked to this project yet. Link it on the project's Blocks page, then start it again.", "blocks_os.not_linked");
    return t;
  };

  let row = await readRow();
  const tenantId = tenantOf(row);
  const domain = normaliseDomain(text(row.BlocksOsProjectDomain));

  const markExpired = async (why: string) => {
    log(`[engine] Blocks OS sign-in of ${short} ${why}; the person signs in again`);
    shared.cache.delete(projectId);
    try {
      await o.gateway.update("Project", projectId, { BlocksOsGrantStatus: "expired", BlocksOsGrantAt: new Date(now()).toISOString() });
    } catch {
      log(`[engine] Blocks OS sign-in of ${short}: its expired state could not be saved`);
    }
  };

  /** The grant on the row (or the newer one this process rotated). Throws BlocksOsGrantExpired when there is none. */
  const currentGrant = async (fresh: Row): Promise<BlocksOsGrant> => {
    const status = text(fresh.BlocksOsGrantStatus);
    const ciphertext = text(fresh.BlocksOsGrantCiphertext);
    if (tenantOf(fresh) !== tenantId) throw new JobFailure("The product's Blocks project was changed while this ran. Start it again.", "blocks_os.relinked");
    if (status !== "active" || !ciphertext) throw new BlocksOsGrantExpired(projectId);
    const hit = shared.cache.get(projectId);
    if (hit?.unsaved) {
      await persist(hit);
      return hit.grant;
    }
    if (hit && hit.ciphertext === ciphertext) return hit.grant;
    let grant: BlocksOsGrant | null;
    try {
      grant = asGrant(decryptGrant(cfg.grantKey, grantAad(projectId, tenantId), ciphertext));
    } catch {
      // the key on this host does not open it (a configuration problem, not the person's sign-in)
      throw new JobFailure("The engine host cannot read the Blocks sign-in of this project. Ask the engine team to check its grant key.", "blocks_os.grant_unreadable");
    }
    if (!grant || grant.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
      await markExpired("does not belong to the linked project");
      throw new BlocksOsGrantExpired(projectId);
    }
    shared.cache.set(projectId, { ciphertext, grant });
    return grant;
  };

  const usable = (g: BlocksOsGrant): boolean => Boolean(g.accessToken) && Number(g.accessExpiresAtMs) - now() > REFRESH_MARGIN_MS;

  /** Writes a rotated grant to the row; a failure keeps it as unsaved in memory (tried again on the next use). */
  const persist = async (entry: Cached): Promise<void> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await o.gateway.update("Project", projectId, { BlocksOsGrantCiphertext: entry.ciphertext, BlocksOsGrantStatus: "active", BlocksOsGrantAt: new Date(now()).toISOString() });
        if (shared.cache.get(projectId) === entry) entry.unsaved = false;
        return;
      } catch {
        if (attempt >= 2) {
          log(`[engine] Blocks OS sign-in of ${short}: the renewed sign-in could not be saved yet (kept on this host, saved on its next use)`);
          return;
        }
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
      }
    }
  };

  const save = async (grant: BlocksOsGrant): Promise<void> => {
    const ciphertext = encryptGrant(cfg.grantKey, grantAad(projectId, tenantId), grant);
    // the old refresh token is spent: the new one must reach the row, or the grant dies at the next refresh
    const entry: Cached = { ciphertext, grant, unsaved: true };
    shared.cache.set(projectId, entry);
    await persist(entry);
  };

  const refreshNow = async (grant: BlocksOsGrant): Promise<BlocksOsGrant> => {
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: grant.refreshToken, client_id: text(grant.clientId) || cfg.clientId }).toString();
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(`${cfg.base("iam")}/oidc/token`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "x-blocks-key": cfg.rootKey },
        body,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch {
      throw new JobFailure("The Blocks sign-in service could not be reached. Start it again in a few minutes.", "blocks_os.iam_unavailable");
    }
    const json = rec(parse(await res.text()));
    if (res.status >= 500 || res.status === 429) {
      throw new JobFailure("The Blocks sign-in service could not be reached. Start it again in a few minutes.", "blocks_os.iam_unavailable");
    }
    const access = text(json.access_token);
    if (!res.ok || json.error || !access) {
      // IAM's error code and description only (never a token)
      const why = [text(json.error), text(json.error_description), text(json.message)].filter(Boolean).join(": ").replace(/[A-Za-z0-9_-]{40,}/g, "…").slice(0, 200);
      await markExpired(`was refused (HTTP ${res.status}${why ? `: ${why}` : ""})`);
      throw new BlocksOsGrantExpired(projectId);
    }
    const claimed = tokenTenant(access);
    if (claimed && claimed.toLowerCase() !== tenantId.toLowerCase()) {
      // an impersonated refresh can rotate into another tenant's pair: never stored, never used
      await markExpired("came back for another tenant");
      throw new BlocksOsGrantExpired(projectId);
    }
    const expiresIn = Number(json.expires_in);
    const next: BlocksOsGrant = {
      ...grant,
      accessToken: access,
      refreshToken: text(json.refresh_token) || grant.refreshToken,
      accessExpiresAtMs: now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 300) * 1000,
      tenantId,
      at: new Date(now()).toISOString(),
    };
    await save(next);
    return next;
  };

  /** The access token, refreshed under the project's lock when it has less than 2 minutes left (or `force`). */
  const token = (force = false): Promise<string> => {
    const hit = shared.cache.get(projectId);
    if (!force && hit && !hit.unsaved && usable(hit.grant) && hit.ciphertext === text(row.BlocksOsGrantCiphertext)) return Promise.resolve(hit.grant.accessToken);
    return withLock(projectId, async () => {
      row = await readRow();
      const grant = await currentGrant(row);
      if (!force && usable(grant)) return grant.accessToken;
      const next = await refreshNow(grant);
      row = { ...row, BlocksOsGrantCiphertext: shared.cache.get(projectId)?.ciphertext ?? row.BlocksOsGrantCiphertext, BlocksOsGrantStatus: "active" };
      return next.accessToken;
    });
  };

  const url = (service: BlocksOsService, path: string): string => {
    const p = path.startsWith("/") ? path : `/${path}`;
    return `${cfg.base(service)}${p.startsWith("/api/") ? p.slice(4) : p}`;
  };

  const call: BlocksOsClient["call"] = async (service, method, path, body) => {
    const send = async (bearer: string) => {
      const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${bearer}`, "x-blocks-key": cfg.rootKey };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await doFetch(url(service, path), { method: method.toUpperCase(), headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
      } catch (e) {
        throw new Error(`blocks_os_unreachable:${service}${e instanceof Error && e.name === "TimeoutError" ? ":timeout" : ""}`);
      }
      return { status: res.status, json: parse(await res.text()) };
    };
    const first = await send(await token());
    if (first.status !== 401) return first;
    // the token was refused before its time (revoked, or a clock skew): one fresh token, then the answer as it is
    return send(await token(true));
  };

  return {
    tenantId,
    get domain() { return domain; },
    call,
    token: () => token(),
    async refresh() { await token(true); },
  };
}

function parse(body: string): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    return { raw: body.slice(0, 500) };
  }
}

export function normaliseDomain(d: string): string {
  const v = d.trim().replace(/\/+$/, "");
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v.replace(/^http:/i, "https:") : `https://${v}`;
}

/** The project's dev web address as Blocks OS has it (GET os /Project/Get, scoped by the project token). */
export function domainOfProject(json: unknown, tenantId: string): string {
  const root = rec(json);
  const data = rec(root.data ?? root.Data ?? root);
  const apps = (Array.isArray(data.applications) ? data.applications : Array.isArray(data.Applications) ? data.Applications : []).map(rec);
  const tenant = text(data.tenantId ?? data.TenantId);
  if (tenant && tenant.toLowerCase() !== tenantId.toLowerCase()) return "";
  for (const a of apps) {
    const d = text(a.domain ?? a.Domain);
    if (d) return normaliseDomain(d);
  }
  return "";
}

/** A Blocks OS project is ready for the engine when it is linked and has an active grant: the domain is read from
 *  Blocks OS and saved when the row has none. Never creates a Blocks project. Answers the tenant and the domain. */
export async function ensureBlocksOsProject(o: BlocksOsClientOptions): Promise<{ tenantId: string; domain: string }> {
  const client = await createBlocksOsClient(o);
  if (client.domain) return { tenantId: client.tenantId, domain: client.domain };
  const res = await client.call("os", "GET", "/Project/Get");
  const domain = res.status >= 200 && res.status < 300 ? domainOfProject(res.json, client.tenantId) : "";
  if (!domain) throw new JobFailure("The product's Blocks project has no web address yet. Open it once on Blocks, then start it again.", "blocks_os.no_domain");
  await o.gateway.update("Project", o.projectId, { BlocksOsProjectDomain: domain });
  return { tenantId: client.tenantId, domain };
}
