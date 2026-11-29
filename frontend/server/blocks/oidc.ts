// Blocks developer IAM OpenID Connect on the server: token verification against the IAM's JWKS (signature, exp/nbf,
// iss, aud/azp, tenant), the code exchange and refresh. Tokens never leave this server: the BFF keeps them in the
// mf_session store and the browser only ever holds the HttpOnly session cookie. Nothing here logs a token.
import { createHash, createPublicKey, createVerify, type JsonWebKey, type KeyObject } from "node:crypto";

export interface OidcConfig {
  /** The developer IAM base, e.g. https://dev-iam.blocksdevelopers.com (VITE_BLOCKS_OIDC_URL). */
  baseUrl: string;
  /** The Blocks OS tenant key the IAM is called with (BLOCKS_X_BLOCKS_KEY). */
  xBlocksKey: string;
  /** Our OIDC client id (VITE_BLOCKS_OIDC_CLIENT_ID). */
  clientId: string;
  /** Extra accepted `aud` values besides the client id and the app origin (MF_OIDC_AUDIENCES). */
  audiences?: readonly string[];
  /** Accepted `iss` values when the discovery document names none (MF_OIDC_ISSUER, comma list). */
  issuers?: readonly string[];
  /** Overrides the discovery URL (MF_OIDC_DISCOVERY_URL); default <baseUrl>/api/.well-known/openid-configuration. */
  discoveryUrl?: string;
  appOrigin: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** One short line per rejected token (claim name and reason only, never the token). */
  warn?: (line: string) => void;
}

export interface OidcClaims {
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  tenantId: string;
  exp: number;
  raw: Record<string, unknown>;
}

export interface OidcTokens { accessToken: string; refreshToken: string; idToken: string; expiresInSec: number }

interface Discovery { issuer: string | null; jwksUri: string; tokenEndpoint: string; userinfoEndpoint: string | null }

/** A rejection: the token is not ours or not valid (401). */
export class OidcRejected extends Error {
  constructor(public reason: string) { super("oidc_rejected"); }
}
/** The IAM could not be reached (503): nothing is known about the token. */
class OidcUnavailable extends Error {
  status = 503;
  constructor() { super("oidc_unavailable"); }
}

const DISCOVERY_TTL_MS = 60 * 60_000;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_MIN_REFETCH_MS = 30_000;
const LEEWAY_S = 60;
const ALGS: Record<string, string> = { RS256: "RSA-SHA256", RS384: "RSA-SHA384", RS512: "RSA-SHA512" };

