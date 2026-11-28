// The identity a product needs on the person's own Blocks OS project (BLOCKS-OS-DESIGN.md): what the legacy path gets
// from the Blocks CLI (app.ts ensureOidcClient, new_app.py's login-client / oidc-login steps, `blocks auth
// client-credentials save --name <app>-server --roles <service role>` from the template's .env.example), done over the
// IAM and OS HTTP APIs with the project's grant (server/blocks/blocksOs/client.ts). The Blocks CLI 0.11 cannot target
// this platform. Endpoints (paths relative to each service's /api) and bodies follow the Blocks sources:
//
//   os   GET  /Domain/SetupGuide              the console's domain table: {applications: [{domain, cookieDomain,
//                                             isPlatformDomain, apiBaseUrl}]} (blocks-os DomainController.SetupGuide,
//                                             DomainManagementService.Setup.cs: the URL the app on that domain calls)
//   iam  GET  /auth/config, POST /auth/config  OIDC login on (IAM merges: unset numbers/nullables keep their value, and
//                                             it pins the account-action base URL to its own host under OIDC); the
//                                             activation path is the OIDC one, as the CLI's `auth config save` sets it
//   iam  GET  /oidc-clients[/{id}], POST /oidc-clients   the app's PUBLIC login client (SaveOIDCClientRequest, upsert;
//                                             itemId = client id): PKCE, code flow (+ refresh: IAM always adds
//                                             offline_access), tokens in the response body for the server
//                                             (useTokensCookie=false), <app>/login/callback, registered as the identity
//                                             provider the SDK's idp/initiate redirects to (discovery URL as the
//                                             console builds it: <iam host>/<tenant>/.well-known/openid-configuration)
//   iam  POST /iam/roles, POST /iam/roles/create         the server's service role (a client credential may carry only
//                                             roles that exist: AccessGrantRules.CheckAssignRole)
//   iam  GET  /auth/client-credentials, POST /auth/client-credentials[/{id}/rotate-secret]   the server's service
//                                             identity (SaveClientCredentialRequest; the secret is answered once, on
//                                             create or rotate; client id = itemId)
//
// Idempotent: the ids and the API base URL are kept in the product's engine state (factory.json, key
// `blocksOsIdentity`, next to the registry), the service secret and the session secret sealed in it with
// MF_BLOCKS_OS_GRANT_KEY (AES-256-GCM, bound to the Factory project and the Blocks OS tenant). Every run checks the
// Blocks side again and changes only what differs; a secret that was lost (state rewritten, a new engine host) is
// replaced by rotating it, never by a second credential. Nothing secret is ever logged or returned in an error.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decryptGrant, encryptGrant, isGrantKey } from "../../../../functions/_lib/blocksOsGrant.ts";
import { normaliseDomain, type BlocksOsClient } from "../../../blocks/blocksOs/client.ts";
import { blocksOsEnv } from "../../../blocks/blocksOs/runtime.ts";
import { JobFailure } from "../run.ts";

type Row = Record<string, unknown>;
type Env = Record<string, string | undefined>;
type Answer = { status: number; json: unknown };

const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.map(rec) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What the product's app and its server are configured with (the Release repo settings / secrets). */
export interface BlocksOsProductIdentity {
  /** The Blocks OS project tenant ("D…"): BLOCKS_TENANT_ID / VITE_BLOCKS_X_BLOCKS_KEY. */
  tenantId: string;
  /** The app's web address on that project (https://…): VITE_BLOCKS_APP_DOMAIN, the login callback's origin. */
  appDomain: string;
  /** The Blocks API the app on that domain calls (the console's "API base URL"): BLOCKS_API_URL / VITE_BLOCKS_API_URL. */
  apiBaseUrl: string;
  /** The IAM host the login client is registered on (its discovery document lives under it). */
  oidcUrl: string;
  /** The app's public login client: VITE_BLOCKS_OIDC_CLIENT_ID. */
  oidcClientId: string;
  /** The scopes the login client allows (VITE_BLOCKS_OIDC_SCOPE may ask for any of them). */
  oidcScope: string;
  /** The server's service identity: BLOCKS_CLIENT_ID. */
  serviceClientId: string;
  /** SECRET: BLOCKS_CLIENT_SECRET. */
  serviceClientSecret: string;
  /** The IAM role the service identity carries (every data table is locked to it). */
  serviceRole: string;
  /** SECRET: SESSION_SECRET (encrypts the app's session cookie). */
  sessionSecret: string;
}

