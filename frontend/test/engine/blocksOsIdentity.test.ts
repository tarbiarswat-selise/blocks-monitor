// The product's identity on a Blocks OS project (official/blocksOsIdentity.ts): domain + API base URL from the OS
// domain guide, OIDC login on, the public login client, the service role and the service identity, idempotent, with
// the secrets sealed in the product's factory.json. A fake BlocksOsClient plays IAM and OS. No network.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptGrant } from "../../functions/_lib/blocksOsGrant.ts";
import {
  applyBlocksOsSignIn, ensureBlocksOsProductIdentity, factoryJsonIdentityStore, loginPolicyIn, signUpSettingsIn, socialProvidersIn, identityAad, IDENTITY_KEY, loginClientChange, pickApplication, setupGuideApps,
} from "../../server/local/engine/official/blocksOsIdentity.ts";
import { JobFailure } from "../../server/local/engine/run.ts";
import { ENV, KEY, PROJECT, TENANT } from "./blocksOsFakes.ts";

type Row = Record<string, unknown>;
const DOMAIN = "https://dcbxdo-euekj.dev.slsblx.com";
const API = "https://blocksapi.dev.slsblx.com";

function fakeIam(o: { oidcEnabled?: boolean; forbidCredentials?: boolean; guideDown?: boolean; apps?: Row[]; forbidSignUp?: boolean } = {}) {
  const calls: Array<{ service: string; method: string; path: string; body?: Row }> = [];
  const state = {
    config: { itemId: "cfg-1", isOidcEnabled: o.oidcEnabled ?? false, accessTokenValidForNumberMinutes: 7, accountActivationPath: "activate/" } as Row,
    clients: [] as Row[],
    roles: [] as Row[],
    creds: [] as Row[],
    secrets: new Map<string, string>(),
    signUp: { isEmailPasswordSignUpEnabled: false, isSSoSignUpEnabled: false, defaultRolesForNewUserOnSignUp: [] as string[], defaultPermissionsForNewUserOnSignUp: [] as string[] } as Row,
    policy: { allowEmbedded: true, allowOidc: true, allowPassword: true, allowSocial: true } as Row,
    providers: [] as Row[],
    n: 0,
  };
  const answer = (status: number, json: unknown) => ({ status, json });
  const client = {
    tenantId: TENANT,
    domain: "",
    async call(service: string, method: string, p: string, body?: unknown) {
      const b = body as Row | undefined;
      calls.push({ service, method, path: p, ...(b ? { body: b } : {}) });
      if (service === "os" && p === "/Domain/SetupGuide") {
        if (o.guideDown) return answer(503, { error: "down" });
        return answer(200, { isSuccess: true, applications: o.apps ?? [{ domain: "dcbxdo-euekj.dev.slsblx.com", cookieDomain: "dev.slsblx.com", isPlatformDomain: true, apiBaseUrl: API }] });
      }
      if (service !== "iam") return answer(404, {});
      if (p === "/auth/config" && method === "GET") return answer(200, { ...state.config, passwordStrengthCheckerRegex: null });
      if (p === "/auth/config" && method === "POST") {
        state.config = { ...state.config, ...b };
        return answer(200, { isSuccess: true });
      }
      if (p === "/oidc-clients" && method === "GET") return answer(200, { isSuccess: true, oIDCClientCredentials: state.clients });
      if (p.startsWith("/oidc-clients/") && method === "GET") {
        const c = state.clients.find((x) => x.clientId === decodeURIComponent(p.split("/")[2]!));
        return c ? answer(200, { isSuccess: true, oIDCClientCredential: c }) : answer(404, { error: "oidc_client_not_found" });
      }
      if (p === "/oidc-clients" && method === "POST") {
        const id = String(b!.itemId ?? `oidc-${++state.n}`);
        const at = state.clients.findIndex((x) => x.clientId === id);
        const { clientDisplayName, ...rest } = b!;
        const stored = { ...rest, itemId: id, clientId: id, clientName: clientDisplayName };
        if (at >= 0) state.clients[at] = stored;
        else state.clients.push(stored);
        return answer(200, { isSuccess: true, itemId: id, clientSecret: at >= 0 ? null : "oidc-secret-unused" });
      }
      if (p === "/iam/roles" && method === "POST") {
        const slugs = (b!.filter as Row).slugs as string[];
        return answer(200, { data: state.roles.filter((r) => slugs.includes(String(r.slug))), totalCount: 1 });
      }
      if (p === "/iam/roles/create") {
        state.roles.push({ slug: b!.slug, name: b!.name });
        return answer(200, { isSuccess: true });
      }
      if (p === "/auth/client-credentials" && method === "GET") return answer(200, state.creds.map((c) => ({ ...c, clientSecret: "" })));
      if (p === "/auth/client-credentials" && method === "POST") {
        if (o.forbidCredentials) return answer(403, { isSuccess: false, errors: { forbidden: "x" } });
        if (!(b!.roles as string[]).every((r) => state.roles.some((x) => x.slug === r))) return answer(403, { isSuccess: false, errors: { forbidden: "role" } });
        if (b!.itemId) {
          const c = state.creds.find((x) => x.itemId === b!.itemId)!;
          Object.assign(c, b);
          return answer(200, { isSuccess: true, itemId: c.itemId });
        }
        const id = `cc-${++state.n}`;
        const secret = `secret-${state.n}`;
        state.creds.push({ ...b, itemId: id });
        state.secrets.set(id, secret);
        return answer(200, { isSuccess: true, itemId: id, clientSecret: secret });
      }
      if (p === "/iam/signup-settings/admin" && method === "GET") {
        const u = state.signUp;
        return answer(200, { isSignUpEnable: u.isEmailPasswordSignUpEnabled || u.isSSoSignUpEnabled, isEmailPasswordSignUpEnabled: u.isEmailPasswordSignUpEnabled, isSSoSignUpEnabled: u.isSSoSignUpEnabled, defaultRolesForNewUser: u.defaultRolesForNewUserOnSignUp, defaultPermissionsForNewUser: u.defaultPermissionsForNewUserOnSignUp });
      }
      if (p === "/iam/signup-settings" && method === "POST") {
        if (o.forbidSignUp) return answer(403, { isSuccess: false, errors: { access_grant: "system_user_only" } });
        state.signUp = { ...b };
        return answer(200, { isSuccess: true, itemId: "cfg-1" });
      }
      if (p === "/iam/login-policy" && method === "GET") return answer(200, { isSuccess: true, loginPolicy: state.policy });
      if (p === "/iam/login-policy" && method === "POST") {
        state.policy = { ...b };
        return answer(200, { isSuccess: true });
      }
      if (p === "/auth/identity-providers" && method === "GET") return answer(200, { isSuccess: true, data: state.providers.map((x) => ({ ...x, clientSecret: "" })) });
      const idp = /^\/auth\/identity-providers\/([^/]+)(\/status)?$/.exec(p);
      if (idp && (method === "PATCH" || method === "PUT")) {
        const x = state.providers.find((y) => y.itemId === decodeURIComponent(idp[1]!));
        if (!x) return answer(400, { isSuccess: false });
        Object.assign(x, b);
        return answer(200, { isSuccess: true });
      }
      const rot = /^\/auth\/client-credentials\/([^/]+)\/rotate-secret$/.exec(p);
      if (rot && method === "POST") {
        const secret = `rotated-${++state.n}`;
        state.secrets.set(rot[1]!, secret);
        return answer(200, { isSuccess: true, clientSecret: secret });
      }
      return answer(404, {});
    },
  };
  return { client, calls, state };
}

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mf-identity-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const run = (iam: ReturnType<typeof fakeIam>, dir: string, extra: Partial<Parameters<typeof ensureBlocksOsProductIdentity>[0]> = {}) =>
  ensureBlocksOsProductIdentity({ client: iam.client, projectId: PROJECT, name: "ludo-star-ab12cd", dir, env: ENV, log: () => undefined, ...extra });

