import { createBlocksClient, BlocksApiError } from "@seliseblocks/client";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buildBatchQuery, splitBatchAnswer } from "../../functions/_lib/batch.ts";
import type { FunctionHandler } from "../../functions/_lib/types.ts";
import { createAuthMiddleware, createSignupDeps } from "../fnHost/authRoutes.ts";
import type { IamAuth } from "../fnHost/iamAuth.ts";
import { createSignupFlows } from "../fnHost/signup.ts";
import { createBlocksSignupBackend } from "./signup.ts";
import { createDataLimiter, createLoginLimiter, createIpLimiter } from "../fnHost/loginLimiter.ts";
import { createFnMiddleware, readBody, SECURITY_HEADERS, transientVerifyError } from "../fnHost/middleware.ts";
import { liveS1Catalog, validateDataRequest, type S1Catalog, type ValidRead } from "../fnHost/dataRead.ts";
import type { CallerOp, CallerReads } from "../api/brief/access.ts";
import type { ReadingLoader } from "../api/brief/builder.ts";
import { parsePublishedReading, type PublishedReading } from "../api/extraction/process.ts";
import { serviceClient, serviceTokens } from "../../functions/_lib/serviceToken.ts";
import { defaultSdk } from "../../functions/_lib/sdk.ts";
import { createFiles } from "../../functions/_lib/storage.ts";
import { createRawGateway } from "../../functions/_lib/gateway.ts";
import { createUtilitiesAccess } from "../../functions/_lib/blocksUtilities.ts";
import { utilitiesBaseOf } from "../../src/domain/blocksUtilities.ts";
import { createPublicPlansHandler } from "../fnHost/publicPlans.ts";
import { createPublicI18nHandler } from "../fnHost/publicI18n.ts";
import { UILM_LANGUAGE } from "../../src/i18n/modules.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { FnContext } from "../fnHost/verifyToken.ts";
import { createBlocksIam } from "./iam.ts";
import { createOidc, OidcRejected, unverifiedClaims, type OidcClaims } from "./oidc.ts";
import * as iamAdmin from "../iam/iamAdmin.ts";
import { createBlocksSessions, sessionStoreFile, sessionStoreKey } from "./sessions.ts";
import { createGithubIntegration } from "./github.ts";
import { createGithubStore } from "./githubStore.ts";
import { githubTokenKey } from "./githubCrypto.ts";
import { createPurgeWorker, type PurgeModuleLike } from "../fnHost/purgeWorker.ts";
import { createEngineGrants } from "./engineGrant.ts";
import { callbackAction, createGrantTickets, engineRedirectOf, grantReturnPath, grantReturnUrl, idpHostOf, type PendingGrant } from "./engineGrantSignIn.ts";
import { BLOCKS_OS_SECRET_FIELDS } from "../../functions/_lib/blocksOsGrant.ts";

type Next = (error?: unknown) => void;
type Handler = (req: IncomingMessage, res: ServerResponse, next: Next) => void;

/** The functions this host serves at POST /api/fn/<name> (server/blocks/backend.ts builds one router each). A name
 *  left out here has no router on this host: a call to it fails (that was the admin function's 500 internal). */
export const BLOCKS_FUNCTIONS = ["workspace", "project", "delivery", "collab", "admin", "billing"] as const;
export type BlocksFunctionName = (typeof BLOCKS_FUNCTIONS)[number];
export const isBlocksFunction = (name: string): name is BlocksFunctionName => (BLOCKS_FUNCTIONS as readonly string[]).includes(name);

/**
 * project.delete only marks the Project 'deleting'; this worker removes its rows, Storage objects and the Project row
 * (functions/_lib/purge.ts) with the host's service identity: at once after a delete (the wake hook) and on a slow poll
 * that resumes leftover work. It yields while people's requests run. Without the service settings it stays off.
 */
export function createBlocksPurgeWorker(
  env: { apiUrl: string; tenant?: string; clientId?: string; clientSecret?: string },
  loadPurge: () => Promise<PurgeModuleLike>,
  isBusy: () => boolean,
  log: (level: "info" | "warn" | "error", line: string) => void = (level, line) => { if (level === "info") console.log(line); else console.warn(line); },
) {
  return createPurgeWorker({
    load: loadPurge,
    platform: {
      env: { MF_BLOCKS_TENANT: env.tenant ?? "", MF_SVC_CLIENT_ID: env.clientId ?? "", MF_SVC_CLIENT_SECRET: env.clientSecret ?? "", MF_BLOCKS_API_URL: env.apiUrl },
      apiUrl: env.apiUrl,
    },
    isBusy,
    log,
  });
}

/** How long one Data Gateway call made for a browser read (POST /api/data, the brief routes, the bridge) may take before
 *  it is given up and answered 503: the SDK sets no timeout of its own, so a stuck call held the screen on "loading"
 *  for up to Node's 5-minute default. The browser's read path then retries after its back-off. */
export const DATA_CALL_TIMEOUT_MS = 25_000;

/** A fetch that gives up after `ms` (and still honours the caller's own signal). */
export function fetchWithTimeout(ms: number, base: typeof fetch = globalThis.fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const timeout = AbortSignal.timeout(ms);
    return base(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  }) as typeof fetch;
}

/** One page of a validated read as the browser's transport expects it. The gateway answers totalCount; when an answer
 *  lacks it, a full page says there may be more (the count is then the rows known so far), so a list is never cut at
 *  its first page in silence. */
export function dataPage(part: { items: Record<string, unknown>[]; totalCount: number | null }, read: { pageNo: number; pageSize: number }) {
  const known = (read.pageNo - 1) * read.pageSize + part.items.length;
  const totalCount = part.totalCount ?? known;
  const hasNextPage = part.totalCount === null ? part.items.length >= read.pageSize : read.pageNo * read.pageSize < totalCount;
  return { ok: true as const, items: part.items, totalCount, pageNo: read.pageNo, pageSize: read.pageSize, hasNextPage };
}