/** What the engine keeps (no secret in the clear: `sealed` holds them). */
export interface StoredIdentity {
  v: 1;
  tenantId: string;
  appDomain: string;
  apiBaseUrl: string;
  oidcClientId: string;
  serviceClientId: string;
  serviceRole: string;
  /** encryptGrant(MF_BLOCKS_OS_GRANT_KEY, identityAad(project, tenant), {serviceClientId, serviceClientSecret, sessionSecret}). */
  sealed: string;
  at: string;
}

export interface IdentityStore {
  read(): StoredIdentity | null;
  write(s: StoredIdentity): void;
}

export const IDENTITY_KEY = "blocksOsIdentity";
const SCOPES = ["openid", "profile", "offline_access"];
const LOCAL_REDIRECTS = ["http://127.0.0.1:5173/login/callback", "http://localhost:5173/login/callback"];
const SERVICE_TOKEN_MINUTES = 15;
const OIDC_ACTIVATION_PATH = "oidc/activate/";

/** The additional data the identity's secrets are sealed with (another label than the grant's, so neither opens as
 *  the other). */
export function identityAad(projectId: string, tenantId: string): string {
  if (!projectId || !tenantId) throw new TypeError("identity_aad");
  return `madp-factory/blocks-os-identity/v1|${projectId}|${tenantId}`;
}

/** The engine's per-project state file (factory.json in the product's MADP folder, as app.ts readState/writeState):
 *  only the `blocksOsIdentity` key is read and written; every other key is kept. Mode 600. */
export function factoryJsonIdentityStore(dir: string): IdentityStore {
  const file = path.join(dir, "factory.json");
  const whole = (): Row => {
    try {
      return rec(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      return {};
    }
  };
  return {
    read() {
      const s = rec(whole()[IDENTITY_KEY]);
      return s.v === 1 && text(s.tenantId) ? (s as unknown as StoredIdentity) : null;
    },
    write(s) {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ ...whole(), [IDENTITY_KEY]: s }, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort */
      }
    },
  };
}

// ------------------------------------------------------------------ answers (pure)

const ok = (r: Answer): boolean => r.status >= 200 && r.status < 300 && rec(r.json).isSuccess !== false && rec(r.json).IsSuccess !== false;
/** Status and error keys only: never a body that might carry a secret. */
const why = (r: Answer): string => {
  const j = rec(r.json);
  const keys = Object.keys(rec(j.errors ?? j.Errors)).slice(0, 3).join(",");
  return `HTTP ${r.status}${keys ? ` ${keys}` : text(j.error) ? ` ${text(j.error).slice(0, 60)}` : ""}`;
};
/** A body's own fields, one `data` level tolerated. */
const body = (json: unknown): Row => {
  const r = rec(json);
  return Object.keys(rec(r.data)).length && !("itemId" in r) && !("ItemId" in r) ? rec(r.data) : r;
};
const field = (r: Row, name: string): unknown => r[name] ?? r[name[0]!.toUpperCase() + name.slice(1)];

/** The applications of GET os /Domain/SetupGuide (pure). */
export function setupGuideApps(json: unknown): Array<{ domain: string; apiBaseUrl: string; platform: boolean }> {
  const root = rec(json);
  const apps = list(root.applications ?? root.Applications ?? rec(root.data).applications);
  return apps
    .map((a) => ({ domain: normaliseDomain(text(field(a, "domain"))), apiBaseUrl: text(field(a, "apiBaseUrl")).replace(/\/+$/, ""), platform: field(a, "isPlatformDomain") === true }))
    .filter((a) => a.domain);
}