describe("ensureBlocksOsProductIdentity", () => {
  it("sets everything up on a new project and returns the app's settings", async () => {
    const iam = fakeIam();
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "factory.json"), JSON.stringify({ name: "ludo-star-ab12cd", blocksOs: true }));
    const id = await run(iam, dir, { serviceRole: "ludo-service" });
    expect(id).toMatchObject({
      tenantId: TENANT, appDomain: DOMAIN, apiBaseUrl: API, oidcUrl: "https://iam.test", oidcClientId: "oidc-1",
      oidcScope: "openid profile offline_access", serviceClientId: "cc-2", serviceClientSecret: "secret-2", serviceRole: "ludo-service",
    });
    expect(id.sessionSecret.length).toBeGreaterThanOrEqual(32);
    // OIDC login on, every other setting sent back as it was (the IAM replaces the document)
    expect(iam.state.config).toMatchObject({ isOidcEnabled: true, accountActivationPath: "oidc/activate/", accessTokenValidForNumberMinutes: 7 });
    expect(iam.calls.find((c) => c.path === "/auth/config" && c.method === "POST")!.body).not.toHaveProperty("passwordStrengthCheckerRegex");
    // the public PKCE login client: tokens to the server, the app's callback, the identity provider the SDK uses
    expect(iam.state.clients[0]).toMatchObject({
      clientType: "public", requirePkce: true, useTokensCookie: false, isAutoRedirect: true, isActive: true, registerAsIdentityProvider: true,
      redirectUris: [`${DOMAIN}/login/callback`, "http://127.0.0.1:5173/login/callback", "http://localhost:5173/login/callback"],
      allowedScopes: ["openid", "profile", "offline_access"], allowedResponseTypes: ["code"],
      externalDiscoveryEndpoint: `https://iam.test/${TENANT}/.well-known/openid-configuration`, clientName: "ludo-star-ab12cd-web",
    });
    // the role first, then the credential carrying it
    expect(iam.state.roles).toEqual([{ slug: "ludo-service", name: "ludo-service" }, { slug: "ludo-star-ab12cd-user", name: "ludo-star-ab12cd-user" }]);
    expect(iam.state.creds[0]).toMatchObject({ name: "ludo-star-ab12cd-server", isActive: true, roles: ["ludo-service"], permissions: [], accessTokenValidForNumberMinutes: 15 });
    // state: ids in the clear, secrets sealed to the project + tenant; the other keys kept
    const raw = fs.readFileSync(path.join(dir, "factory.json"), "utf8");
    expect(raw).not.toContain("secret-2");
    expect(raw).not.toContain(id.sessionSecret);
    const file = JSON.parse(raw);
    expect(file).toMatchObject({ name: "ludo-star-ab12cd", blocksOs: true });
    expect(file[IDENTITY_KEY]).toMatchObject({ v: 1, tenantId: TENANT, appDomain: DOMAIN, apiBaseUrl: API, oidcClientId: "oidc-1", serviceClientId: "cc-2", serviceRole: "ludo-service" });
    expect(decryptGrant(KEY, identityAad(PROJECT, TENANT), file[IDENTITY_KEY].sealed)).toEqual({ serviceClientId: "cc-2", serviceClientSecret: "secret-2", sessionSecret: id.sessionSecret });
    expect(fs.statSync(path.join(dir, "factory.json")).mode & 0o777).toBe(0o600);
  });

  it("is idempotent: a second run changes nothing and answers the same", async () => {
    const iam = fakeIam();
    const dir = tmp();
    const first = await run(iam, dir);
    const before = iam.calls.length;
    const second = await run(iam, dir);
    expect(second).toEqual(first);
    const writes = iam.calls.slice(before).filter((c) => c.method !== "GET" && c.path !== "/iam/roles");
    expect(writes).toEqual([]);
    expect(iam.state.clients).toHaveLength(1);
    expect(iam.state.creds).toHaveLength(1);
    expect(first.serviceRole).toBe("ludo-star-ab12cd-service");
  });

  it("adopts the existing login client and credential, fixes what the app needs and renews a secret it does not hold", async () => {
    const iam = fakeIam({ oidcEnabled: true });
    iam.state.clients.push({ itemId: "old-1", clientId: "old-1", clientName: "Ludo", clientType: "public", redirectUris: [`${DOMAIN}/login/callback`], useTokensCookie: true, isActive: true, requirePkce: true, isAutoRedirect: true, registerAsIdentityProvider: true, externalDiscoveryEndpoint: "https://x/y", allowedScopes: ["openid", "profile", "offline_access"], clientSecret: "never-echoed" });
    iam.state.clients.push({ itemId: "conf-1", clientId: "conf-1", clientType: "confidential", redirectUris: [`${DOMAIN}/login/callback`] });
    iam.state.roles.push({ slug: "ludo-star-ab12cd-service" }, { slug: "reader" });
    iam.state.creds.push({ itemId: "cc-old", name: "ludo-star-ab12cd-server", isActive: false, roles: ["reader"], permissions: ["p1"], accessTokenValidForNumberMinutes: 30 });
    const id = await run(iam, tmp(), { localRedirectUris: [] });
    expect(id.oidcClientId).toBe("old-1");
    expect(id.serviceClientId).toBe("cc-old");
    expect(id.serviceClientSecret).toMatch(/^rotated-/);
    const save = iam.calls.find((c) => c.path === "/oidc-clients" && c.method === "POST")!.body!;
    expect(save).toMatchObject({ itemId: "old-1", clientDisplayName: "Ludo", useTokensCookie: false, externalDiscoveryEndpoint: "https://x/y" });
    expect(save).not.toHaveProperty("clientSecret");
    expect(iam.state.creds[0]).toMatchObject({ isActive: true, roles: ["reader", "ludo-star-ab12cd-service"], permissions: ["p1"], accessTokenValidForNumberMinutes: 30 });
    expect(iam.calls.some((c) => c.path === "/auth/config" && c.method === "POST")).toBe(false);
    expect(iam.calls.some((c) => c.path === "/iam/roles/create" && c.body?.slug === "ludo-star-ab12cd-service")).toBe(false);
  });

  it("recreates a credential deleted on Blocks and keeps the session secret", async () => {
    const iam = fakeIam();
    const dir = tmp();
    const first = await run(iam, dir);
    iam.state.creds.splice(0);
    const second = await run(iam, dir);
    expect(second.serviceClientId).not.toBe(first.serviceClientId);
    expect(second.serviceClientSecret).not.toBe(first.serviceClientSecret);
    expect(second.sessionSecret).toBe(first.sessionSecret);
  });

  it("uses the known API address when the domain list cannot be read, and fails plainly without one", async () => {
    const dir = tmp();
    const iam = fakeIam();
    const first = await run(iam, dir);
    const down = fakeIam({ guideDown: true });
    Object.assign(down.state, { clients: iam.state.clients, roles: iam.state.roles, creds: iam.state.creds });
    await expect(run(down, dir)).resolves.toMatchObject({ apiBaseUrl: first.apiBaseUrl, serviceClientSecret: first.serviceClientSecret });
    await expect(run(fakeIam({ guideDown: true }), tmp())).rejects.toMatchObject({ code: "blocks_os.identity_domain" });
  });

  it("refuses an app domain that is not on the project, and a refused credential in plain words", async () => {
    await expect(run(fakeIam(), tmp(), { appDomain: "https://elsewhere.example.com" })).rejects.toMatchObject({ code: "blocks_os.identity_domain" });
    const err = await run(fakeIam({ forbidCredentials: true }), tmp()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobFailure);
    expect(err).toMatchObject({ code: "blocks_os.identity_forbidden" });
  });

  it("starts over for another tenant and fails on a sealed state this host's key cannot open", async () => {
    const dir = tmp();
    await run(fakeIam(), dir);
    const store = factoryJsonIdentityStore(dir);
    store.write({ ...store.read()!, tenantId: `D${"2".repeat(32)}` });
    const iam = fakeIam();
    const id = await run(iam, dir);
    expect(id.tenantId).toBe(TENANT);
    expect(iam.state.creds).toHaveLength(1);
    await expect(run(fakeIam(), dir, { env: { ...ENV, MF_BLOCKS_OS_GRANT_KEY: "cd".repeat(32) } })).rejects.toMatchObject({ code: "blocks_os.identity_unreadable" });
    await expect(run(fakeIam(), dir, { env: { ...ENV, MF_BLOCKS_OS_GRANT_KEY: "" } })).rejects.toMatchObject({ code: "blocks_os.not_configured" });
  });

  it("never logs a secret", async () => {
    const lines: string[] = [];
    const id = await run(fakeIam(), tmp(), { log: (l) => lines.push(l) });
    const all = lines.join("\n");
    expect(all).not.toContain(id.serviceClientSecret);
    expect(all).not.toContain(id.sessionSecret);
  });
});

