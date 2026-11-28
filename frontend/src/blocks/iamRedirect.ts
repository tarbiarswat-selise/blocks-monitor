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

let completion: Promise<string> | null = null;

/** Finishes the IAM callback once (shared by Strict Mode mounts): the server sets the session cookie.
 *  Resolves with the safe in-app address to return to; rejects with a calm message otherwise. */
export function completeIamLogin(callbackUrl: string): Promise<string> {
  completion ??= finish(callbackUrl).catch((error) => {
    completion = null;
    throw error;
  });
  return completion;
}

async function finish(callbackUrl: string): Promise<string> {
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
  if (url.origin !== window.location.origin || !code || !state || url.searchParams.has("error") || !raw) {
    throw new Error(CALLBACK_ERROR);
  }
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
  return oidcReturnTo(attempt.returnTo);
}