export function createBlocksHost(o: {
  root: string; appOrigin: string; apiOrigin: string; env: Record<string, string>;
  loadRouter(name: BlocksFunctionName): Promise<FunctionHandler>;
  /** The durable project purge (functions/_lib/purge.ts) as this host loads modules; without it no purge runs here. */
  loadPurge?: () => Promise<PurgeModuleLike>;
}) {
  const env = { apiUrl: o.apiOrigin, tenant: o.env.MF_BLOCKS_TENANT || o.env.VITE_BLOCKS_PROJECT_KEY,
    clientId: o.env.MF_SVC_CLIENT_ID, clientSecret: o.env.MF_SVC_CLIENT_SECRET };
  const configured = Boolean(env.tenant && env.clientId && env.clientSecret);
  // IAM administration (roles, permissions, organizations, access) on this host's service identity.
  if (configured) iamAdmin.configureIamAdmin(env);
  const iam = createBlocksIam(env);
  // Blocks developer IAM (OIDC): people sign in there; their tokens are verified here against its JWKS.
  const iamXBlocksKey = o.env.BLOCKS_X_BLOCKS_KEY || "";
  const oidcBase = (o.env.VITE_BLOCKS_OIDC_URL || "").replace(/\/+$/, "");
  const oidcClientId = o.env.VITE_BLOCKS_OIDC_CLIENT_ID || "";
  const listEnv = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const oidc = oidcBase && iamXBlocksKey && oidcClientId ? createOidc({
    baseUrl: oidcBase, xBlocksKey: iamXBlocksKey, clientId: oidcClientId, appOrigin: o.appOrigin,
    audiences: listEnv(o.env.MF_OIDC_AUDIENCES), issuers: listEnv(o.env.MF_OIDC_ISSUER),
    ...(o.env.MF_OIDC_DISCOVERY_URL ? { discoveryUrl: o.env.MF_OIDC_DISCOVERY_URL } : {}),
    warn: (line) => console.warn(line),
  }) : null;
  /** A token THIS server holds (or was handed) belongs to the OIDC IAM unless it names the Factory tenant. Routing only:
   *  every token is then verified on its own path (JWKS for OIDC, the Factory IAM for Factory tokens). */
  const isOidcToken = (token: string): boolean => {
    const t = unverifiedClaims(token)?.tenant_id;
    return typeof t !== "string" || t !== env.tenant;
  };
  /** Refresh: OIDC sessions at the OIDC IAM's token endpoint, Factory sessions at the Factory IAM. A refusal ends the session. */
  const refresher: Pick<IamAuth, "refresh"> = {
    async refresh(t) {
      const accessToken = (t as { accessToken?: unknown }).accessToken;
      if (typeof accessToken !== "string" || !isOidcToken(accessToken)) return iam.refresh(t);
      if (!oidc) return { ok: false, refused: true };
      const r = await oidc.refresh(t.refreshToken);
      if (!r.ok) return r;
      try {
        const claims = await oidc.verify(r.tokens.accessToken);
        return { ok: true, tokens: { accessToken: r.tokens.accessToken, refreshToken: r.tokens.refreshToken || t.refreshToken,
          // the session stays with the Factory account it was opened for
          expiresAtMs: Math.min(Date.now() + r.tokens.expiresInSec * 1000, claims.exp * 1000), userId: (t as { userId?: string }).userId || claims.sub } };
      } catch (e) { return { ok: false, refused: e instanceof OidcRejected }; }
    },
  };
  // Sessions survive a dev-server restart: an encrypted store under ~/.config/madp-factory/, keyed from the service secret.
  const sessionKey = sessionStoreKey(env.clientSecret, env.tenant);
  const sessions = createBlocksSessions(refresher, Date.now, sessionKey ? {
    file: sessionStoreFile(o.appOrigin), key: sessionKey,
    warn: (reason) => { console.warn(`[blocks-sessions] ${reason}`); },
  } : undefined);
  const expectedHost = new URL(o.appOrigin).host;
  // Public sign-up acts as the service identity (no caller token exists yet); the form ticket key comes from the same
  // service secret as the session store key, through its own derivation.
  const signupBackend = configured && sessionKey
    ? createBlocksSignupBackend(env, { log: (line) => console.warn(line) })
    : null;
  const auth = createAuthMiddleware({ appOrigin: o.appOrigin, expectedHost,
    configured: configured ? { ok: true } : { ok: false, reason: "credentials" },
    iam, sessions, limiter: createLoginLimiter(), flowLimiter: createIpLimiter({ limit: 20, windowMs: 60_000 }),
    accountLinkHosts: [o.appOrigin, "https://iam.seliseblocks.com"],
    // one line per sign-up, verification and reset request (method, path, status, time, outcome tag; never a value)
    log: (line) => { if (/ \/(signup|verify|password\/(forgot|reset))\b/.test(line)) console.warn(line); },
    ...(signupBackend && sessionKey ? {
      signup: createSignupDeps({
        flows: createSignupFlows({ backend: signupBackend, appOrigin: o.appOrigin, log: (line) => console.warn(line) }),
        mode: signupBackend.mode,
        ticketKey: sessionKey,
        revokeSessions: (userId) => sessions.revokeUser(userId),
      }),
    } : {}),
  });
  /** Extract a Bearer token from the Authorization header. */
  function bearerTokenOf(req: IncomingMessage): string | null {
    const auth = req.headers.authorization;
    const value = Array.isArray(auth) ? auth[0] : auth;
    const m = /^Bearer\s+(\S+)$/i.exec(value ?? "");
    return m ? m[1] : null;
  }
  /** Initial platform super admins (MF_PLATFORM_SUPER_ADMIN_EMAILS); every other OIDC user is a normal user (mf-user)
   *  whose platform permissions come from the existing PlatformRoleAssignment rows (by user id). */
  /** How long a Blocks IAM sign-in keeps the person signed in (MF_OIDC_SESSION_DAYS, default 30, at most 31). */
  const oidcSessionDays = Math.min(Math.max(Number(o.env.MF_OIDC_SESSION_DAYS) || 30, 1), 31);
  const superAdminEmails = new Set(listEnv(o.env.MF_PLATFORM_SUPER_ADMIN_EMAILS).map((e) => e.toLowerCase()));
  type Profile = { email: string; firstName: string; lastName: string; displayName: string };
  const profiles = new Map<string, Profile & { at: number }>();
  /** By Factory account id: the profile of a session that holds none (opened before sessions kept it). */
  const accountProfiles = new Map<string, Profile & { at: number }>();
  const PROFILE_TTL_MS = 30 * 60_000;
  function rememberProfile(userId: string, p: Profile) {
    profiles.delete(userId);
    profiles.set(userId, { ...p, at: Date.now() });
    if (profiles.size > 5000) profiles.delete(profiles.keys().next().value!);
  }
  /** Email and names: the token's claims, else the IAM's userinfo (cached per user). */
  async function oidcProfile(claims: OidcClaims, token: string, held?: Profile): Promise<Profile> {
    const fromToken: Profile = { email: claims.email, firstName: claims.firstName, lastName: claims.lastName, displayName: claims.displayName };
    if (claims.email) { rememberProfile(claims.sub, fromToken); return fromToken; }
    const hit = profiles.get(claims.sub);
    if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit;
    // the profile this server's own session was opened for (verified at sign-in): the issuer's userinfo is not needed
    if (held?.email) { rememberProfile(claims.sub, held); return held; }
    const info = oidc ? await oidc.userinfo(token).catch(() => null) : null;
    if (info && (!info.sub || info.sub === claims.sub) && info.email) {
      const p = { email: info.email, firstName: info.firstName || claims.firstName, lastName: info.lastName || claims.lastName, displayName: info.displayName || claims.displayName };
      rememberProfile(claims.sub, p);
      return p;
    }
    return hit ?? fromToken;
  }
  /** A Blocks-developer identity is the Factory IAM user with the same email: existing accounts keep their projects,
   *  workspace and roles (the Factory's RBAC lives in its own IAM). A first-time person gets a Factory IAM user made with
   *  the service identity and activated, with a random password nobody knows (they always sign in through Blocks). */
  const factoryUsers = new Map<string, { at: number; userId: string }>();
  async function factoryUserFor(p: Profile): Promise<string | null> {
    const email = p.email.trim().toLowerCase();
    if (!signupBackend || !email.includes("@")) return null;
    const hit = factoryUsers.get(email);
    if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.userId;
    let found = await signupBackend.findUser(email);
    if (!found) {
      const password = `Mf1!${randomBytes(24).toString("base64url")}`;
      const made = await signupBackend.createUser({ email, firstName: p.firstName || email.split("@")[0], lastName: p.lastName || "", password });
      found = made.ok ? { userId: made.userId, active: false, firstName: p.firstName } : made.reason === "exists" ? await signupBackend.findUser(email) : null;
      if (!found) { console.warn(`[oidc] no Factory account for a Blocks sign-in (${made.ok ? "lookup" : made.reason})`); return null; }
    }
    if (!found.active && !(await signupBackend.activateUser(found.userId))) { console.warn("[oidc] the Factory account could not be activated"); return null; }
    factoryUsers.delete(email);
    factoryUsers.set(email, { at: Date.now(), userId: found.userId });
    if (factoryUsers.size > 5000) factoryUsers.delete(factoryUsers.keys().next().value!);
    return found.userId;
  }
  const appDomain = new URL(o.appOrigin).hostname;
  /** The verified caller as the functions see them. The Factory tenant is always the data tenant. */
  const verify = async (token: string, held?: Profile): Promise<FnContext> => {
    if (!isOidcToken(token)) {
      // A Factory-tenant token: the Factory IAM verifies it (errors propagate: refused → 401, outage → 503).
      const user = await iam.me(token);
      const nameParts = [user.firstName, user.lastName].filter(Boolean);
      return { tenantId: env.tenant ?? "", userId: user.itemId, email: user.email, roles: user.roles, permissions: user.permissions,
        organizationId: user.organizationId || "default", isAuthenticated: true, impersonated: false, applicationDomain: appDomain,
        identitySource: "iam", displayName: user.displayName || nameParts.join(" ").trim() };
    }
    if (!oidc) throw new Error("verify");
    let claims: OidcClaims;
    try { claims = await oidc.verify(token); }
    catch (e) { if (e instanceof OidcRejected) throw new Error("oidc_rejected"); throw e; }
    return oidcContext(claims, token, held);
  };
  /** The Factory caller of verified OIDC claims (web client or engine client). */
  const oidcContext = async (claims: OidcClaims, token: string, held?: Profile): Promise<FnContext> => {
    const p = await oidcProfile(claims, token, held);
    // nobody can tell who this is (no email in the token, none held by the session, the issuer's userinfo refused):
    // the person signs in again, never an endless "unavailable"
    if (!p.email) throw new Error("oidc_rejected");
    const isSuper = Boolean(p.email) && superAdminEmails.has(p.email.toLowerCase());
    // Without a Factory account the caller cannot own data (the Factory's RBAC is its IAM): refuse rather than half-work.
    const factoryUserId = await factoryUserFor(p).catch((e: unknown) => { console.warn(`[oidc] Factory account lookup failed: ${e instanceof Error ? e.message.slice(0, 160) : "error"}`); return null; });
    if (!factoryUserId) throw new Error("oidc_unavailable");
    if (factoryUserId !== claims.sub) rememberProfile(factoryUserId, p);
    return { tenantId: env.tenant ?? "", userId: factoryUserId, email: p.email, roles: isSuper ? ["mf-user", "mf-super-admin"] : ["mf-user"],
      permissions: [], organizationId: "default", isAuthenticated: true, impersonated: false, applicationDomain: appDomain,
      identitySource: "iam", displayName: p.displayName || p.email };
  };
  type Caller = { kind: "oidc" | "factory"; token: string; sid: string | null; context: FnContext; expiresAtMs: number };
  type CallerLookup = { state: "ok"; caller: Caller } | { state: "none" | "invalid" | "unavailable" };
  /** The one way every route resolves the caller: the server session (mf_session) first, else a verified Bearer token. */
  async function resolveCaller(req: IncomingMessage, res: ServerResponse): Promise<CallerLookup> {
    const current = await sessions.read(req, res);
    if (current.state === "unavailable") return { state: "unavailable" };
    let token: string;
    let sid: string | null = null;
    if (current.state === "ok") {
      token = current.session.accessToken; sid = current.session.sid;
      if (oidc && isOidcToken(token)) oidc.trustServerHeld(token, current.session.expiresAtMs);
    }
    else {
      const bearer = bearerTokenOf(req);
      if (!bearer) return { state: "none" };
      token = bearer;
    }
    let context: FnContext;
    // a session opened before sessions kept their profile: the Factory account it belongs to says who it is
    let held = current.state === "ok" ? current.session.profile : undefined;
    if (current.state === "ok" && !held && isOidcToken(token) && signupBackend) {
      const id = current.session.userId;
      const hit = accountProfiles.get(id);
      if (hit && Date.now() - hit.at < PROFILE_TTL_MS) held = hit;
      else {
        const u = await signupBackend.userById(id).catch(() => null);
        if (u?.email) {
          held = { email: u.email, firstName: u.firstName || "", lastName: "", displayName: "" };
          accountProfiles.set(id, { ...held, at: Date.now() });
          if (accountProfiles.size > 5000) accountProfiles.delete(accountProfiles.keys().next().value!);
        }
      }
    }
    try { context = await verify(token, held); }
    catch (e) {
      if (transientVerifyError(e)) return { state: "unavailable" };
      if (sid) sessions.end(req, res);
      return { state: "invalid" };
    }
    if (current.state === "ok" && context.userId !== current.session.userId) { sessions.end(req, res); return { state: "invalid" }; }
    const exp = unverifiedClaims(token)?.exp;
    const expiresAtMs = current.state === "ok" ? current.session.expiresAtMs : typeof exp === "number" ? exp * 1000 : Date.now();
    return { state: "ok", caller: { kind: isOidcToken(token) ? "oidc" : "factory", token, sid, context, expiresAtMs } };
  }
  /** The fn middleware's token source: the same resolution (its verify() then runs on the token it returns). */
  const session = async (req: IncomingMessage, res: ServerResponse) => {
    const r = await resolveCaller(req, res);
    if (r.state === "ok") return { state: "ok" as const, accessToken: r.caller.token, userId: r.caller.context.userId };
    return { state: r.state === "unavailable" ? "unavailable" as const : "none" as const };
  };
  /** The env every function dispatch made by this host gets: the Factory tenant, never a header's tenant. */
  const fnEnv = () => ({ BLOCKS_API_URL: o.apiOrigin, BLOCKS_TENANT: env.tenant ?? "", SVC_CLIENT_ID: env.clientId, SVC_CLIENT_SECRET: env.clientSecret,
    ...(o.env.MF_FACTORY_DESIGN_WORKER_ID ? { FACTORY_DESIGN_WORKER_ID: o.env.MF_FACTORY_DESIGN_WORKER_ID } : {}),
    ...(o.env.MF_FIGMA_DESIGN_WORKER_ID ? { FIGMA_DESIGN_WORKER_ID: o.env.MF_FIGMA_DESIGN_WORKER_ID } : {}),
    ...(o.env.MF_EXTRACTION_WORKER_ID ? { EXTRACTION_WORKER_ID: o.env.MF_EXTRACTION_WORKER_ID } : {}),
    ...(o.env.MF_BLOCKS_UTILITIES_BASE ? { BLOCKS_UTILITIES_BASE: o.env.MF_BLOCKS_UTILITIES_BASE } : {}) });
  let callSeq = 0;
  async function dispatchAs(name: BlocksFunctionName, context: FnContext, op: string, args: unknown, requestId: string = randomUUID()) {
    const router = await o.loadRouter(name);
    const answer = await router.dispatch(
      { method: "POST", path: `/${name}`, query: {}, headers: {}, body: { op, args, requestId } },
      { context, env: fnEnv(), run: { id: `host-${name}-${++callSeq}`, attempt: 1 } },
    );
    const body = answer.body as { ok?: boolean; data?: unknown; error?: { code?: unknown } };
    return { statusCode: answer.statusCode, ok: answer.statusCode < 400 && body?.ok === true, data: body?.data, code: typeof body?.error?.code === "string" ? body.error.code : "failed" };
  }
  /** No workspaces for people: each OIDC user has exactly one personal workspace (a real Workspace + owner Membership,
   *  made through workspace.create so every membership check, stamp, audit and sign-up credit is the normal one). The
   *  create's requestId is derived from the user id, so a retry or a race replays the same create. */
  const personal = new Map<string, { at: number; workspaceId: string }>();
  const personalPending = new Map<string, Promise<string | null>>();
  async function ensurePersonalWorkspace(context: FnContext): Promise<string | null> {
    const uid = context.userId;
    const hit = personal.get(uid);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.workspaceId;
    let pending = personalPending.get(uid);
    if (!pending) {
      pending = (async () => {
        const boot = await dispatchAs("workspace", context, "me.bootstrap", {});
        const list = boot.ok && boot.data && typeof boot.data === "object" ? (boot.data as { workspaces?: unknown }).workspaces : null;
        const rows = Array.isArray(list) ? list as { workspaceId?: unknown; roleKey?: unknown }[] : [];
        const own = rows.find((w) => w.roleKey === "owner") ?? rows[0];
        let workspaceId = own && typeof own.workspaceId === "string" ? own.workspaceId : "";
        if (!workspaceId) {
          if (!boot.ok && boot.statusCode >= 500) return null;
          const requestId = `pw-${createHash("sha256").update(`personal-workspace:${uid}`).digest("hex").slice(0, 40)}`;
          const made = await dispatchAs("workspace", context, "workspace.create", { name: "Personal workspace" }, requestId);
          const ws = made.ok && made.data && typeof made.data === "object" ? (made.data as { workspace?: { ItemId?: unknown; WorkspaceId?: unknown } }).workspace : null;
          workspaceId = ws ? String(ws.WorkspaceId && !String(ws.WorkspaceId).startsWith("pending:") ? ws.WorkspaceId : ws.ItemId ?? "") : "";
          if (!workspaceId) { console.warn(`[workspace] personal workspace not made (${made.code})`); return null; }
        }
        personal.set(uid, { at: Date.now(), workspaceId });
        if (personal.size > 5000) personal.delete(personal.keys().next().value!);
        return workspaceId;
      })().finally(() => personalPending.delete(uid));
      personalPending.set(uid, pending);
    }
    return pending;
  }
  const profileOf = (context: FnContext) => {
    const p = profiles.get(context.userId);
    return { userId: context.userId, email: context.email, firstName: p?.firstName ?? "", lastName: p?.lastName ?? "",
      displayName: context.displayName || context.email, roles: [...context.roles], permissions: [...context.permissions],
      isSuperAdmin: context.roles.includes("mf-super-admin") };
  };
  const key = githubTokenKey(o.env.MF_GITHUB_TOKEN_KEY);
  const github = key && o.env.GITHUB_CLIENT_ID && o.env.GITHUB_CLIENT_SECRET ? createGithubIntegration({
    origin: o.appOrigin, clientId: o.env.GITHUB_CLIENT_ID, clientSecret: o.env.GITHUB_CLIENT_SECRET,
    store: createGithubStore(o.env, o.apiOrigin, key),
    identity: async (req, res) => {
      const r = await resolveCaller(req, res);
      if (r.state !== "ok") return null;
      return { userId: r.caller.context.userId, sid: r.caller.sid ?? `bearer-${r.caller.context.userId}` };
    },
  }) : null;
  // Background work (the project purge) yields while a person's request runs.
  let interactive = 0;
  const gate = {
    enter() {
      interactive += 1;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        interactive -= 1;
      };
    },
  };
  const purge = o.loadPurge ? createBlocksPurgeWorker({ ...env, apiUrl: o.apiOrigin }, o.loadPurge, () => interactive > 0) : null;
  const fn = createFnMiddleware({ env: o.env, origin: o.appOrigin, expectedHost, verify, session,
    interactive: gate,
    verifyRepository: github?.verifyRepository,
    iamAdmin,
    apiUrl: o.apiOrigin, bootstrapCache: false, onRefused: (req, res) => { sessions.end(req, res); },
    loadRouter: async (name) => {
      if (!isBlocksFunction(name)) throw new Error("service_not_connected");
      return { default: await o.loadRouter(name) };
    },
    callerIamFor: ["admin", "workspace"],
    // Blocks Utilities scopes a subscription to the bearer's organization: billing asks with the caller's own token.
    utilitiesFor: ["billing"],
    // A request that fails inside the host (answered 500 internal) leaves one redacted line, so it can be diagnosed.
    routerLog: (level, line) => { if (level === "error") console.error(`[fn] ${line}`); },
  });
  // read again when blocks/data/schemas changes (a new field needs no restart)
  const catalog = liveS1Catalog(o.root);
  // a ceiling per address before the session is read, then a budget per session (two people behind one address, or one
  // person's two tabs, never starve each other's reads)
  const limit = createDataLimiter();
  /** Runs validated reads with the caller's own token: one batched GraphQL request, isolated per read on errors. */
  async function runReads(sdk: ReturnType<typeof createBlocksClient>, reads: readonly ValidRead[]) {
    const isolateReads = async () => Promise.all(reads.map(async (read) => {
      try {
        const isolated = await sdk.data.graphql(buildBatchQuery([read.member]));
        return splitBatchAnswer(isolated, 1)[0];
      } catch {
        return { ok: false as const, errorText: null };
      }
    }));
    let parts;
    let response: unknown;
    try {
      response = await sdk.data.graphql(buildBatchQuery(reads.map((read) => read.member)));
      parts = splitBatchAnswer(response, reads.length);
    } catch (error) {
      const status = error instanceof BlocksApiError ? error.status : null;
      // Retry only client-side GraphQL/schema errors. Auth failures, rate limits and server outages are not fanned out.
      if (reads.length <= 1 || status === null || status < 400 || status >= 500 || status === 401 || status === 403 || status === 429) throw error;
      parts = await isolateReads();
    }
    // A schema with cloud/local field drift can cause a GraphQL validation error with no response path;
    // GraphQL then rejects every root in the batch. Isolate those reads so valid workspace/member reads
    // still work, while only the incompatible schema reads fail. Normal and path-scoped errors stay batched.
    const graph = response && typeof response === "object" ? response as { errors?: unknown } : {};
    const errors = Array.isArray(graph.errors) ? graph.errors : [];
    const hasGlobalError = errors.some((error: unknown) => {
      const value = error && typeof error === "object" ? error as { path?: unknown } : {};
      const path = value.path;
      return !Array.isArray(path) || typeof path[0] !== "string" || !/^q\d+$/.test(path[0]);
    });
    if (hasGlobalError && reads.length > 1) parts = await isolateReads();
    return parts;
  }
  /** The server's own reads as the signed-in caller (the brief routes): the same caller resolution, scoping and
   *  catalogue checks as POST /api/data, so a person only ever gets rows they may read. */
  const callerLimit = createIpLimiter({ limit: 240, windowMs: 60_000 });
  const readAsCaller: CallerReads = async (req, res, reads) => {
    const headerHost = String(req.headers[":authority"] ?? req.headers.host ?? "");
    if (headerHost !== expectedHost || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) return { ok: false, status: 403 };
    if (!callerLimit.take(req.socket.remoteAddress ?? "").ok) return { ok: false, status: 429 };
    const r = await resolveCaller(req, res);
    if (r.state !== "ok") return { ok: false, status: r.state === "unavailable" ? 503 : 401 };
    const plan = await planReads(r.caller, { reads }, null);
    if (!plan.ok) return { ok: false, status: plan.status };
    try {
      const results = await plan.run();
      return { ok: true, userId: r.caller.context.userId, results: results.map((part) => (part.ok ? { ok: true as const, items: part.items, totalCount: part.totalCount } : { ok: false as const })) };
    } catch (error) {
      return { ok: false, status: error instanceof BlocksApiError && error.status === 401 ? 401 : 503 };
    }
  };
  /** The MADP engine's published readings (one JSON object per reading in the project's Storage folder), loaded with
   *  the service identity. Only ever asked for an object id that a file.extract job row pointed at, and that row was
   *  read by the brief route as the signed-in caller (their own token): what a person may read is decided there.
   *  Readings never change once written, so they are kept in memory (bounded). */
  const readingCache = new Map<string, PublishedReading>();
  const svcTokens = configured ? serviceTokens(env, defaultSdk) : null;
  const svcFiles = svcTokens ? createFiles({ client: serviceClient(env, defaultSdk, svcTokens), workspaceIdOf: async () => { throw new Error("not used"); } }) : null;
  /** GET /api/public/plans: the plan catalogue for the pricing page, no sign-in (read with the service identity; the
   *  answer carries the public plan fields only). Without the service credential it answers 503 and the page shows
   *  its default plans. */
  const svcRaw = svcTokens ? createRawGateway({ env, sdk: defaultSdk, tokens: svcTokens }) : null;
  /** The engine grant on a person's own Blocks OS project (server/blocks/engineGrant.ts): impersonation with a fresh,
   *  dedicated sign-in, sealed with MF_BLOCKS_OS_GRANT_KEY onto the Project row. Off without the key. */
  /** The engine's own OIDC client on the platform tenant (MF_BLOCKS_OS_ENGINE_CLIENT_ID); until one is registered the web
   *  app's client is used, and a later sign-in in the same browser can end the grant (the person signs in again). */
  const engineClientId = o.env.MF_BLOCKS_OS_ENGINE_CLIENT_ID || o.env.MF_BLOCKS_OS_CLIENT_ID || oidcClientId;
  if (!o.env.MF_BLOCKS_OS_ENGINE_CLIENT_ID && o.env.MF_BLOCKS_OS_GRANT_KEY) console.warn("[engine-grant] MF_BLOCKS_OS_ENGINE_CLIENT_ID is not set: engine grants share the web app's sign-in client and end at the next sign-in in that browser");
  /** Where grant sign-ins come back to: the engine client's registered redirect (MF_BLOCKS_OS_ENGINE_REDIRECT_URI). On
   *  another host than the app they go through a one-time ticket and that host (server/blocks/engineGrantSignIn.ts). */
  const engineRedirect = engineRedirectOf(o.appOrigin, o.env.MF_BLOCKS_OS_ENGINE_REDIRECT_URI, (line) => console.warn(line));
  const grantTickets = createGrantTickets();
  /** Tokens of an engine-client sign-in name that client (azp), so they are verified against it. */
  const engineOidc = oidc && engineClientId !== oidcClientId ? createOidc({
    baseUrl: oidcBase, xBlocksKey: iamXBlocksKey, clientId: engineClientId, appOrigin: engineRedirect.origin,
    audiences: listEnv(o.env.MF_OIDC_AUDIENCES), issuers: listEnv(o.env.MF_OIDC_ISSUER),
    ...(o.env.MF_OIDC_DISCOVERY_URL ? { discoveryUrl: o.env.MF_OIDC_DISCOVERY_URL } : {}),
    warn: (line) => console.warn(line),
  }) : oidc;
  const engineGrants = createEngineGrants({
    oidcBase: o.env.MF_BLOCKS_OS_IAM_URL || oidcBase, rootKey: o.env.MF_BLOCKS_OS_ROOT_KEY || iamXBlocksKey,
    clientId: engineClientId, key: o.env.MF_BLOCKS_OS_GRANT_KEY || "", svcRaw,
    warn: (line) => console.warn(line),
  });
  const publicPlans = createPublicPlansHandler({
    raw: svcRaw ?? { findAll: async () => { throw new Error("service_not_configured"); } },
    utilities: svcTokens ? createUtilitiesAccess({ env: { ...env, utilitiesBase: utilitiesBaseOf(o.env.MF_BLOCKS_UTILITIES_BASE) }, sdk: defaultSdk, tokens: svcTokens }) : null,
    expectedHost,
  });
  /** GET /api/public/i18n/<culture>[/<module>]: the Factory's texts from Blocks UILM for the language switch, no sign-in
   *  (read with the service identity; the answer is the dictionary only). Without the service credential it answers 503
   *  and the app keeps its bundled texts. English in UILM is MF_UILM_EN_LANGUAGE (en-US unless the tenant uses "en"). */
  const svcClient = svcTokens ? serviceClient(env, defaultSdk, svcTokens) : null;
  const uilmLanguage = { ...UILM_LANGUAGE, ...(o.env.MF_UILM_EN_LANGUAGE ? { en: o.env.MF_UILM_EN_LANGUAGE } : {}) };
  const publicI18n = createPublicI18nHandler({
    read: async (module, culture) => {
      if (!svcClient) throw new Error("service_not_configured");
      return (await svcClient()).localization.cloudTranslations(module, uilmLanguage[culture]);
    },
    expectedHost,
  });
  const readings: ReadingLoader = async (objectId) => {
    const hit = readingCache.get(objectId);
    if (hit) return hit;
    if (!svcFiles || !/^[A-Za-z0-9_-]{1,128}$/.test(objectId)) return null;
    const { url } = await svcFiles.downloadUrl(objectId);
    if (!url.startsWith("https://")) return null;
    const answer = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!answer.ok) return null;
    const text = await answer.text();
    if (text.length > 8_000_000) return null;
    let parsed: PublishedReading | null = null;
    try { parsed = parsePublishedReading(JSON.parse(text)); } catch { parsed = null; }
    if (!parsed) return null;
    readingCache.set(objectId, parsed);
    if (readingCache.size > 2000) readingCache.delete(readingCache.keys().next().value!);
    return parsed;
  };
  /** One op of the project function as the signed-in caller: the same router, permission checks, stamps and audit as
   *  POST /api/fn/project (the brief routes write people's decisions through it). */
  const callProjectOp: CallerOp = async (req, res, op, args) => {
    const headerHost = String(req.headers[":authority"] ?? req.headers.host ?? "");
    if (headerHost !== expectedHost || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) return { ok: false, status: 403, code: "forbidden" };
    const r = await resolveCaller(req, res);
    if (r.state !== "ok") return { ok: false, status: r.state === "unavailable" ? 503 : 401, code: "unauthenticated" };
    const answer = await dispatchAs("project", r.caller.context, op, args);
    if (answer.ok) return { ok: true, data: answer.data };
    return { ok: false, status: answer.statusCode >= 400 ? answer.statusCode : 500, code: answer.code };
  };
  function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.statusCode = status;
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    res.end(JSON.stringify(body));
  }
  /** 429 with how long to wait (the browser's read path pauses that long instead of asking again at once). */
  const tooMany = (res: ServerResponse, verdict: { ok: false; retryAfterS: number }) =>
    send(res, 429, { ok: false }, { "retry-after": String(verdict.retryAfterS) });
  const hostOk = (req: IncomingMessage) => String(req.headers[":authority"] ?? req.headers.host ?? "") === expectedHost
    && (!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin");
  /** The BFF's same-origin rule for a write: our host, our Origin, a JSON body. */
  const writeOk = (req: IncomingMessage) => hostOk(req) && req.headers.origin === o.appOrigin
    && String(req.headers["content-type"] ?? "").startsWith("application/json");
  async function jsonBody(req: IncomingMessage, max = 100_000): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
    const raw = await readBody(req, max, 10_000);
    if (typeof raw === "string") return { ok: false, status: raw === "timeout" ? 408 : 413 };
    try { return { ok: true, value: JSON.parse(raw.toString("utf8")) }; } catch { return { ok: false, status: 400 }; }
  }
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const text = (v: unknown): string => (typeof v === "string" ? v : "");

  // Factory-tenant reads for OIDC callers run with the service identity, so they are scoped here: a schema that holds
  // secrets is never readable, a row is readable when the caller is among its ReaderIds (the row-level read model every
  // workspace row carries) or, for per-person rows, when it is the caller's own (UserId). Super admins read the
  // platform unscoped, except the secret schemas and fields.
  const DENIED_SCHEMAS = new Set(["GithubConnection", "AiAccount"]);
  const DENIED_FIELDS: Record<string, readonly string[]> = { Payment: ["ProviderRef"], Project: BLOCKS_OS_SECRET_FIELDS };
  /** True when a { schema, fields, filter, sort } read names a field nobody may read through the BFF. */
  function usesDeniedField(raw: unknown): boolean {
    if (!isRecord(raw)) return false;
    const denied = DENIED_FIELDS[text(raw.schema)] ?? [];
    if (denied.length === 0) return false;
    const used = [
      ...(Array.isArray(raw.fields) ? raw.fields.map(String) : []),
      ...(Array.isArray(raw.filter) ? raw.filter.map((c) => text(isRecord(c) ? c.field : "")) : []),
      ...(Array.isArray(raw.sort) ? raw.sort.map((s) => text(isRecord(s) ? s.field : "")) : []),
    ];
    return used.some((name) => denied.includes(name));
  }
  const OPEN_SCHEMAS = new Set(["Plan"]);
  function scopeOidcRead(raw: unknown, context: FnContext, cat: S1Catalog): unknown | null {
    if (!isRecord(raw)) return null;
    const schema = text(raw.schema);
    if (DENIED_SCHEMAS.has(schema)) return null;
    const used = new Set<string>([
      ...(Array.isArray(raw.fields) ? raw.fields.map(String) : []),
      ...(Array.isArray(raw.filter) ? raw.filter.map((c) => text(isRecord(c) ? c.field : "")) : []),
      ...(Array.isArray(raw.sort) ? raw.sort.map((s) => text(isRecord(s) ? s.field : "")) : []),
    ]);
    if ((DENIED_FIELDS[schema] ?? []).some((name) => used.has(name)) || usesDeniedField(raw)) return null;
    if (context.roles.includes("mf-super-admin") || OPEN_SCHEMAS.has(schema)) return raw;
    const known = cat.get(schema);
    if (!known) return null;
    const filter = Array.isArray(raw.filter) ? raw.filter : [];
    if (known.has("ReaderIds")) return { ...raw, filter: [...filter, { field: "ReaderIds", op: "eq", value: context.userId }] };
    if (known.has("UserId")) return { ...raw, filter: [...filter, { field: "UserId", op: "eq", value: context.userId }] };
    return null;
  }
  type ReadPart = Awaited<ReturnType<typeof runReads>>[number];
  /** Validates a { reads } body for this caller and says how to run it: with the caller's own token on a Blocks project
   *  tenant (Blocks enforces) or for a Factory-tenant token (the gateway enforces); for an OIDC caller on the Factory
   *  tenant with the service identity, scoped by scopeOidcRead (a refused read answers ok:false in its slot). */
  async function planReads(caller: Caller, body: unknown, projectTenant: string | null):
    Promise<{ ok: true; reads: ValidRead[]; run: () => Promise<ReadPart[]> } | { ok: false; status: number }> {
    const cat = catalog();
    const parsed = validateDataRequest(body, cat);
    if (!parsed.ok) return { ok: false, status: 400 };
    // Secret fields stay unreadable for Factory-tenant tokens too (the gateway's row rules do not cover single fields).
    if (!projectTenant && caller.kind === "factory" && (body as { reads: unknown[] }).reads.some(usesDeniedField)) return { ok: false, status: 403 };
    if (projectTenant || caller.kind === "factory") {
      const sdk = createBlocksClient({ apiUrl: env.apiUrl, xBlocksKey: projectTenant ?? env.tenant, accessToken: caller.token, fetch: fetchWithTimeout(DATA_CALL_TIMEOUT_MS) });
      return { ok: true, reads: parsed.reads, run: () => runReads(sdk, parsed.reads) };
    }
    if (!svcTokens) return { ok: false, status: 503 };
    const slots: (number | null)[] = [];
    const allowed: unknown[] = [];
    for (const raw of (body as { reads: unknown[] }).reads) {
      const scoped = scopeOidcRead(raw, caller.context, cat);
      if (scoped === null) slots.push(null);
      else { slots.push(allowed.length); allowed.push(scoped); }
    }
    let scopedReads: ValidRead[] = [];
    if (allowed.length > 0) {
      const v = validateDataRequest({ reads: allowed }, cat);
      if (!v.ok) return { ok: false, status: 400 };
      scopedReads = v.reads;
    }
    const tokens = svcTokens;
    return { ok: true, reads: parsed.reads, run: async () => {
      let parts: ReadPart[] = [];
      if (scopedReads.length > 0) {
        const sdk = createBlocksClient({ apiUrl: env.apiUrl, xBlocksKey: env.tenant, accessToken: await tokens.token(), fetch: fetchWithTimeout(DATA_CALL_TIMEOUT_MS) });
        parts = await runReads(sdk, scopedReads);
      }
      return slots.map((i): ReadPart => (i === null ? { ok: false as const, errorText: null } : parts[i]));
    } };
  }
  const PROJECT_TENANT = /^[A-Za-z0-9]{6,64}$/;
  const dataAndBridge: Handler = (req, res, next) => {
    const url = req.url ?? "";
    const isData = url.split("?")[0] === "/api/data";
    const isBridge = url.startsWith("/api/blocks/");
    if (!isData && !isBridge) return next();
    void (async () => {
      if (!hostOk(req)) return send(res, 403, { ok: false });
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "POST") return send(res, 405, { ok: false });
      if (method === "POST" && !writeOk(req)) return send(res, 403, { ok: false });
      const byAddress = limit.address(req.socket.remoteAddress ?? "");
      if (!byAddress.ok) return tooMany(res, byAddress);
      const r = await resolveCaller(req, res);
      if (r.state !== "ok") {
        console.warn(`[data] ${r.state === "unavailable" ? 503 : 401} on ${isData ? "/api/data" : "/api/blocks"}: session ${r.state}`);
        return send(res, r.state === "unavailable" ? 503 : 401, { ok: false });
      }
      const bySession = limit.session(r.caller.sid ?? `user:${r.caller.context.userId}`);
      if (!bySession.ok) return tooMany(res, bySession);
      // A Blocks project's own tenant (x-blocks-project-tenant): read with the caller's own token, Blocks enforces.
      const rawTenant = String(req.headers["x-blocks-project-tenant"] || "").trim();
      if (rawTenant && !PROJECT_TENANT.test(rawTenant)) return send(res, 400, { ok: false });
      const projectTenant = rawTenant && rawTenant !== env.tenant ? rawTenant : null;
      let body: unknown;
      if (method === "POST") {
        const parsedBody = await jsonBody(req, 1_000_000);
        if (!parsedBody.ok) return send(res, parsedBody.status, { ok: false });
        body = parsedBody.value;
      }
      if (isData) {
        if (method !== "POST") return send(res, 405, { ok: false });
        const plan = await planReads(r.caller, body, projectTenant);
        if (!plan.ok) return send(res, plan.status, { ok: false });
        const parts = await plan.run();
        return send(res, 200, { results: parts.map((part, index) => {
          if (!part.ok) return { ok: false, error: { code: "unavailable" } };
          return dataPage(part, plan.reads[index]);
        }) });
      }
      // The bridge passes SDK calls through as the caller: never with the service identity.
      if (!projectTenant && r.caller.kind === "oidc") return send(res, 403, { ok: false });
      const path = url.slice("/api/blocks".length);
      // No auth/admin passthrough or arbitrary upstream URL. These SDK calls run only as the verified caller.
      if (!/^\/(data|notifier|localization)\/v4\//.test(path) || /[\\\u0000- ]/.test(path)) return send(res, 403, { ok: false });
      const target = new URL(path, env.apiUrl);
      if (target.origin !== new URL(env.apiUrl).origin || !/^\/(data|notifier|localization)\/v4\//.test(target.pathname)) return send(res, 403, { ok: false });
      const sdk = createBlocksClient({ apiUrl: env.apiUrl, xBlocksKey: projectTenant ?? env.tenant, accessToken: r.caller.token, fetch: fetchWithTimeout(DATA_CALL_TIMEOUT_MS) });
      return send(res, 200, await sdk.http.request(path, { method, ...(body === undefined ? {} : { body }) }));
    })().catch((error: unknown) => {
      const status = error instanceof BlocksApiError && error.status === 401 ? 401 : 503;
      console.warn(`[data] ${status} on ${isData ? "/api/data" : "/api/blocks"}: Blocks answered ${error instanceof BlocksApiError ? `http_${error.status}` : "no answer"}`);
      send(res, status, { ok: false, error: { code: "unavailable" } });
    });
  };

  /** Blocks Logic service (GitHub auth, repos, build/deploy) and Blocks OS (projects). */
  const logicBaseUrl = (o.env.BLOCKS_LOGIC_BASE_URL || "").replace(/\/+$/, "");
  const blocksOsUrl = (o.env.BLOCKS_OS_BASE_URL || "").replace(/\/+$/, "") || logicBaseUrl;
  /** Blocks OS acts as the signed-in developer: only a verified OIDC caller (their own developer-IAM token). */
  async function blocksOsCaller(req: IncomingMessage, res: ServerResponse): Promise<Caller | null> {
    const r = await resolveCaller(req, res);
    if (r.state === "unavailable") { send(res, 503, { ok: false, error: { code: "unavailable" } }); return null; }
    if (r.state !== "ok") { send(res, 401, { ok: false, error: { code: "unauthenticated" } }); return null; }
    if (r.caller.kind !== "oidc") { send(res, 403, { ok: false, error: { code: "blocks_sign_in_required" } }); return null; }
    if (!blocksOsUrl) { send(res, 503, { ok: false, error: { code: "blocks_os_not_configured" } }); return null; }
    return r.caller;
  }
  const blocksOsHeaders = (caller: Caller, json = false): Record<string, string> => ({
    authorization: `Bearer ${caller.token}`, "x-blocks-key": iamXBlocksKey, accept: "application/json",
    ...(json ? { "content-type": "application/json" } : {}),
  });
  function relay(res: ServerResponse, status: number, body: string) {
    res.statusCode = status;
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(body);
  }

  /** GET /api/blocks-project/list?page&pageSize: the caller's Blocks OS projects. */
  const blocksProjectList: Handler = (req, res, next) => {
    const url = req.url ?? "";
    if (url.split("?")[0] !== "/api/blocks-project/list" || req.method !== "GET") return next();
    void (async () => {
      if (!hostOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const caller = await blocksOsCaller(req, res);
      if (!caller) return;
      const params = new URL(url, o.appOrigin).searchParams;
      const page = Number(params.get("page") ?? "1");
      const pageSize = Number(params.get("pageSize") ?? "50");
      if (!Number.isInteger(page) || page < 0 || page > 1000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      try {
        const upstream = await fetch(`${blocksOsUrl}/api/Project/Gets?page=${page}&pageSize=${pageSize}&tenantGroupId=`, {
          method: "GET", headers: blocksOsHeaders(caller), signal: AbortSignal.timeout(15_000),
        });
        relay(res, upstream.status, await upstream.text());
      } catch { send(res, 503, { ok: false, error: { code: "blocks_os_unavailable" } }); }
    })();
  };

  const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/;
  const ITEM_ID = /^[A-Za-z0-9-]{1,64}$/;
  /** POST /api/blocks-project/create { name, madpProjectId?, acceptBlocksTerms }: creates a Blocks OS project as the
   *  caller (the Blocks terms are accepted only when the request says so) and, with madpProjectId, links it to that
   *  Factory project (Project.BlocksOsProjectRef / BlocksOsProjectDomain, kept apart from BlocksProjectRef, the engine's deploy target; written here with the service identity after the
   *  caller is checked to be able to read the project).
   *  Answers { ok, data: { tenantGroupId, tenantId, name, domain, linked } }. */
  const blocksProjectCreate: Handler = (req, res, next) => {
    if ((req.url ?? "").split("?")[0] !== "/api/blocks-project/create" || req.method !== "POST") return next();
    void (async () => {
      if (!writeOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const caller = await blocksOsCaller(req, res);
      if (!caller) return;
      const parsed = await jsonBody(req);
      if (!parsed.ok) return send(res, parsed.status, { ok: false, error: { code: "invalid_input" } });
      const b = parsed.value;
      if (!isRecord(b) || !Object.keys(b).every((k) => ["name", "madpProjectId", "acceptBlocksTerms"].includes(k))) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      const name = text(b.name).trim();
      if (!PROJECT_NAME.test(name)) return send(res, 400, { ok: false, error: { code: "invalid_name" } });
      if (b.acceptBlocksTerms !== true) return send(res, 400, { ok: false, error: { code: "terms_not_accepted" } });
      const madpProjectId = b.madpProjectId === undefined || b.madpProjectId === null || b.madpProjectId === "" ? null : text(b.madpProjectId);
      if (madpProjectId !== null && !ITEM_ID.test(madpProjectId)) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      if (madpProjectId) {
        if (!svcRaw) return send(res, 503, { ok: false, error: { code: "service_not_configured" } });
        const row = await svcRaw.get("Project", madpProjectId, ["ItemId", "WorkspaceId", "ReaderIds", "BlocksOsProjectRef"]).catch(() => undefined);
        if (row === undefined) return send(res, 503, { ok: false, error: { code: "unavailable" } });
        const readers = Array.isArray(row?.ReaderIds) ? row!.ReaderIds as unknown[] : [];
        if (!row || (!readers.includes(caller.context.userId) && !caller.context.roles.includes("mf-super-admin"))) return send(res, 404, { ok: false, error: { code: "not_found" } });
        if (text(row.BlocksOsProjectRef)) return send(res, 409, { ok: false, error: { code: "already_linked" } });
      }
      const slug = name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40) || "app";
      const devDomain = `https://dev-${slug}.seliseblocks.com`;
      let answer: unknown;
      try {
        const upstream = await fetch(`${blocksOsUrl}/api/Project/Create`, {
          method: "POST", headers: blocksOsHeaders(caller, true), signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ name, isAcceptBlocksTerms: true, isUseBlocksExclusively: true, resources: [],
            applicationContexts: [{ environment: "dev", domain: devDomain, cookieDomain: "seliseblocks.com" }] }),
        });
        const raw = await upstream.text();
        if (!upstream.ok) return send(res, upstream.status >= 500 ? 502 : upstream.status, { ok: false, error: { code: "blocks_project_failed" } });
        try { answer = JSON.parse(raw); } catch { answer = null; }
      } catch { return send(res, 503, { ok: false, error: { code: "blocks_os_unavailable" } }); }
      const d = isRecord(answer) && isRecord(answer.data) ? answer.data : isRecord(answer) ? answer : {};
      const tenantGroupId = text(d.tenantGroupId) || text(d.TenantGroupId) || text(d.itemId) || text(d.ItemId);
      if ((isRecord(answer) && answer.isSuccess === false) || !tenantGroupId) return send(res, 502, { ok: false, error: { code: "blocks_project_failed" } });
      const tenantId = text(d.tenantId) || text(d.TenantId) || text(d.projectKey) || `D${tenantGroupId.replace(/-/g, "")}`;
      const domain = text(d.domain) || text(d.Domain) || devDomain;
      let linked = false;
      if (madpProjectId && svcRaw) {
        try {
          await svcRaw.update("Project", madpProjectId, { BlocksOsProjectRef: tenantId, BlocksOsProjectDomain: domain, UpdatedByUserId: caller.context.userId });
          linked = true;
        } catch { console.warn("[blocks-project/create] project link not saved"); }
      }
      return send(res, 200, { ok: true, data: { tenantGroupId, tenantId, name, domain, linked } });
    })().catch(() => send(res, 503, { ok: false, error: { code: "unavailable" } }));
  };
  /** POST /api/blocks-project/link { madpProjectId, tenantId }: links an EXISTING Blocks OS project the caller can see to a
   *  Factory project the caller can read (Project.BlocksOsProjectRef / BlocksOsProjectDomain). Answers { ok, data: { linked } }. */
  const blocksProjectLink: Handler = (req, res, next) => {
    if ((req.url ?? "").split("?")[0] !== "/api/blocks-project/link" || req.method !== "POST") return next();
    void (async () => {
      if (!writeOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const caller = await blocksOsCaller(req, res);
      if (!caller) return;
      if (!svcRaw) return send(res, 503, { ok: false, error: { code: "service_not_configured" } });
      const parsed = await jsonBody(req);
      if (!parsed.ok) return send(res, parsed.status, { ok: false, error: { code: "invalid_input" } });
      const b = parsed.value;
      if (!isRecord(b) || !Object.keys(b).every((k) => ["madpProjectId", "tenantId"].includes(k))) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      const madpProjectId = text(b.madpProjectId);
      const tenantId = text(b.tenantId).trim();
      if (!ITEM_ID.test(madpProjectId) || !/^[A-Za-z0-9-]{8,64}$/.test(tenantId)) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      const row = await svcRaw.get("Project", madpProjectId, ["ItemId", "ReaderIds", "BlocksOsProjectRef"]).catch(() => undefined);
      if (row === undefined) return send(res, 503, { ok: false, error: { code: "unavailable" } });
      const readers = Array.isArray(row?.ReaderIds) ? row!.ReaderIds as unknown[] : [];
      if (!row || (!readers.includes(caller.context.userId) && !caller.context.roles.includes("mf-super-admin"))) return send(res, 404, { ok: false, error: { code: "not_found" } });
      const current = text(row.BlocksOsProjectRef);
      if (current && current !== tenantId) return send(res, 409, { ok: false, error: { code: "already_linked" } });
      // The Blocks project must be one the caller can see on Blocks OS (their own list, read with their own token).
      let domain = "";
      try {
        const upstream = await fetch(`${blocksOsUrl}/api/Project/Gets?page=0&pageSize=100&tenantGroupId=`, { method: "GET", headers: blocksOsHeaders(caller), signal: AbortSignal.timeout(15_000) });
        if (!upstream.ok) return send(res, upstream.status >= 500 ? 502 : upstream.status, { ok: false, error: { code: "blocks_os_refused" } });
        const body = await upstream.json().catch(() => null) as unknown;
        const list = isRecord(body) && Array.isArray(body.data) ? body.data : isRecord(body) && isRecord(body.data) && Array.isArray(body.data.items) ? body.data.items : Array.isArray(body) ? body : [];
        const norm = (v: unknown) => text(v).replace(/-/g, "").toLowerCase();
        const want = norm(tenantId).replace(/^[dsp]/, "");
        const hit = (list as unknown[]).find((p) => isRecord(p) && [p.tenantId, p.TenantId, p.tenantGroupId, p.TenantGroupId, p.itemId, p.ItemId].some((v) => norm(v).replace(/^[dsp]/, "") === want));
        if (!hit) return send(res, 404, { ok: false, error: { code: "blocks_project_not_found" } });
        domain = isRecord(hit) ? text(hit.domain) || text(hit.Domain) : "";
      } catch { return send(res, 503, { ok: false, error: { code: "blocks_os_unavailable" } }); }
      if (!current) await svcRaw.update("Project", madpProjectId, { BlocksOsProjectRef: tenantId, BlocksOsProjectDomain: domain, UpdatedByUserId: caller.context.userId });
      return send(res, 200, { ok: true, data: { linked: true } });
    })().catch(() => send(res, 503, { ok: false, error: { code: "unavailable" } }));
  };
  /** The Project row an engine grant is for, when the caller may read it: its Blocks OS link and grant state. */
  async function grantProjectRow(madpProjectId: string, context: FnContext):
    Promise<{ ok: true; tenantId: string; status: string } | { ok: false; status: number; code: string }> {
    if (!svcRaw) return { ok: false, status: 503, code: "service_not_configured" };
    const row = await svcRaw.get("Project", madpProjectId, ["ItemId", "ReaderIds", "BlocksOsProjectRef", "BlocksOsGrantStatus"]).catch(() => undefined);
    if (row === undefined) return { ok: false, status: 503, code: "unavailable" };
    const readers = Array.isArray(row?.ReaderIds) ? row!.ReaderIds as unknown[] : [];
    if (!row || (!readers.includes(context.userId) && !context.roles.includes("mf-super-admin"))) return { ok: false, status: 404, code: "not_found" };
    const tenantId = text(row.BlocksOsProjectRef).trim();
    if (!tenantId) return { ok: false, status: 409, code: "no_blocks_project" };
    return { ok: true, tenantId, status: text(row.BlocksOsGrantStatus) };
  }
  /** POST /api/blocks-project/engine-grant { madpProjectId }: makes sure the MADP engine may act on the Factory project's
   *  linked Blocks OS project (the UI asks before "Start the build"). Answers { ok, data: { status: "active" } } when the
   *  grant is in place, or { ok, data: { status: "sign_in", redirectUri } }: a short sign-in at the IAM whose fresh tokens
   *  make the grant (impersonation consumes the tokens it is given, so the person's own session is never used).
   *  Errors: no_blocks_project (409), not_found (404), not_configured (503), sign_in_again (401). */
  const blocksProjectEngineGrant: Handler = (req, res, next) => {
    if ((req.url ?? "").split("?")[0] !== "/api/blocks-project/engine-grant" || req.method !== "POST") return next();
    void (async () => {
      if (!writeOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const caller = await blocksOsCaller(req, res);
      if (!caller) return;
      const parsed = await jsonBody(req);
      if (!parsed.ok) return send(res, parsed.status, { ok: false, error: { code: "invalid_input" } });
      const b = parsed.value;
      if (!isRecord(b) || !Object.keys(b).every((k) => k === "madpProjectId" || k === "returnTo")) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      if (b.returnTo !== undefined && typeof b.returnTo !== "string") return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      const madpProjectId = text(b.madpProjectId);
      if (!ITEM_ID.test(madpProjectId)) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      const row = await grantProjectRow(madpProjectId, caller.context);
      if (!row.ok) return send(res, row.status, { ok: false, error: { code: row.code } });
      if (!engineGrants.configured || !oidc) return send(res, 503, { ok: false, error: { code: "not_configured" } });
      if (row.status === "active") return send(res, 200, { ok: true, data: { status: "active" } });
      const grant: PendingGrant = { madpProjectId, tenantId: row.tenantId, userId: caller.context.userId, returnTo: grantReturnPath(b.returnTo, madpProjectId) };
      if (engineRedirect.separate) {
        // The nonce cookie must be set on the engine host: the browser goes there first, with a one-time ticket.
        const ticket = grantTickets.issue({ ...grant, viaTicket: true });
        return send(res, 200, { ok: true, data: { status: "sign_in", redirectUri: `${engineRedirect.origin}/api/idp/engine-grant/start?ticket=${encodeURIComponent(ticket)}` } });
      }
      const started = await iamInitiate(res, engineRedirect.redirectUri, "", grant);
      if (!started.ok) return send(res, started.status, { ok: false, error: { code: started.code } });
      return send(res, 200, { ok: true, data: { status: "sign_in", redirectUri: started.target } });
    })().catch(() => send(res, 503, { ok: false, error: { code: "unavailable" } }));
  };
  /** The callback of an engine-grant sign-in: same person, same project link, then the impersonation. No session change. */
  async function finishGrantSignIn(res: ServerResponse, grant: PendingGrant, tokens: { accessToken: string; refreshToken: string }, claims: OidcClaims) {
    const context = await oidcContext(claims, tokens.accessToken);
    if (context.userId !== grant.userId) return send(res, 403, { ok: false, error: { code: "sign_in_again" } });
    const row = await grantProjectRow(grant.madpProjectId, context);
    if (!row.ok) return send(res, row.status, { ok: false, error: { code: row.code } });
    if (row.tenantId !== grant.tenantId) return send(res, 409, { ok: false, error: { code: "no_blocks_project" } });
    const made = await engineGrants.grant(grant.madpProjectId, grant.tenantId, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, userId: claims.sub });
    if (!made.ok) {
      const status = made.code === "unavailable" || made.code === "not_configured" ? 503 : made.code === "sign_in_again" ? 401 : 403;
      return send(res, status, { ok: false, error: { code: made.code } });
    }
    return send(res, 200, { ok: true, data: { purpose: "engine-grant", grant: made.status, madpProjectId: grant.madpProjectId, status: made.status, returnTo: grantReturnUrl(o.appOrigin, grant) } });
  }
  /** POST /api/blocks-project/add-asset { tenantGroupId, resource: { resourceId, name, link } }: connects a GitHub repo
   *  to the caller's Blocks project. */
  const blocksProjectAddAsset: Handler = (req, res, next) => {
    if ((req.url ?? "").split("?")[0] !== "/api/blocks-project/add-asset" || req.method !== "POST") return next();
    void (async () => {
      if (!writeOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const caller = await blocksOsCaller(req, res);
      if (!caller) return;
      const parsed = await jsonBody(req, 20_000);
      if (!parsed.ok) return send(res, parsed.status, { ok: false, error: { code: "invalid_input" } });
      const b = parsed.value;
      const r = isRecord(b) && isRecord(b.resource) ? b.resource : null;
      const valid = isRecord(b) && r && Object.keys(b).every((k) => k === "tenantGroupId" || k === "resource")
        && Object.keys(r).every((k) => ["resourceId", "name", "link"].includes(k))
        && ITEM_ID.test(text(b.tenantGroupId))
        && /^[A-Za-z0-9._:/-]{1,128}$/.test(text(r.resourceId))
        && text(r.name).length >= 1 && text(r.name).length <= 120 && !/[\u0000-\u001f]/.test(text(r.name))
        && /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}(\.git)?\/?$/.test(text(r.link));
      if (!valid) return send(res, 400, { ok: false, error: { code: "invalid_input" } });
      try {
        const upstream = await fetch(`${blocksOsUrl}/api/Project/AddAsset`, {
          method: "POST", headers: blocksOsHeaders(caller, true), signal: AbortSignal.timeout(25_000),
          body: JSON.stringify({ tenantGroupId: text(b.tenantGroupId), resource: { resourceId: text(r.resourceId), name: text(r.name), link: text(r.link) } }),
        });
        relay(res, upstream.status, await upstream.text());
      } catch { send(res, 503, { ok: false, error: { code: "blocks_os_unavailable" } }); }
    })();
  };
  const githubRoutes: Handler = (req, res, next) => {
    if (!(req.url ?? "").startsWith("/api/github/")) return next();
    if (!github) return send(res, 503, { error: "github_not_configured" });
    return github.handle(req, res, next);
  };
  /** Proxy to Blocks Logic service: forwards /api/logic/* to BLOCKS_LOGIC_BASE_URL/api/* with the verified caller's
   *  token (GitHub auth, repos, build/deploy). */
  const logicProxy: Handler = (req, res, next) => {
    const url = req.url ?? "";
    if (!url.startsWith("/api/logic/")) return next();
    if (!logicBaseUrl) return send(res, 503, { error: "blocks_logic_not_configured" });
    void (async () => {
      const method = req.method ?? "GET";
      if (!["GET", "POST", "PUT", "DELETE"].includes(method)) return send(res, 405, { error: "method_not_allowed" });
      if (method === "GET" ? !hostOk(req) : !writeOk(req)) return send(res, 403, { error: "forbidden" });
      const targetPath = url.replace(/^\/api\/logic/, "/api");
      if (/\.\.|[\\\u0000- ]/.test(targetPath) || !/^\/api\/[A-Za-z0-9]/.test(targetPath)) return send(res, 403, { error: "forbidden" });
      const r = await resolveCaller(req, res);
      if (r.state !== "ok") return send(res, r.state === "unavailable" ? 503 : 401, { error: "unauthenticated" });
      let bodyBuf: Buffer | undefined;
      if (method === "POST" || method === "PUT") {
        const raw = await readBody(req, 1_000_000, 10_000);
        if (typeof raw === "string") return send(res, raw === "timeout" ? 408 : 413, { error: "invalid_input" });
        bodyBuf = raw;
      }
      try {
        const upstream = await fetch(`${logicBaseUrl}${targetPath}`, {
          method, body: bodyBuf ? new Uint8Array(bodyBuf) : undefined, signal: AbortSignal.timeout(25_000),
          headers: { authorization: `Bearer ${r.caller.token}`, "x-blocks-key": env.tenant ?? "", "content-type": "application/json", accept: "application/json" },
        });
        relay(res, upstream.status, await upstream.text());
      } catch { send(res, 503, { error: "blocks_logic_unavailable" }); }
    })();
  };

  /** A pending sign-in: the IAM state, bound to this browser by an HttpOnly cookie (login CSRF), valid 10 minutes. */
  const LOGIN_COOKIE = "mf_oidc_login";
  /** `grant` (PendingGrant): this sign-in only makes the engine grant of that project for that Factory person; it never
   *  opens a session. */
  const pendingLogins = new Map<string, { nonceHash: string; at: number; grant?: PendingGrant }>();
  const PENDING_MS = 10 * 60_000;
  const sha = (v: string) => createHash("sha256").update(v).digest("hex");
  /** Asks the IAM for its sign-in address and binds the state to this browser (cookie). */
  async function iamInitiate(res: ServerResponse, redirectUri: string, flow: string, grant?: PendingGrant):
    Promise<{ ok: true; target: string } | { ok: false; status: number; code: string }> {
    const iamUrl = new URL("/api/idp/initiate", oidcBase);
    iamUrl.searchParams.set("x-blocks-key", iamXBlocksKey);
    // An engine grant signs in with the engine's own OIDC client: Blocks IAM ends every other token of the same user,
    // client and browser session at each new sign-in, so sharing the web app's client would cancel the grant.
    iamUrl.searchParams.set("clientId", grant ? engineClientId : oidcClientId);
    iamUrl.searchParams.set("redirectUri", redirectUri);
    if (flow) iamUrl.searchParams.set("flow", flow);
    try {
      const upstream = await fetch(iamUrl.toString(), { method: "GET", headers: { accept: "application/json", "x-blocks-key": iamXBlocksKey }, signal: AbortSignal.timeout(25_000) });
      if (!upstream.ok) return { ok: false, status: upstream.status >= 500 ? 502 : upstream.status, code: "iam_refused" };
      const body = await upstream.json().catch(() => null) as { redirect_uri?: unknown } | null;
      const target = text(body?.redirect_uri);
      let state = "";
      try { const t = new URL(target); if (t.origin === new URL(oidcBase).origin) state = t.searchParams.get("state") ?? ""; } catch { state = ""; }
      if (!state) return { ok: false, status: 502, code: "iam_unavailable" };
      const nonce = randomBytes(32).toString("hex");
      for (const [k, v] of pendingLogins) if (Date.now() - v.at > PENDING_MS) pendingLogins.delete(k);
      if (pendingLogins.size > 5000) pendingLogins.delete(pendingLogins.keys().next().value!);
      pendingLogins.set(state, { nonceHash: sha(nonce), at: Date.now(), ...(grant ? { grant } : {}) });
      appendCookie(res, `${LOGIN_COOKIE}=${nonce}; Path=/api/idp; HttpOnly; Secure; SameSite=Lax; Max-Age=${PENDING_MS / 1000}`);
      return { ok: true, target };
    } catch { return { ok: false, status: 503, code: "iam_unavailable" }; }
  }
  function appendCookie(res: ServerResponse, cookie: string) {
    const current = res.getHeader("set-cookie");
    const existing = Array.isArray(current) ? current : current === undefined ? [] : [String(current)];
    res.setHeader("Set-Cookie", [...existing, cookie]);
  }
  function cookieOf(req: IncomingMessage, name: string): string {
    for (const part of String(req.headers.cookie ?? "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return "";
  }
  /** IAM OIDC: /api/idp/initiate, /api/idp/callback, /api/idp/signup-settings. */
  const iamOidc: Handler = (req, res, next) => {
    const url = new URL(req.url || "/", o.appOrigin);
    if (!url.pathname.startsWith("/api/idp/")) return next();
    void (async () => {
      if (!oidc) return send(res, 503, { ok: false, error: { code: "iam_not_configured" } });
      if (req.method !== "GET") return send(res, 405, { ok: false });
      const idpHost = idpHostOf(String(req.headers[":authority"] ?? req.headers.host ?? ""), expectedHost, engineRedirect);
      // GET <engine origin>/api/idp/engine-grant/start?ticket=…: a top-level navigation from the app host (same-site), so
      // no same-origin rule here; the ticket is one-time and the callback checks the person against it.
      if (url.pathname === "/api/idp/engine-grant/start") {
        if (idpHost !== "engine") return send(res, 403, { ok: false, error: { code: "forbidden" } });
        const grant = grantTickets.take(url.searchParams.get("ticket") || "");
        if (!grant) return send(res, 400, { ok: false, error: { code: "invalid_ticket" } });
        const started = await iamInitiate(res, engineRedirect.redirectUri, "", grant);
        if (!started.ok) return send(res, started.status, { ok: false, error: { code: started.code } });
        return send(res, 302, { ok: true }, { location: started.target, "cache-control": "no-store" });
      }
      const sameOrigin = !req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin";
      if (idpHost === "other" || !sameOrigin) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      // The engine host answers only the grant callback.
      if (idpHost === "engine" && url.pathname !== "/api/idp/callback") return send(res, 403, { ok: false, error: { code: "forbidden" } });
      if (url.pathname === "/api/idp/initiate") {
        const redirectUri = url.searchParams.get("redirectUri") || `${o.appOrigin}/login/callback`;
        if (!redirectUri.startsWith(`${o.appOrigin}/`)) return send(res, 400, { ok: false, error: { code: "invalid_redirect" } });
        const flow = url.searchParams.get("flow") || "";
        if (flow && flow !== "signup") return send(res, 400, { ok: false, error: { code: "invalid_input" } });
        const started = await iamInitiate(res, redirectUri, flow);
        if (!started.ok) return send(res, started.status, { ok: false, error: { code: started.code } });
        return send(res, 200, { redirect_uri: started.target });
      }
      if (url.pathname === "/api/idp/callback") {
        const code = url.searchParams.get("code") || "";
        const state = url.searchParams.get("state") || "";
        if (!code || !state || code.length > 4096 || state.length > 1024) return send(res, 400, { ok: false, error: { code: "missing_code_or_state" } });
        const pending = pendingLogins.get(state);
        const nonce = cookieOf(req, LOGIN_COOKIE);
        pendingLogins.delete(state);
        appendCookie(res, `${LOGIN_COOKIE}=; Path=/api/idp; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
        if (!pending || !nonce || Date.now() - pending.at > PENDING_MS || sha(nonce) !== pending.nonceHash) return send(res, 400, { ok: false, error: { code: "invalid_state" } });
        // A grant state only makes the grant, a sign-in state only opens a session, the engine host never opens one.
        const action = callbackAction(idpHost, pending);
        if (action === "refuse") return send(res, 400, { ok: false, error: { code: "invalid_state" } });
        try {
          // The code is exchanged through the IAM, which holds the PKCE verifier for `state` (any client).
          const client = action === "grant" ? (engineOidc ?? oidc) : oidc;
          const tokens = await client.exchange(code, state);
          const claims = await client.verify(tokens.accessToken);
          // An engine-grant sign-in: its fresh lineage goes to the impersonation (which consumes it), never to a session.
          if (action === "grant" && pending.grant) return await finishGrantSignIn(res, pending.grant, tokens, claims);
          // The id token (verified the same way) carries the profile when the access token does not.
          if (!claims.email && tokens.idToken) {
            const id = await oidc.verify(tokens.idToken).catch(() => null);
            if (id && id.sub === claims.sub && id.email) rememberProfile(claims.sub, { email: id.email, firstName: id.firstName, lastName: id.lastName, displayName: id.displayName });
          }
          const context = await verify(tokens.accessToken);
          const expiresAtMs = Math.min(Date.now() + tokens.expiresInSec * 1000, claims.exp * 1000);
          // The session belongs to the Factory account the sign-in maps to (the caller resolution compares against it).
          sessions.create(req, res, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken || "oidc-session", expiresAtMs, userId: context.userId },
            { lifetimeMs: oidcSessionDays * 24 * 60 * 60 * 1000, ...(context.email ? { profile: { email: context.email, firstName: "", lastName: "", displayName: context.displayName ?? "" } } : {}) });
          await ensurePersonalWorkspace(context).catch(() => null);
          return send(res, 200, { ok: true, data: { profile: profileOf(context), expiresInSec: Math.max(0, Math.round((expiresAtMs - Date.now()) / 1000)) } });
        } catch (e) {
          if (e instanceof OidcRejected) { console.warn(`[idp/callback] sign-in rejected: ${e.reason}`); return send(res, 401, { ok: false, error: { code: "unauthenticated" } }); }
          console.warn(`[idp/callback] IAM unavailable: ${e instanceof Error ? e.message.slice(0, 160) : "error"}`);
          return send(res, 503, { ok: false, error: { code: "iam_unavailable" } });
        }
      }
      if (url.pathname === "/api/idp/signup-settings") {
        try {
          const upstream = await fetch(new URL("/api/iam/signup-settings", oidcBase).toString(), {
            method: "GET", headers: { accept: "application/json", "x-blocks-key": iamXBlocksKey }, signal: AbortSignal.timeout(12_000),
          });
          return relay(res, upstream.status, await upstream.text());
        } catch { return send(res, 503, { ok: false, error: { code: "iam_unavailable" } }); }
      }
      return next();
    })();
  };
  /** /api/auth/session and /api/auth/logout for OIDC callers (mounted under /api/auth, before the Factory IAM's own auth
   *  routes, which keep answering for Factory-tenant sessions). */
  const bearerAuth: Handler = (req, res, next) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/session" && path !== "/logout") return next();
    void (async () => {
      if (path === "/logout") {
        if (req.method !== "POST" || !hostOk(req) || req.headers.origin !== o.appOrigin) return next();
        const current = await sessions.read(req, res);
        if (current.state === "ok" && !isOidcToken(current.session.accessToken)) return next();
        sessions.end(req, res);
        return send(res, 200, { ok: true, data: { iam: false } });
      }
      if (req.method !== "GET") return next();
      if (!hostOk(req)) return send(res, 403, { ok: false, error: { code: "forbidden" } });
      const r = await resolveCaller(req, res);
      if (r.state === "unavailable") return send(res, 503, { ok: false, error: { code: "unavailable" } }, { "retry-after": "2" });
      if (r.state === "none") return next();
      if (r.state !== "ok") return send(res, 401, { ok: false, error: { code: "unauthenticated" } });
      if (r.caller.kind === "factory") return next();
      const workspaceId = await ensurePersonalWorkspace(r.caller.context).catch(() => null);
      return send(res, 200, { ok: true, data: {
        profile: profileOf(r.caller.context),
        expiresInSec: Math.max(0, Math.round((r.caller.expiresAtMs - Date.now()) / 1000)),
        workspaceId,
      } });
    })().catch(() => send(res, 503, { ok: false, error: { code: "unavailable" } }));
  };
  return {
    auth, bearerAuth, iamOidc, fn, dataAndBridge, githubRoutes, logicProxy, blocksProjectList, blocksProjectCreate, blocksProjectLink, blocksProjectEngineGrant, blocksProjectAddAsset, readAsCaller, readings, callProjectOp, publicPlans, publicI18n,
    /** Starts the background work (the project purge worker); a host made only to answer requests never starts it. */
    startBackground() { purge?.start(); },
    stopBackground() { purge?.stop(); },
  };
}