describe("applyBlocksOsSignIn", () => {
  const NAME = "ludo-star-ab12cd";
  const signIn = (iam: ReturnType<typeof fakeIam>, extra: Partial<Parameters<typeof applyBlocksOsSignIn>[1]> = {}) => applyBlocksOsSignIn(iam.client, { name: NAME, ...extra });

  it("opens email + password sign-up with the product's user role and reports Google / Microsoft as needing registration", async () => {
    const iam = fakeIam();
    const out = await signIn(iam);
    expect(out).toEqual({ emailPasswordSignUp: true, ssoSignUp: false, userRole: `${NAME}-user`, social: { google: "needs_registration", microsoft: "needs_registration" } });
    expect(iam.state.roles).toEqual([{ slug: `${NAME}-user`, name: `${NAME}-user` }]);
    expect(iam.state.signUp).toEqual({ isEmailPasswordSignUpEnabled: true, isSSoSignUpEnabled: false, defaultRolesForNewUserOnSignUp: [`${NAME}-user`], defaultPermissionsForNewUserOnSignUp: [] });
    // the policy already allows all of it: not written
    expect(iam.calls.some((c) => c.path === "/iam/login-policy" && c.method === "POST")).toBe(false);
    expect(iam.calls.some((c) => c.path.startsWith("/auth/identity-providers/"))).toBe(false);
  });

  it("is idempotent and keeps the roles and permissions already set", async () => {
    const iam = fakeIam();
    iam.state.roles.push({ slug: `${NAME}-user` });
    iam.state.signUp = { isEmailPasswordSignUpEnabled: false, isSSoSignUpEnabled: false, defaultRolesForNewUserOnSignUp: ["player"], defaultPermissionsForNewUserOnSignUp: ["p1"] };
    await signIn(iam);
    expect(iam.state.signUp).toMatchObject({ isEmailPasswordSignUpEnabled: true, defaultRolesForNewUserOnSignUp: ["player", `${NAME}-user`], defaultPermissionsForNewUserOnSignUp: ["p1"] });
    const before = iam.calls.length;
    await signIn(iam);
    expect(iam.calls.slice(before).filter((c) => c.method !== "GET" && c.path !== "/iam/roles")).toEqual([]);
  });

  it("switches on a registered Google provider, gives it the user role, opens SSO sign-up and social login", async () => {
    const iam = fakeIam();
    iam.state.policy = { allowEmbedded: true, allowOidc: false, allowPassword: false, allowSocial: false };
    iam.state.providers.push(
      { itemId: "g1", provider: "google", providerType: "social", isActive: false, initialRoles: ["x"], clientId: "g-client" },
      { itemId: "o1", provider: "okta", providerType: "enterprise", isActive: true },
    );
    const out = await signIn(iam);
    expect(out.social).toEqual({ google: "on", microsoft: "needs_registration" });
    expect(out.ssoSignUp).toBe(true);
    expect(iam.state.providers[0]).toMatchObject({ isActive: true, initialRoles: ["x", `${NAME}-user`] });
    expect(iam.calls.find((c) => c.method === "PUT")!.body).toEqual({ initialRoles: ["x", `${NAME}-user`] });
    expect(iam.state.signUp).toMatchObject({ isEmailPasswordSignUpEnabled: true, isSSoSignUpEnabled: true });
    expect(iam.state.policy).toEqual({ allowEmbedded: true, allowOidc: true, allowPassword: true, allowSocial: true });
  });

  it("follows what the product asks for: no providers looked up when none is wanted, email sign-up off on request", async () => {
    const iam = fakeIam();
    iam.state.signUp = { isEmailPasswordSignUpEnabled: true, isSSoSignUpEnabled: false, defaultRolesForNewUserOnSignUp: [], defaultPermissionsForNewUserOnSignUp: [] };
    const out = await signIn(iam, { signIn: { emailPassword: false, google: false, microsoft: false, userRole: "player" } });
    expect(out).toEqual({ emailPasswordSignUp: false, ssoSignUp: false, userRole: "player", social: { google: "off", microsoft: "off" } });
    expect(iam.calls.some((c) => c.path === "/auth/identity-providers")).toBe(false);
    expect(iam.state.signUp).toMatchObject({ isEmailPasswordSignUpEnabled: false, defaultRolesForNewUserOnSignUp: ["player"] });
    await expect(signIn(fakeIam(), { signIn: { emailPassword: true, userRole: "bad role!" } })).rejects.toMatchObject({ code: "blocks_os.identity_role" });
  });

  it("says plainly when the account may not change sign-up", async () => {
    await expect(signIn(fakeIam({ forbidSignUp: true }))).rejects.toMatchObject({ code: "blocks_os.identity_forbidden" });
  });

  it("runs inside ensureBlocksOsProductIdentity and is returned with the identity", async () => {
    const iam = fakeIam();
    const id = await run(iam, tmp(), { signIn: { emailPassword: true, microsoft: false } });
    expect(id.signIn).toEqual({ emailPasswordSignUp: true, ssoSignUp: false, userRole: `${NAME}-user`, social: { google: "needs_registration", microsoft: "off" } });
    expect(iam.state.signUp).toMatchObject({ isEmailPasswordSignUpEnabled: true });
  });

  it("reads the IAM answers", () => {
    expect(signUpSettingsIn({ isEmailPasswordSignUpEnabled: true, isSSoSignUpEnabled: false, defaultRolesForNewUser: ["a"], defaultPermissionsForNewUser: null })).toEqual({ email: true, sso: false, roles: ["a"], permissions: [] });
    expect(loginPolicyIn({ isSuccess: true, loginPolicy: { allowSocial: false } })).toEqual({ allowEmbedded: true, allowOidc: true, allowPassword: true, allowSocial: false });
    expect(socialProvidersIn({ data: [{ itemId: "m", provider: "Microsoft", providerType: "social", isActive: true, clientSecret: "s" }, { itemId: "b", provider: "blocks", providerType: "blocks-oidc" }] })).toEqual([{ id: "m", provider: "microsoft", active: true, initialRoles: [] }]);
  });
});

