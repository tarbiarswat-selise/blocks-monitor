import { describe, expect, it, vi } from "vitest";
import { asGrant, decryptGrant, encryptGrant, grantAad, isGrantKey } from "../../functions/_lib/blocksOsGrant";
import { createEngineGrants, impersonateFailure } from "../../server/blocks/engineGrant";

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const grant = { refreshToken: "r-secret", accessToken: "a-secret", accessExpiresAtMs: 1_000, userId: "u1", tenantId: "D123", clientId: "c1", at: "2026-11-27T00:00:00.000Z" };

describe("blocksOsGrant crypto", () => {
  it("round-trips and never shows the tokens in the sealed text", () => {
    const aad = grantAad("p1", "D123");
    const sealed = encryptGrant(KEY, aad, grant);
    expect(sealed.split(".")).toHaveLength(4);
    expect(sealed).not.toContain("secret");
    expect(asGrant(decryptGrant(KEY, aad, sealed))).toEqual(grant);
  });
  it("uses a fresh IV per seal", () => {
    const aad = grantAad("p1", "D123");
    expect(encryptGrant(KEY, aad, grant)).not.toBe(encryptGrant(KEY, aad, grant));
  });
  it("refuses another key, another project or tenant, and damaged text", () => {
    const sealed = encryptGrant(KEY, grantAad("p1", "D123"), grant);
    expect(() => decryptGrant(OTHER, grantAad("p1", "D123"), sealed)).toThrow();
    expect(() => decryptGrant(KEY, grantAad("p2", "D123"), sealed)).toThrow();
    expect(() => decryptGrant(KEY, grantAad("p1", "D999"), sealed)).toThrow();
    const [v, iv, body, tag] = sealed.split(".");
    const flipped = body.slice(0, -2) + (body.slice(-2) === "AA" ? "BB" : "AA");
    expect(() => decryptGrant(KEY, grantAad("p1", "D123"), [v, iv, flipped, tag].join("."))).toThrow();
    expect(() => decryptGrant(KEY, grantAad("p1", "D123"), "v2.x.y.z")).toThrow("grant_format");
    expect(() => decryptGrant(KEY, grantAad("p1", "D123"), "")).toThrow("grant_format");
  });
  it("checks the key and the additional data", () => {
    expect(isGrantKey(KEY)).toBe(true);
    expect(isGrantKey("abc")).toBe(false);
    expect(isGrantKey(undefined)).toBe(false);
    expect(() => encryptGrant("short", "x", {})).toThrow("grant_key");
    expect(() => grantAad("", "D1")).toThrow();
  });
  it("asGrant rejects partial values", () => {
    expect(asGrant({ ...grant, refreshToken: "" })).toBeNull();
    expect(asGrant({ ...grant, accessExpiresAtMs: "1" })).toBeNull();
    expect(asGrant(null)).toBeNull();
  });
});

describe("engine grant (impersonation)", () => {
  const lineage = { accessToken: "root-access", refreshToken: "root-refresh", userId: "blocks-user" };
  function setup(answer: { status: number; body: unknown }) {
    const update = vi.fn(async () => undefined);
    const fetch = vi.fn(async () => new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } }));
    const grants = createEngineGrants({ oidcBase: "https://iam.example/", rootKey: "root-key", clientId: "web-client", key: KEY,
      svcRaw: { update }, fetch: fetch as unknown as typeof globalThis.fetch, now: () => 1_000_000 });
    return { update, fetch, grants };
  }

  it("impersonates like the Blocks CLI and stores the sealed grant", async () => {
    const { update, fetch, grants } = setup({ status: 200, body: { access_token: "proj-access", refresh_token: "proj-refresh", expires_in: 420, impersonation_mode: true, cookie_set: false } });
    expect(await grants.grant("p1", "D123", lineage)).toEqual({ ok: true, status: "active" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://iam.example/api/auth/impersonate");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer root-access", "x-blocks-key": "root-key", "content-type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ targeted_tenant_id: "D123", refresh_token: "root-refresh", client_id: "web-client" });
    const [schema, id, patch] = update.mock.calls[0] as unknown as [string, string, Record<string, string>];
    expect([schema, id, patch.BlocksOsGrantStatus, patch.BlocksOsGrantAt]).toEqual(["Project", "p1", "active", new Date(1_000_000).toISOString()]);
    expect(patch.BlocksOsGrantCiphertext).not.toContain("proj-");
    const opened = asGrant(decryptGrant(KEY, grantAad("p1", "D123"), patch.BlocksOsGrantCiphertext));
    expect(opened).toMatchObject({ refreshToken: "proj-refresh", accessToken: "proj-access", accessExpiresAtMs: 1_000_000 + 420_000, userId: "blocks-user", tenantId: "D123", clientId: "web-client" });
  });

  it("maps IAM refusals to plain codes and stores nothing", async () => {
    const cases: [number, unknown, string][] = [
      [401, { error: "invalid_client", error_description: "Client configuration not found" }, "not_registered"],
      [403, { error: "forbidden", error_description: "Target tenant is not shared with the requesting user" }, "not_shared"],
      [400, { error: "invalid_target_tenant" }, "not_shared"],
      [401, { error: "session_expired" }, "sign_in_again"],
      [500, { error: "impersonation_failed" }, "unavailable"],
    ];
    for (const [status, body, code] of cases) {
      const { update, grants } = setup({ status, body });
      expect(await grants.grant("p1", "D123", lineage)).toEqual({ ok: false, code });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("treats a cookie-mode answer (no tokens in the body) as unavailable", async () => {
    const { update, grants } = setup({ status: 200, body: { cookie_set: true, impersonation_mode: true } });
    expect(await grants.grant("p1", "D123", lineage)).toEqual({ ok: false, code: "unavailable" });
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses without configuration or without a real refresh token", async () => {
    const off = createEngineGrants({ oidcBase: "https://iam.example", rootKey: "k", clientId: "c", key: "nothex", svcRaw: { update: vi.fn() } });
    expect(off.configured).toBe(false);
    expect(await off.grant("p1", "D1", lineage)).toEqual({ ok: false, code: "not_configured" });
    const { fetch, grants } = setup({ status: 200, body: {} });
    expect(await grants.grant("p1", "D1", { ...lineage, refreshToken: "oidc-session" })).toEqual({ ok: false, code: "sign_in_again" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("impersonateFailure is pure", () => {
    expect(impersonateFailure(400, { error: "invalid_grant" })).toBe("sign_in_again");
    expect(impersonateFailure(418, null)).toBe("unavailable");
  });
});
