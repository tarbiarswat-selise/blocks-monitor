// The engine grant's own sign-in round trip (server/blocks/engineGrant.ts makes the grant from its tokens).
//
// Why a second OIDC client and a second host: Blocks IAM revokes every other refresh lineage of the same user, the same
// OIDC client and the same browser IdP session at each new authorization-code exchange ("superseded by login",
// UnifiedTokenSessionService). A grant made through the web app's client would end at the person's next sign-in to the
// Factory, and that sign-in would end the grant. So a grant signs in with the engine client
// (MF_BLOCKS_OS_ENGINE_CLIENT_ID), whose registered redirect is MF_BLOCKS_OS_ENGINE_REDIRECT_URI — on another host of
// this same server (e.g. https://dev-monitor.blocksdevelopers.com:4001/login/callback).
//
// The login-state nonce cookie is host-only, so it has to be set on the engine host:
//   POST /api/blocks-project/engine-grant (app host, session) → one-time ticket → { status: "sign_in",
//     redirectUri: "<engine origin>/api/idp/engine-grant/start?ticket=…" }
//   GET <engine origin>/api/idp/engine-grant/start → nonce cookie for that host, IAM /api/idp/initiate with the engine
//     client and redirect → 302 to IAM
//   IAM → <engine origin>/login/callback (the SPA) → GET /api/idp/callback there → grant made, never a session →
//     { grant: "active", returnTo: "<app origin>/p/<id>/build" }
// Without a separate engine redirect host the earlier same-host round trip stays (no ticket).
import { randomBytes } from "node:crypto";

/** viaTicket: started through the engine host (its nonce cookie lives there), so only that host may finish it. */
export type PendingGrant = { madpProjectId: string; tenantId: string; userId: string; returnTo?: string; viaTicket?: boolean };

export interface EngineRedirect {
  /** Where IAM sends a grant sign-in back to (registered for the engine client). */
  redirectUri: string;
  origin: string;
  host: string;
  /** The engine redirect is on another host than the app: grant sign-ins go through a ticket and that host. */
  separate: boolean;
}

/** MF_BLOCKS_OS_ENGINE_REDIRECT_URI (default `${appOrigin}/login/callback`); anything but an https …/login/callback URL
 *  falls back to the app's own callback. */
export function engineRedirectOf(appOrigin: string, raw: string | undefined, warn?: (line: string) => void): EngineRedirect {
  const fallback = `${appOrigin}/login/callback`;
  let value = (raw ?? "").trim() || fallback;
  let url: URL;
  try {
    url = new URL(value);
    if (url.protocol !== "https:" || url.pathname !== "/login/callback" || url.search || url.hash || url.username || url.password) throw new Error("shape");
  } catch {
    warn?.("[engine-grant] MF_BLOCKS_OS_ENGINE_REDIRECT_URI must be an https …/login/callback address; using the app's own");
    value = fallback;
    url = new URL(value);
  }
  return { redirectUri: url.toString(), origin: url.origin, host: url.host, separate: url.origin !== new URL(appOrigin).origin };
}

/** A safe in-app path to return to after the grant (same rules as the browser's oidcReturnTo); else the build page. */
export function grantReturnPath(raw: unknown, madpProjectId: string): string {
  const fallback = `/p/${encodeURIComponent(madpProjectId)}/build`;
  if (typeof raw !== "string" || raw.length > 512 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000- ]/.test(raw)) return fallback;
  try {
    const decoded = decodeURIComponent(raw);
    if (/[\\\u0000- ]/.test(decoded) || decoded.startsWith("//")) return fallback;
    const url = new URL(raw, "https://madp.invalid");
    if (url.origin !== "https://madp.invalid" || /^\/(login|sign-in|sign-up|activate|resetpassword|api)(\/|$)/.test(url.pathname)) return fallback;
    return url.pathname + url.search + url.hash;
  } catch { return fallback; }
}

/** One-time tickets that carry a pending grant from the app host to the engine host (10 minutes, bounded). */
export function createGrantTickets(o: { ttlMs?: number; max?: number; now?: () => number } = {}) {
  const ttl = o.ttlMs ?? 10 * 60_000;
  const max = o.max ?? 5000;
  const now = o.now ?? Date.now;
  const map = new Map<string, { grant: PendingGrant; at: number }>();
  return {
    issue(grant: PendingGrant): string {
      for (const [k, v] of map) if (now() - v.at > ttl) map.delete(k);
      if (map.size >= max) map.delete(map.keys().next().value!);
      const id = randomBytes(32).toString("base64url");
      map.set(id, { grant, at: now() });
      return id;
    },
    /** Takes the ticket (one use); null when unknown or expired. */
    take(id: string): PendingGrant | null {
      if (!/^[A-Za-z0-9_-]{20,100}$/.test(id)) return null;
      const hit = map.get(id);
      map.delete(id);
      if (!hit || now() - hit.at > ttl) return null;
      return hit.grant;
    },
  };
}
export type GrantTickets = ReturnType<typeof createGrantTickets>;

/** Which host a request reached, for the /api/idp routes. */
export type IdpHost = "app" | "engine" | "other";
export function idpHostOf(reqHost: string, appHost: string, engine: EngineRedirect): IdpHost {
  if (reqHost === appHost) return "app";
  if (engine.separate && reqHost === engine.host) return "engine";
  return "other";
}

/** What a callback with a verified login state may do on this host: a grant state only makes the grant, a sign-in state
 *  only opens a session, and the engine host never opens a session. */
export function callbackAction(host: IdpHost, pending: { grant?: PendingGrant }): "session" | "grant" | "refuse" {
  if (host === "other") return "refuse";
  if (pending.grant) return (pending.grant.viaTicket ? host === "engine" : host === "app") ? "grant" : "refuse";
  return host === "app" ? "session" : "refuse";
}

/** The absolute address the browser goes to after the grant: always on the app origin. */
export function grantReturnUrl(appOrigin: string, grant: PendingGrant): string {
  return new URL(grantReturnPath(grant.returnTo, grant.madpProjectId), appOrigin).toString();
}