describe("pure helpers", () => {
  it("reads the domain guide and picks the app's application", () => {
    const apps = setupGuideApps({ applications: [{ domain: "shop.example.com", apiBaseUrl: "https://blocksapi.example.com/" }, { Domain: "x.dev.slsblx.com", IsPlatformDomain: true, ApiBaseUrl: API }] });
    expect(apps).toEqual([{ domain: "https://shop.example.com", apiBaseUrl: "https://blocksapi.example.com", platform: false }, { domain: "https://x.dev.slsblx.com", apiBaseUrl: API, platform: true }]);
    expect(pickApplication(apps, "")).toEqual(apps[1]);
    expect(pickApplication(apps, "https://SHOP.example.com")).toEqual(apps[0]);
    expect(pickApplication(apps, "https://none.example.com")).toBeNull();
  });

  it("asks for nothing when the login client already fits", () => {
    const fits = { redirectUris: ["https://a/login/callback"], useTokensCookie: false, isActive: true, requirePkce: true, isAutoRedirect: true, registerAsIdentityProvider: true, externalDiscoveryEndpoint: "https://d", allowedScopes: ["openid", "profile", "offline_access"] };
    expect(loginClientChange(fits, ["https://a/login/callback"], "https://d")).toEqual({});
    expect(loginClientChange({ ...fits, redirectUris: [] }, ["https://a/login/callback"], "https://d")).toEqual({ redirectUris: ["https://a/login/callback"] });
  });
});

