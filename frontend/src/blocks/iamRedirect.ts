// Sign-in through Blocks developer IAM (OIDC) by way of the Factory server:
//   redirectToIamLogin → GET /api/idp/initiate → IAM's hosted page → /login/callback → completeIamLogin → GET /api/idp/callback.
// The server exchanges the code and keeps the tokens behind an HttpOnly session cookie; the browser never sees a token.
// Only the attempt (where to return, when it started) is kept in sessionStorage, and only until the callback.
import { oidcReturnTo } from "./oidcProfile";

export const IAM_ATTEMPT_KEY = "madp-factory-oidc-attempt-v1";
const MAX_AGE_MS = 10 * 60 * 1000;
const CALLBACK_ERROR = "We couldn't finish signing you in. Please try again.";

/** Asks the server for IAM's sign-in (or sign-up) address and goes there. Rejects when no address comes back. */
export async function redirectToIamLogin(flow?: "signup", returnTo?: string | null): Promise<void> {
  const params = new URLSearchParams({ redirectUri: `${window.location.origin}/login/callback` });
  if (flow) params.set("flow", flow);
  try {
    sessionStorage.setItem(IAM_ATTEMPT_KEY, JSON.stringify({ returnTo: oidcReturnTo(returnTo), at: Date.now() }));
  } catch {
    /* the callback then refuses the attempt and asks to sign in again */
  }
  completion = null;
  const res = await fetch(`/api/idp/initiate?${params.toString()}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  const data = (await res.json().catch(() => null)) as { redirect_uri?: unknown } | null;
  const target = res.ok && typeof data?.redirect_uri === "string" ? data.redirect_uri : "";
  if (!/^https:\/\//.test(target)) {
    try { sessionStorage.removeItem(IAM_ATTEMPT_KEY); } catch { /* ignore */ }
    throw new Error("Sign-in is not available right now.");
  }
  window.location.assign(target);
}

/** Goes to an IAM sign-in address the server already prepared (the engine grant's sign-in), coming back to `returnTo`. */
export function goToIamSignIn(target: string, returnTo: string): void {
  if (!/^https:\/\//.test(target)) return;
  try {
    sessionStorage.setItem(IAM_ATTEMPT_KEY, JSON.stringify({ returnTo: oidcReturnTo(returnTo), at: Date.now() }));
  } catch {
    /* the callback then refuses the attempt and asks to sign in again */
  }
  completion = null;
  window.location.assign(target);
}

/** session: the server set the session cookie, go to `returnTo` in the app. grant: an engine-grant sign-in on the engine
 *  client's host (no attempt here, no session here); the browser goes back to the app at the absolute `url`. */
export type IamCompletion = { kind: "session"; returnTo: string } | { kind: "grant"; url: string };

let completion: Promise<IamCompletion> | null = null;

/** The origins a grant callback may send the browser back to: this one and the app's configured one. */
function appOrigins(): Set<string> {
  const out = new Set<string>([window.location.origin]);
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_MF_APP_ORIGIN) { try { out.add(new URL(env.VITE_MF_APP_ORIGIN).origin); } catch { /* ignore */ } }
  if (env.VITE_BLOCKS_DEV_HOST) { try { out.add(new URL(`https://${env.VITE_BLOCKS_DEV_HOST}${env.VITE_BLOCKS_DEV_PORT ? `:${env.VITE_BLOCKS_DEV_PORT}` : ""}`).origin); } catch { /* ignore */ } }
  return out;
}

/** The absolute app address of a grant callback, or null when it is not https on an app origin with a safe path. */
export function grantReturnUrl(raw: unknown, origins: Set<string> = appOrigins()): string | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || !origins.has(url.origin)) return null;
    const path = url.pathname + url.search + url.hash;
    if (oidcReturnTo(path) !== path) return null;
    return url.origin + path;
  } catch { return null; }
}

/** Finishes the IAM callback once (shared by Strict Mode mounts): the server sets the session cookie, or (a grant
 *  sign-in) makes the engine grant. Resolves with where to go next; rejects with a calm message otherwise. */
export function completeIamLogin(callbackUrl: string): Promise<IamCompletion> {
  completion ??= finish(callbackUrl).catch((error) => {
    completion = null;
    throw error;
  });
  return completion;
}

async function finish(callbackUrl: string): Promise<IamCompletion> {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(IAM_ATTEMPT_KEY);
    sessionStorage.removeItem(IAM_ATTEMPT_KEY);
  } catch {
    /* no attempt can be checked */
  }
  const url = new URL(callbackUrl);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.origin !== window.location.origin || !code || !state || url.searchParams.has("error")) {
    throw new Error(CALLBACK_ERROR);
  }
  // No attempt on this origin: only an engine-grant sign-in (started on the app's host, finished on the engine client's
  // host) may land here. The server checks the state against this host's login cookie and never opens a session for it.
  if (!raw) return finishGrant(code, state);
  let attempt: { returnTo?: string; at?: number } | null;
  try { attempt = JSON.parse(raw); } catch { throw new Error(CALLBACK_ERROR); }
  if (!attempt || typeof attempt.at !== "number" || Date.now() - attempt.at > MAX_AGE_MS || attempt.at > Date.now()) {
    throw new Error(CALLBACK_ERROR);
  }
  const params = new URLSearchParams({ code, state });
  const res = await fetch(`/api/idp/callback?${params.toString()}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
  if (!res.ok || body?.ok !== true) throw new Error(CALLBACK_ERROR);
  return { kind: "session", returnTo: oidcReturnTo(attempt.returnTo) };
}

async function finishGrant(code: string, state: string): Promise<IamCompletion> {
  const res = await fetch(`/api/idp/callback?${new URLSearchParams({ code, state }).toString()}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  const body = (await res.json().catch(() => null)) as { ok?: unknown; data?: { purpose?: unknown; grant?: unknown; returnTo?: unknown } } | null;
  if (!res.ok || body?.ok !== true || body.data?.purpose !== "engine-grant" || body.data.grant !== "active") throw new Error(CALLBACK_ERROR);
  const target = grantReturnUrl(body.data.returnTo);
  if (!target) throw new Error(CALLBACK_ERROR);
  return { kind: "grant", url: target };
}
