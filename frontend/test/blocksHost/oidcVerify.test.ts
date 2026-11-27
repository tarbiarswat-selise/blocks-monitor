import { generateKeyPairSync, createSign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createOidc, OidcRejected } from "../../server/blocks/oidc.ts";

const BASE = "https://dev-iam.example.test";
const KEY = "Dtenantkey0000000000000000000001";
const CLIENT = "client-123";
const APP = "https://app.example.test";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function sign(payload: Record<string, unknown>, o: { kid?: string; key?: KeyObject; alg?: string } = {}) {
  const head = b64({ alg: o.alg ?? "RS256", typ: "JWT", ...(o.kid ? { kid: o.kid } : {}) });
  const body = b64(payload);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(o.key ?? privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}
const now = () => 1_800_000_000_000;
const t = Math.floor(now() / 1000);
const good = { sub: "user-1", email: "A@Example.com", tenant_id: KEY, iss: "https://issuer.test/x", aud: CLIENT, exp: t + 600 };

function setup(extra: { issuers?: string[]; jwksCalls?: { n: number }; issuedToken?: string } = {}) {
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const fetch = (async (url: string) => {
    if (url.endsWith("/api/.well-known/openid-configuration")) {
      return new Response(JSON.stringify({ issuer: null, jwks_uri: `${BASE}/api/.well-known/jwks.json`, token_endpoint: `${BASE}/api/oidc/token`, userinfo_endpoint: `${BASE}/api/auth/userinfo` }), { status: 200 });
    }
    if (new URL(url).pathname.endsWith("/jwks.json")) { expect(new URL(url).searchParams.get("tenant_id")).toBeTruthy(); if (extra.jwksCalls) extra.jwksCalls.n += 1; return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }); }
    if (extra.issuedToken && new URL(url).pathname === "/api/idp/callback") return new Response(JSON.stringify({ access_token: extra.issuedToken, expires_in: 3600 }), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as typeof globalThis.fetch;
  return createOidc({ baseUrl: BASE, xBlocksKey: KEY, clientId: CLIENT, appOrigin: APP, fetch, now, ...(extra.issuers ? { issuers: extra.issuers } : {}) });
}
const rejects = async (p: Promise<unknown>, reason: string) => {
  const e = await p.then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(OidcRejected);
  expect((e as OidcRejected).reason).toBe(reason);
};

describe("OIDC token verification", () => {
  it("accepts a token signed by the JWKS key (with or without kid) and reads the profile", async () => {
    const oidc = setup();
    const claims = await oidc.verify(sign(good, { kid: "k1" }));
    expect(claims).toMatchObject({ sub: "user-1", email: "a@example.com", tenantId: KEY });
    expect((await oidc.verify(sign(good))).sub).toBe("user-1");
  });
  it("rejects a forged signature, an unknown kid the issuer does not confirm, and alg none", async () => {
    const oidc = setup();
    await rejects(oidc.verify(sign(good, { key: other.privateKey })), "signature");
    await rejects(oidc.verify(sign(good, { kid: "nope" })), "issuer_unconfirmed");
    const unsigned = `${b64({ alg: "none" })}.${b64(good)}.`;
    await rejects(oidc.verify(unsigned), "alg");
  });
  it("rejects expired, not-yet-valid, foreign tenant, foreign client and foreign audience tokens", async () => {
    const oidc = setup();
    await rejects(oidc.verify(sign({ ...good, exp: t - 3600 })), "exp");
    await rejects(oidc.verify(sign({ ...good, nbf: t + 3600 })), "nbf");
    await rejects(oidc.verify(sign({ ...good, tenant_id: "Dsomeoneelse" })), "tenant");
    await rejects(oidc.verify(sign({ ...good, azp: "other-client" })), "azp");
    await rejects(oidc.verify(sign({ ...good, aud: "https://elsewhere.test" })), "aud");
    expect((await oidc.verify(sign({ ...good, aud: [APP] }))).sub).toBe("user-1");
  });
  it("checks iss against the configured issuers when the discovery names none", async () => {
    const oidc = setup({ issuers: ["https://issuer.test/x"] });
    expect((await oidc.verify(sign(good))).sub).toBe("user-1");
    await rejects(oidc.verify(sign({ ...good, iss: "https://evil.test" })), "iss");
    await rejects(setup().verify(sign({ ...good, iss: undefined })), "iss");
  });
  it("caches the JWKS", async () => {
    const calls = { n: 0 };
    const oidc = setup({ jwksCalls: calls });
    await oidc.verify(sign(good));
    await oidc.verify(sign(good, { kid: "k1" }));
    expect(calls.n).toBe(1);
  });
});

describe("tokens from the IAM's own token endpoint", () => {
  it("trusts a token received through the code exchange even when its key is not published, but not a token handed in", async () => {
    const issuedToken = sign(good, { kid: "unpublished" });
    const handedIn = sign({ ...good, sub: "someone-else" }, { kid: "unpublished" });
    const oidc = setup({ issuedToken });
    await oidc.exchange("code", "state");
    expect((await oidc.verify(issuedToken)).sub).toBe(good.sub);
    await expect(oidc.verify(handedIn)).rejects.toBeInstanceOf(OidcRejected);
  });
});