describe("ensureBlocksOsProductIdentity for a public product (productAccess.ts)", () => {
  it("keeps the service identity and the session secret, but turns on no login, makes no login client and no sign-up", async () => {
    const iam = fakeIam();
    const dir = tmp();
    const id = await run(iam, dir, { serviceRole: "ludo-service", access: "public" });
    expect(id).toMatchObject({ oidcClientId: "", serviceClientId: "cc-1", serviceClientSecret: "secret-1", serviceRole: "ludo-service", access: "public" });
    expect(id.signIn).toBeUndefined();
    expect(id.sessionSecret.length).toBeGreaterThanOrEqual(32);
    expect(iam.state.config.isOidcEnabled).toBe(false);
    expect(iam.state.clients).toEqual([]);
    expect(iam.state.signUp.isEmailPasswordSignUpEnabled).toBe(false);
    const touched = iam.calls.map((c) => c.path);
    for (const p of ["/auth/config", "/oidc-clients", "/iam/signup-settings", "/iam/signup-settings/admin", "/iam/login-policy", "/auth/identity-providers"]) expect(touched).not.toContain(p);
    expect(iam.state.roles.map((r) => r.slug)).toEqual(["ludo-service"]);
    // a second run answers the same, still without a login client
    expect(await run(iam, dir, { serviceRole: "ludo-service", access: "public" })).toEqual(id);
    expect(iam.state.clients).toEqual([]);
  });

  it("without access (accounts) sets up the login as before", async () => {
    const iam = fakeIam();
    const id = await run(iam, tmp(), { access: "accounts" });
    expect(id.oidcClientId).toBe("oidc-1");
    expect(id.access).toBe("accounts");
    expect(iam.state.signUp.isEmailPasswordSignUpEnabled).toBe(true);
  });
});
