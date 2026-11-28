/** Before a build starts on a project linked to the person's own Blocks OS project: the MADP engine needs a grant on
 *  that project (POST /api/blocks-project/engine-grant). When none is in place the server answers with a short IAM
 *  sign-in whose fresh tokens make the grant; the person's own session stays as it is. */
import { blocksApiHeaders } from "@/components/blocksProject/blocksLink";
import { goToIamSignIn } from "@/blocks/iamRedirect";

export type EngineGrantCheck =
  | { ok: true }
  /** sign_in: a sign-in is needed (redirectUri goes there); not_registered: Blocks does not allow the Factory for it yet;
   *  unavailable: anything else, try again later. */
  | { ok: false; code: "sign_in"; redirectUri: string }
  | { ok: false; code: "not_registered" | "unavailable" };

/** Asks the server; a project without a Blocks OS link (no_blocks_project) needs no grant. */
export async function checkEngineGrant(madpProjectId: string, returnTo?: string): Promise<EngineGrantCheck> {
  try {
    const res = await fetch("/api/blocks-project/engine-grant", {
      method: "POST", credentials: "include", headers: blocksApiHeaders(true),
      // returnTo: where the browser comes back to after the sign-in (the engine client's callback is on another host)
      body: JSON.stringify(returnTo ? { madpProjectId, returnTo } : { madpProjectId }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: { status?: unknown; redirectUri?: unknown }; error?: { code?: unknown } } | null;
    if (res.ok && body?.ok && body.data?.status === "active") return { ok: true };
    if (res.ok && body?.ok && body.data?.status === "sign_in" && typeof body.data.redirectUri === "string" && /^https:\/\//.test(body.data.redirectUri)) {
      return { ok: false, code: "sign_in", redirectUri: body.data.redirectUri };
    }
    const code = typeof body?.error?.code === "string" ? body.error.code : "";
    if (code === "no_blocks_project") return { ok: true };
    if (code === "not_registered") return { ok: false, code: "not_registered" };
    return { ok: false, code: "unavailable" };
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

/** The "Sign in" button: a fresh sign-in address (the earlier one may be stale), then back to this page. */
export async function signInForEngineGrant(madpProjectId: string): Promise<EngineGrantCheck> {
  const here = window.location.pathname + window.location.search;
  const check = await checkEngineGrant(madpProjectId, here);
  if (!check.ok && check.code === "sign_in") goToIamSignIn(check.redirectUri, here);
  return check;
}