const b64json = (part: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The unverified payload of a token THIS server holds (to route a refresh): never use it to decide access. */
export function unverifiedClaims(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  return parts.length === 3 ? b64json(parts[1]) : null;
}

export function createOidc(c: OidcConfig) {
  const doFetch = c.fetch ?? globalThis.fetch;
  const now = c.now ?? Date.now;
  const base = c.baseUrl.replace(/\/+$/, "");
  let discovery: { at: number; value: Discovery } | null = null;
  let jwks: { at: number; keys: Map<string, KeyObject>; list: { kid: string; alg: string; key: KeyObject }[] } | null = null;
  let jwksPending: Promise<void> | null = null;

  async function getJson(url: string, init: RequestInit = {}): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, headers: { accept: "application/json", "x-blocks-key": c.xBlocksKey, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(12_000) });
    } catch { throw new OidcUnavailable(); }
    if (res.status >= 500 || res.status === 429) throw new OidcUnavailable();
    if (!res.ok) throw new OidcRejected(`http_${res.status}`);
    try { return await res.json(); } catch { throw new OidcUnavailable(); }
  }

  async function discover(): Promise<Discovery> {
    if (discovery && now() - discovery.at < DISCOVERY_TTL_MS) return discovery.value;
    const doc = await getJson(c.discoveryUrl || `${base}/api/.well-known/openid-configuration`) as Record<string, unknown>;
    const jwksUri = str(doc?.jwks_uri);
    const tokenEndpoint = str(doc?.token_endpoint);
    if (!jwksUri.startsWith("https://") || !tokenEndpoint.startsWith("https://")) throw new OidcUnavailable();
    // Blocks IAM signs with one key per tenant: the published URLs default to tenant "api", so name our tenant.
    const forTenant = (u: string): string => { const x = new URL(u); x.searchParams.set("tenant_id", c.xBlocksKey); return x.toString(); };
    const userinfo = str(doc.userinfo_endpoint);
    const value: Discovery = { issuer: str(doc.issuer) || null, jwksUri: forTenant(jwksUri), tokenEndpoint: forTenant(tokenEndpoint), userinfoEndpoint: userinfo.startsWith("https://") ? forTenant(userinfo) : null };
    discovery = { at: now(), value };
    return value;
  }

  async function loadJwks(force: boolean): Promise<void> {
    if (jwks && !force && now() - jwks.at < JWKS_TTL_MS) return;
    if (jwks && force && now() - jwks.at < JWKS_MIN_REFETCH_MS) return;
    jwksPending ??= (async () => {
      try {
        const d = await discover();
        const doc = await getJson(d.jwksUri) as { keys?: unknown };
        const keys = new Map<string, KeyObject>();
        const list: { kid: string; alg: string; key: KeyObject }[] = [];
        for (const k of Array.isArray(doc?.keys) ? doc.keys as Record<string, unknown>[] : []) {
          if (k?.kty !== "RSA" || (k.use !== undefined && k.use !== "sig")) continue;
          try {
            const key = createPublicKey({ key: k as JsonWebKey, format: "jwk" });
            const kid = str(k.kid);
            const alg = str(k.alg) || "RS256";
            if (kid) keys.set(kid, key);
            list.push({ kid, alg, key });
          } catch { /* a malformed key is skipped */ }
        }
        if (list.length === 0) throw new OidcUnavailable();
        jwks = { at: now(), keys, list };
      } finally { jwksPending = null; }
    })();
    await jwksPending;
  }

  // Blocks IAM issues its access tokens for itself (aud = the IAM's own URL); the client and tenant checks bind them to us.
  const allowedAud = (): Set<string> => new Set([c.clientId, c.appOrigin, base, ...(c.audiences ?? [])].filter(Boolean));

  /** Verifies an IAM access (or id) token. Throws OidcRejected (401) or an error with status 503 (IAM unreachable). */
  async function verify(token: string): Promise<OidcClaims> {
    const parts = token.split(".");
    if (parts.length !== 3 || token.length > 16_000) throw new OidcRejected("malformed");
    const header = b64json(parts[0]);
    const payload = b64json(parts[1]);
    if (!header || !payload) throw new OidcRejected("malformed");
    const alg = str(header.alg);
    const hash = ALGS[alg];
    if (!hash) throw new OidcRejected("alg");
    const kid = str(header.kid);
    await loadJwks(false);
    let candidates = kid ? [jwks!.keys.get(kid)].filter(Boolean) as KeyObject[] : jwks!.list.map((k) => k.key);
    if (kid && candidates.length === 0) {
      await loadJwks(true); // a rotated key
      candidates = [jwks!.keys.get(kid)].filter(Boolean) as KeyObject[];
    }
    if (candidates.length > 0) {
      const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
      const sig = Buffer.from(parts[2], "base64url");
      const ok = candidates.some((key) => {
        try { return createVerify(hash).update(signed).verify(key, sig); } catch { return false; }
      });
      if (!ok) throw new OidcRejected("signature");
    } else if (!issuedToUs(token)) {
      // Blocks IAM signs access tokens with a key it does not publish in its JWKS (the token names a certificate
      // thumbprint). A token this server got straight from the token endpoint over TLS is trusted (OpenID Connect Core
      // 3.1.3.7); any other token needs the issuer to vouch for it through userinfo, for the token's own subject.
      await vouchedByIssuer(token, payload);
    }

    const t = Math.floor(now() / 1000);
    const exp = typeof payload.exp === "number" ? payload.exp : NaN;
    if (!Number.isFinite(exp) || exp + LEEWAY_S < t) throw new OidcRejected("exp");
    if (typeof payload.nbf === "number" && payload.nbf - LEEWAY_S > t) throw new OidcRejected("nbf");
    const d = await discover();
    const issuers = [d.issuer, ...(c.issuers ?? [])].filter((v): v is string => Boolean(v));
    const iss = str(payload.iss);
    if (!iss || (issuers.length > 0 && !issuers.includes(iss))) { c.warn?.(`[oidc] rejected iss ${iss.slice(0, 120)}`); throw new OidcRejected("iss"); }
    const azp = str(payload.azp) || str(payload.client_id);
    if (azp && azp !== c.clientId) { c.warn?.("[oidc] rejected azp/client_id"); throw new OidcRejected("azp"); }
    const aud = Array.isArray(payload.aud) ? payload.aud.filter((a): a is string => typeof a === "string") : str(payload.aud) ? [str(payload.aud)] : [];
    if (aud.length > 0) {
      const allowed = allowedAud();
      if (!aud.some((a) => allowed.has(a))) { c.warn?.(`[oidc] rejected aud ${aud.join(",").slice(0, 200)} (set MF_OIDC_AUDIENCES to accept it)`); throw new OidcRejected("aud"); }
    }
    const tenantId = str(payload.tenant_id);
    if (tenantId && tenantId !== c.xBlocksKey) { c.warn?.("[oidc] rejected tenant_id"); throw new OidcRejected("tenant"); }
    const sub = (str(payload.user_id) || str(payload.sub)).replace(/^[^|]+\|/, "");
    if (!sub || sub.length > 128) throw new OidcRejected("sub");
    return { sub, exp, tenantId, raw: payload, ...profileClaims(payload) };
  }

  /** Access tokens this server received from the IAM's token endpoint (code exchange or refresh), by SHA-256, until
   *  they expire. Only these skip the signature check; a restart forgets them and the person signs in again. */
  // Process-wide: the dev server can hold more than one instance of this module (one per middleware graph).
  const g = globalThis as { __mfOidcIssuedTokens?: Map<string, number> };
  const issued = (g.__mfOidcIssuedTokens ??= new Map<string, number>());
  const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex");
  function rememberIssued(token: string, expiresInSec: number): void {
    for (const [k, until] of issued) if (until <= now()) issued.delete(k);
    if (issued.size > 20_000) issued.delete(issued.keys().next().value!);
    issued.set(tokenKey(token), now() + Math.max(60, Math.min(expiresInSec, 86_400)) * 1000);
  }
  /** A token read back from this server's own encrypted session store came from the token endpoint too (it was put
   *  there by the code exchange or a refresh), also when the process restarted since. */
  function trustServerHeld(token: string, untilMs: number): void {
    if (untilMs > now()) issued.set(tokenKey(token), untilMs);
  }
  function issuedToUs(token: string): boolean {
    const until = issued.get(tokenKey(token));
    return until !== undefined && until > now();
  }

  /** Tokens the issuer confirmed through userinfo, by SHA-256, until they expire (bounded). */
  const vouched = new Map<string, number>();
  async function vouchedByIssuer(token: string, payload: Record<string, unknown>): Promise<void> {
    const key = createHash("sha256").update(token).digest("hex");
    const until = vouched.get(key);
    if (until && until > now()) return;
    const claimedSub = (str(payload.user_id) || str(payload.sub)).replace(/^[^|]+\|/, "");
    const who = await userinfo(token);
    if (!who || !who.sub || !claimedSub || who.sub !== claimedSub) {
      c.warn?.(`[oidc] rejected: the issuer did not confirm the token (${!who ? "userinfo refused" : !who.sub ? "userinfo without a user id" : !claimedSub ? "token without a subject" : "different user"})`);
      throw new OidcRejected("issuer_unconfirmed");
    }
    const exp = typeof payload.exp === "number" ? payload.exp * 1000 : now() + 60_000;
    if (vouched.size > 5000) vouched.clear();
    vouched.set(key, Math.min(exp, now() + 10 * 60_000));
  }

  /** The user's profile from the IAM's userinfo endpoint (email and names are often absent from the access token). */
  async function userinfo(accessToken: string): Promise<Pick<OidcClaims, "email" | "firstName" | "lastName" | "displayName"> & { sub: string } | null> {
    const d = await discover();
    if (!d.userinfoEndpoint) return null;
    try {
      const body = await getJson(d.userinfoEndpoint, { headers: { authorization: `Bearer ${accessToken}` } }) as Record<string, unknown>;
      const data = body && typeof body.data === "object" && body.data ? body.data as Record<string, unknown> : body;
      return { sub: (str(data.user_id) || str(data.sub) || str(data.itemId) || str(data.ItemId)).replace(/^[^|]+\|/, ""), ...profileClaims(data) };
    } catch (e) {
      if (e instanceof OidcRejected) {
        c.warn?.(`[oidc] userinfo refused (${e.reason})`);
        return null;
      }
      throw e;
    }
  }

  function tokensOf(body: unknown): OidcTokens | null {
    if (!body || typeof body !== "object") return null;
    const top = body as Record<string, unknown>;
    const d = top.data && typeof top.data === "object" ? top.data as Record<string, unknown> : top;
    const pick = (o: Record<string, unknown>, ...names: string[]) => names.map((n) => str(o[n]) || str(top[n])).find(Boolean) ?? "";
    const accessToken = pick(d, "access_token", "accessToken");
    if (!accessToken) return null;
    const exp = Number(d.expires_in ?? top.expires_in ?? d.expiresIn ?? 3600);
    return { accessToken, refreshToken: pick(d, "refresh_token", "refreshToken"), idToken: pick(d, "id_token", "idToken"), expiresInSec: Number.isFinite(exp) && exp > 0 ? Math.min(exp, 86_400) : 3600 };
  }

  /** Exchanges the authorization code through the IAM's /api/idp/callback (the IAM holds the PKCE verifier for `state`).
   *  No browser cookie is forwarded. */
  async function exchange(code: string, state: string): Promise<OidcTokens> {
    const url = new URL("/api/idp/callback", base);
    url.searchParams.set("code", code);
    url.searchParams.set("state", state);
    const body = await getJson(url.toString(), { method: "GET", redirect: "manual" });
    const tokens = tokensOf(body);
    if (!tokens) throw new OidcRejected("no_token");
    rememberIssued(tokens.accessToken, tokens.expiresInSec);
    if (tokens.idToken) rememberIssued(tokens.idToken, tokens.expiresInSec);
    return tokens;
  }

  /** Refreshes at the OIDC token endpoint. refused: the IAM said no (the session ends); otherwise try again later. */
  async function refresh(refreshToken: string): Promise<{ ok: true; tokens: OidcTokens } | { ok: false; refused: boolean }> {
    if (!refreshToken || refreshToken === "oidc-session") return { ok: false, refused: true };
    try {
      const d = await discover();
      const res = await doFetch(d.tokenEndpoint, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "x-blocks-key": c.xBlocksKey },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: c.clientId }).toString(),
        signal: AbortSignal.timeout(12_000),
      });
      if (res.status >= 500 || res.status === 429) { c.warn?.(`[oidc] refresh unavailable (http_${res.status})`); return { ok: false, refused: false }; }
      if (!res.ok) { c.warn?.(`[oidc] refresh refused (http_${res.status})`); return { ok: false, refused: true }; }
      const tokens = tokensOf(await res.json().catch(() => null));
      if (!tokens) return { ok: false, refused: true };
      rememberIssued(tokens.accessToken, tokens.expiresInSec);
      if (tokens.idToken) rememberIssued(tokens.idToken, tokens.expiresInSec);
      return { ok: true, tokens: { ...tokens, refreshToken: tokens.refreshToken || refreshToken } };
    } catch { return { ok: false, refused: false }; }
  }

  return { verify, userinfo, exchange, refresh, discover, trustServerHeld };
}

function profileClaims(p: Record<string, unknown>) {
  const email = (str(p.email) || str(p.Email) || str(p.userName)).trim().toLowerCase();
  const firstName = str(p.given_name) || str(p.firstName) || str(p.FirstName);
  const lastName = str(p.family_name) || str(p.lastName) || str(p.LastName);
  const displayName = str(p.name) || str(p.displayName) || str(p.DisplayName) || `${firstName} ${lastName}`.trim() || email;
  return { email: email.includes("@") ? email : "", firstName, lastName, displayName };
}

export type Oidc = ReturnType<typeof createOidc>;