/** The application the product runs on: the one named (or the project's known domain), else its platform domain (pure). */
export function pickApplication(apps: ReturnType<typeof setupGuideApps>, wanted: string): { domain: string; apiBaseUrl: string } | null {
  const host = (d: string) => d.replace(/^https?:\/\//i, "").toLowerCase();
  if (wanted) return apps.find((a) => host(a.domain) === host(wanted)) ?? null;
  return apps.find((a) => a.platform) ?? apps[0] ?? null;
}

/** The OIDC clients of GET iam /oidc-clients (pure). */
export function oidcClientsIn(json: unknown): Row[] {
  const r = rec(json);
  return list(r.oIDCClientCredentials ?? r.oidcClientCredentials ?? r.OIDCClientCredentials ?? rec(r.data).oIDCClientCredentials);
}

/** The client of GET iam /oidc-clients/{id} (pure). */
export function oidcClientIn(json: unknown): Row | null {
  const r = rec(json);
  const c = rec(r.oIDCClientCredential ?? r.oidcClientCredential ?? r.OIDCClientCredential);
  return Object.keys(c).length ? c : null;
}

/** SaveOIDCClientRequest's own fields: what a merged save may carry from the stored client (never its secret; `scope`
 *  is derived from allowedScopes on both sides), as the CLI's carryOidcClient. */
const OIDC_SAVE_FIELDS = [
  "itemId", "clientDisplayName", "clientType", "redirectUris", "postLogoutRedirectUris", "allowedScopes", "allowedResponseTypes",
  "requirePkce", "requireConsent", "frontChannelLogoutUri", "backChannelLogoutUri", "isAutoRedirect", "externalDiscoveryEndpoint",
  "isActive", "loginMode", "useTokensCookie", "requireMfa", "allowedMfaMethods", "registerAsIdentityProvider", "isDeviceFlowClient",
] as const;

/** The stored client as a save body: its fields (the entity names the display name `clientName`) (pure). */
export function carryOidcClient(c: Row): Row {
  const out: Row = {};
  for (const k of OIDC_SAVE_FIELDS) {
    const v = field(c, k);
    if (v !== undefined && v !== null) out[k] = v;
  }
  if (out.clientDisplayName === undefined && text(field(c, "clientName"))) out.clientDisplayName = text(field(c, "clientName"));
  if (out.itemId === undefined && text(field(c, "clientId"))) out.itemId = text(field(c, "clientId"));
  return out;
}

/** What the stored login client lacks for the app (an empty object: nothing to change) (pure). */
export function loginClientChange(c: Row, redirects: readonly string[], discovery: string): Row {
  const change: Row = {};
  const have = strings(field(c, "redirectUris"));
  const missing = redirects.filter((u) => !have.some((h) => same(h, u)));
  if (missing.length) change.redirectUris = [...have, ...missing];
  if (field(c, "useTokensCookie") !== false) change.useTokensCookie = false;
  if (field(c, "isActive") !== true) change.isActive = true;
  if (field(c, "requirePkce") !== true) change.requirePkce = true;
  if (field(c, "isAutoRedirect") !== true) change.isAutoRedirect = true;
  if (field(c, "registerAsIdentityProvider") !== true) change.registerAsIdentityProvider = true;
  if (!text(field(c, "externalDiscoveryEndpoint"))) change.externalDiscoveryEndpoint = discovery;
  const scopes = strings(field(c, "allowedScopes"));
  const lacking = SCOPES.filter((s) => !scopes.some((x) => same(x, s)));
  if (lacking.length) change.allowedScopes = [...scopes, ...lacking];
  return change;
}

/** A public browser login client (a confidential one is never taken over) (pure). */
const isPublic = (c: Row): boolean => !text(field(c, "clientType")) || same(text(field(c, "clientType")), "public");
const clientIdOf = (c: Row): string => text(field(c, "clientId")) || text(field(c, "itemId"));

/** The client credentials of GET iam /auth/client-credentials (a bare list; a wrapped one tolerated) (pure). */
export function credentialsIn(json: unknown): Row[] {
  if (Array.isArray(json)) return list(json);
  const r = rec(json);
  return list(r.data ?? r.items ?? r.clientCredentials);
}

/** The roles of POST iam /iam/roles ({data: [...], totalCount}) (pure). */
export function rolesIn(json: unknown): Row[] {
  const r = rec(json);
  const d = r.data ?? r.Data;
  return Array.isArray(d) ? list(d) : list(rec(d).items);
}

// ------------------------------------------------------------------ the identity

export interface EnsureIdentityOptions {
  /** The project's Blocks OS client (blocksOsClientFor(projectId)); its token is the impersonated project token. */
  client: Pick<BlocksOsClient, "tenantId" | "domain" | "call">;
  /** The Factory Project ItemId (the secrets are sealed to it). */
  projectId: string;
  /** The product's registry name (app.ts appName): the clients are named after it. */
  name: string;
  /** The app's web address on the project; else the project's known domain, else its platform domain. */
  appDomain?: string;
  /** The IAM role the server's tables are locked to (the repo's scripts/data-sync.mjs SERVICE_ROLE); else
   *  `<name>-service`, the template's default (new_app.py). */
  serviceRole?: string;
  /** Where the ids and the sealed secrets are kept; else factory.json in `dir`. */
  store?: IdentityStore;
  dir?: string;
  /** The engine host's environment (MF_BLOCKS_OS_GRANT_KEY, MF_BLOCKS_OS_IAM_URL). */
  env?: Env;
  /** Local dev callbacks registered next to the app's own (the template's Vite port); [] for none. */
  localRedirectUris?: readonly string[];
  log?: (line: string) => void;
  /** Tests. */
  now?: () => number;
  newSecret?: () => string;
}

const ROLE_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const fail = (message: string, code: string): JobFailure => new JobFailure(message, code);
const SETUP_FAILED = "Setting up the app's sign-in on your Blocks project did not go through. Start it again in a few minutes; if it fails again, ask the engine team to look into it.";

/** The IAM host as the console names it (BLOCKS_IAM_BASE_URL: no /api), from the engine's configured IAM URL. */
export function iamHostOf(env: Env): string {
  const raw = (text(env.MF_BLOCKS_OS_IAM_URL) || "https://dev-iam.blocksdevelopers.com").replace(/\/+$/, "");
  return raw.replace(/\/api$/i, "");
}

export async function ensureBlocksOsProductIdentity(o: EnsureIdentityOptions): Promise<BlocksOsProductIdentity> {
  const env = o.env ?? blocksOsEnv();
  const key = text(env.MF_BLOCKS_OS_GRANT_KEY);
  if (!isGrantKey(key)) throw fail("This engine host is not set up for Blocks OS projects yet, so nothing was built. Ask the engine team to set it up.", "blocks_os.not_configured");
  if (!o.store && !o.dir) throw new TypeError("identity_store");
  const store = o.store ?? factoryJsonIdentityStore(o.dir!);
  const log = o.log ?? (() => undefined);
  const now = o.now ?? Date.now;
  const newSecret = o.newSecret ?? (() => randomBytes(32).toString("base64url"));
  const { client, projectId } = o;
  const tenantId = client.tenantId;
  const label = `blocks os identity ${o.name}`;
  const serviceRole = text(o.serviceRole) || `${o.name}-service`;
  if (!ROLE_RE.test(serviceRole)) throw fail("The product's service role name is not valid. Ask the engine team to correct it, then start it again.", "blocks_os.identity_role");
  const aad = identityAad(projectId, tenantId);
  const oidcUrl = iamHostOf(env);
  const discovery = `${oidcUrl}/${tenantId}/.well-known/openid-configuration`;

  // what this engine kept: for another tenant (the project was linked to another Blocks project) it starts over
  const kept = store.read();
  const prev = kept && same(text(kept.tenantId), tenantId) ? kept : null;
  let secrets: { serviceClientId: string; serviceClientSecret: string; sessionSecret: string } = { serviceClientId: "", serviceClientSecret: "", sessionSecret: "" };
  if (prev && text(prev.sealed)) {
    try {
      const s = rec(decryptGrant(key, aad, prev.sealed));
      secrets = { serviceClientId: text(s.serviceClientId), serviceClientSecret: text(s.serviceClientSecret), sessionSecret: text(s.sessionSecret) };
    } catch {
      // the key on this host does not open it (a configuration problem: never silently replaced)
      throw fail("The engine host cannot read the sign-in settings of this product. Ask the engine team to check its grant key.", "blocks_os.identity_unreadable");
    }
  }
  const cur: StoredIdentity = {
    v: 1, tenantId, appDomain: text(prev?.appDomain), apiBaseUrl: text(prev?.apiBaseUrl), oidcClientId: text(prev?.oidcClientId),
    serviceClientId: text(prev?.serviceClientId), serviceRole, sealed: text(prev?.sealed), at: text(prev?.at),
  };
  const save = (): void => {
    cur.sealed = encryptGrant(key, aad, secrets);
    cur.at = new Date(now()).toISOString();
    store.write({ ...cur });
  };
  const call = async (service: "iam" | "os", method: string, p: string, b?: unknown): Promise<Answer> => {
    try {
      return await client.call(service, method, p, b);
    } catch (e) {
      if (e instanceof JobFailure) throw e;
      log(`${label}: ${method} ${service} ${p.split("?")[0]} not reachable`);
      throw fail("Your Blocks project could not be reached. Start it again in a few minutes.", "blocks_os.unreachable");
    }
  };
  const refused = (step: string, r: Answer, code: string): JobFailure => {
    log(`${label}: ${step} refused (${why(r)})`);
    if (r.status === 403) return fail("The Blocks account that gave the Factory access may not set up sign-in on this Blocks project. Sign in with the project's owner, then start it again.", "blocks_os.identity_forbidden");
    return fail(SETUP_FAILED, code);
  };

  // 1. the app's domain and the API base URL the console shows for it
  const wanted = normaliseDomain(text(o.appDomain)) || normaliseDomain(client.domain) || cur.appDomain;
  const guide = await call("os", "GET", "/Domain/SetupGuide");
  const picked = ok(guide) ? pickApplication(setupGuideApps(guide.json), wanted) : null;
  if (picked && picked.apiBaseUrl) {
    cur.appDomain = picked.domain;
    cur.apiBaseUrl = picked.apiBaseUrl;
  } else if (!ok(guide) && cur.apiBaseUrl && cur.appDomain && (!wanted || same(wanted, cur.appDomain))) {
    log(`${label}: the domain list could not be read (${why(guide)}); the known API address is used`);
  } else {
    log(`${label}: no API address for ${wanted || "the project's domain"} (${ok(guide) ? "domain not on the project" : why(guide)})`);
    throw fail(
      ok(guide)
        ? "The app's web address is not on your Blocks project. Check the project's domains on Blocks, then start it again."
        : "Your Blocks project's domains could not be read. Start it again in a few minutes.",
      "blocks_os.identity_domain",
    );
  }
  const appDomain = cur.appDomain;
  if (!/^https:\/\//.test(appDomain) || !/^https:\/\//.test(cur.apiBaseUrl)) throw fail(SETUP_FAILED, "blocks_os.identity_domain");

  // 2. OIDC login on the project (the hosted login and its activation pages)
  const config = await call("iam", "GET", "/auth/config");
  if (!ok(config)) throw refused("reading the sign-in settings", config, "blocks_os.identity_config");
  const conf = rec(config.json);
  if (field(conf, "isOidcEnabled") !== true) {
    const merged: Row = Object.fromEntries(Object.entries(conf).filter(([, v]) => v !== null && v !== undefined));
    const r = await call("iam", "POST", "/auth/config", { ...merged, isOidcEnabled: true, accountActivationPath: OIDC_ACTIVATION_PATH });
    if (!ok(r)) throw refused("turning on OIDC login", r, "blocks_os.identity_config");
    log(`${label}: OIDC login turned on`);
  }

  // 3. the app's public login client
  const redirects = [`${appDomain}/login/callback`, ...(o.localRedirectUris ?? LOCAL_REDIRECTS)];
  let login: Row | null = null;
  if (cur.oidcClientId) {
    const r = await call("iam", "GET", `/oidc-clients/${encodeURIComponent(cur.oidcClientId)}`);
    login = ok(r) ? oidcClientIn(r.json) : null;
    if (!login && r.status !== 404 && r.status !== 400) throw refused("reading the login client", r, "blocks_os.identity_login_client");
    if (login && !isPublic(login)) login = null;
  }
  if (!login) {
    const r = await call("iam", "GET", "/oidc-clients");
    if (!ok(r)) throw refused("listing the login clients", r, "blocks_os.identity_login_client");
    const rows = oidcClientsIn(r.json).filter(isPublic);
    login = rows.find((c) => strings(field(c, "redirectUris")).some((u) => same(u, redirects[0]!)))
      ?? rows.find((c) => same(text(field(c, "clientName")) || text(field(c, "clientDisplayName")), `${o.name}-web`))
      ?? null;
  }
  if (login) {
    cur.oidcClientId = clientIdOf(login);
    const change = loginClientChange(login, redirects, discovery);
    if (Object.keys(change).length) {
      const r = await call("iam", "POST", "/oidc-clients", { ...carryOidcClient(login), itemId: cur.oidcClientId, ...change });
      if (!ok(r)) throw refused("updating the login client", r, "blocks_os.identity_login_client");
      log(`${label}: login client updated (${Object.keys(change).join(", ")})`);
    }
  } else {
    const r = await call("iam", "POST", "/oidc-clients", {
      clientDisplayName: `${o.name}-web`,
      clientType: "public",
      redirectUris: redirects,
      postLogoutRedirectUris: [],
      allowedScopes: SCOPES,
      allowedResponseTypes: ["code"],
      requirePkce: true,
      requireConsent: false,
      isAutoRedirect: true,
      isActive: true,
      useTokensCookie: false,
      registerAsIdentityProvider: true,
      externalDiscoveryEndpoint: discovery,
      isDeviceFlowClient: false,
    });
    const id = ok(r) ? text(field(body(r.json), "itemId")) : "";
    if (!id) throw refused("creating the login client", r, "blocks_os.identity_login_client");
    cur.oidcClientId = id;
    log(`${label}: login client created`);
  }
  if (!cur.oidcClientId) throw fail(SETUP_FAILED, "blocks_os.identity_login_client");
  save();

  // 4. the server's service identity, carrying the service role
  const ensureRole = async (): Promise<void> => {
    const find = async (): Promise<boolean> => {
      const r = await call("iam", "POST", "/iam/roles", { filter: { search: "", slugs: [serviceRole] }, page: 0, pageSize: 20 });
      if (!ok(r)) throw refused("listing the roles", r, "blocks_os.identity_role");
      return rolesIn(r.json).some((x) => same(text(field(x, "slug")), serviceRole));
    };
    if (await find()) return;
    const r = await call("iam", "POST", "/iam/roles/create", { name: serviceRole, slug: serviceRole, description: `The ${o.name} server's service identity: every data table is locked to it.`, canCreateOwn: false });
    // made at the same time by another run: the list says so
    if (!ok(r) && !(await find())) throw refused("creating the service role", r, "blocks_os.identity_role");
    if (ok(r)) log(`${label}: service role ${serviceRole} created`);
  };

  const credentialName = `${o.name}-server`;
  const listed = await call("iam", "GET", "/auth/client-credentials");
  if (!ok(listed)) throw refused("listing the service identities", listed, "blocks_os.identity_service");
  const creds = credentialsIn(listed.json);
  const cred = (cur.serviceClientId ? creds.find((c) => same(text(field(c, "itemId")), cur.serviceClientId)) : undefined)
    ?? creds.find((c) => text(field(c, "name")) === credentialName);
  if (cred) {
    const id = text(field(cred, "itemId"));
    const roles = strings(field(cred, "roles"));
    if (field(cred, "isActive") !== true || !roles.some((x) => same(x, serviceRole))) {
      await ensureRole();
      const minutes = Number(field(cred, "accessTokenValidForNumberMinutes"));
      const r = await call("iam", "POST", "/auth/client-credentials", {
        itemId: id,
        name: text(field(cred, "name")) || credentialName,
        isActive: true,
        accessTokenValidForNumberMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : SERVICE_TOKEN_MINUTES,
        roles: [...roles.filter((x) => !same(x, serviceRole)), serviceRole],
        permissions: strings(field(cred, "permissions")),
      });
      if (!ok(r)) throw refused("updating the service identity", r, "blocks_os.identity_service");
      log(`${label}: service identity updated (active, role ${serviceRole})`);
    }
    cur.serviceClientId = id;
    if (!secrets.serviceClientSecret || !same(secrets.serviceClientId, id)) {
      // its secret is not on this host (it is answered only once): a new one replaces it
      const r = await call("iam", "POST", `/auth/client-credentials/${encodeURIComponent(id)}/rotate-secret`);
      const secret = ok(r) ? text(field(body(r.json), "clientSecret")) : "";
      if (!secret) throw refused("renewing the service identity's secret", r, "blocks_os.identity_service");
      secrets = { ...secrets, serviceClientId: id, serviceClientSecret: secret };
      log(`${label}: service identity secret renewed`);
    }
  } else {
    await ensureRole();
    const r = await call("iam", "POST", "/auth/client-credentials", {
      name: credentialName,
      isActive: true,
      accessTokenValidForNumberMinutes: SERVICE_TOKEN_MINUTES,
      roles: [serviceRole],
      permissions: [],
    });
    const made = ok(r) ? body(r.json) : {};
    const id = text(field(made, "itemId"));
    const secret = text(field(made, "clientSecret"));
    if (!id || !secret) throw refused("creating the service identity", r, "blocks_os.identity_service");
    cur.serviceClientId = id;
    secrets = { ...secrets, serviceClientId: id, serviceClientSecret: secret };
    log(`${label}: service identity created`);
  }

  // 5. the session secret: made once, kept
  if (secrets.sessionSecret.length < 32) secrets = { ...secrets, sessionSecret: newSecret() };
  save();

  return {
    tenantId,
    appDomain,
    apiBaseUrl: cur.apiBaseUrl,
    oidcUrl,
    oidcClientId: cur.oidcClientId,
    oidcScope: SCOPES.join(" "),
    serviceClientId: cur.serviceClientId,
    serviceClientSecret: secrets.serviceClientSecret,
    serviceRole,
    sessionSecret: secrets.sessionSecret,
  };
}
