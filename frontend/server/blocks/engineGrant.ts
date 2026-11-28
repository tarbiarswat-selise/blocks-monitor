// The engine grant: the web server lets the MADP engine act on a person's OWN Blocks OS project by impersonation, the
// delegation Blocks supports (Blocks CLI 0.11 does the same). The grant is sealed (functions/_lib/blocksOsGrant.ts) and
// stored on the Factory Project row; the engine opens and renews it.
//
// ── Verified in the Blocks source (blocks-iam, blocks-cli; shallow clones, 27.11.2026) ───────────────────────────────
// Request (blocks-iam Api/Controllers/AuthenticationController.cs "impersonate" [Authorize]; ImpersonateRequest.cs;
// blocks-cli src/lib/auth.ts impersonateProject):
//   POST <dev-iam>/api/auth/impersonate
//   headers: Authorization: Bearer <the user's ROOT-tenant access token>, x-blocks-key: <root tenant key>,
//            Content-Type: application/json, Accept: application/json
//   body:    { "targeted_tenant_id": "D…", "refresh_token": "<the user's root refresh token>", "client_id": "<our OIDC client>" }
//   (optional organization_id, impersonation_id). The CLI sends exactly targeted_tenant_id/refresh_token/client_id.
// Checks (AuthenticationService.ValidateImpersonationRequestAsync / ExecuteImpersonateAsync):
//   403 {error:"forbidden"} when the caller is not in the root tenant or the project is not shared with the user
//   (ProjectPeoples UserId+TenantId); 400 {error:"invalid_target_tenant"} for an unknown tenant; 401 {error:"session_expired"}
//   when the refresh token does not resolve; 401 {error:"invalid_client", error_description:"Client configuration not found"}
//   when the lineage's client (the refresh token's ClientId wins over the body's client_id) has no OIDC client registration;
//   500 {error:"impersonation_failed"|"session_creation_failed"}.
// Response 200 (TokenResponsePayload.Build + extras): { token_type, expires_in, expires_utc, refresh_expires_utc, scope,
//   id_token, cookie_set, access_token, refresh_token, impersonation_mode: true, impersonation_session_id }. access_token
//   and refresh_token are in the body only when cookie_set is false (no cookie domain resolved for the request: the case
//   for a server-side call without a browser Origin, as the CLI relies on).
// CONSUMED, NOT ROTATED BACK: the passed root refresh token is a rotation predecessor (grant type impersonation_cloud,
//   UnifiedTokenSessionService.SupersededByImpersonationReason): it is revoked with reason "superseded_by_impersonation",
//   and a later refresh replaying it is refused as "session changed" (RefreshSessionResolver, also inside the grace
//   window). No new root refresh token comes back: the answer is project-scoped only. The only way back to a root token
//   is POST /api/auth/impersonation/stop with the project refresh token, which in turn consumes the project lineage
//   (blocks-cli auth.ts stopProjectImpersonation says the same). The project lineage inherits the root lineage's absolute
//   cap (no re-anchoring), then rotates like any refresh token at /api/oidc/token (x-blocks-key root key).
// Consequence here: impersonating with the person's SESSION lineage would sign them out of the Factory at the next
//   refresh, and one lineage can hold only one project. So every grant uses its own, fresh lineage: a dedicated sign-in
//   round trip (/api/idp/initiate with purpose engine-grant → IAM → /api/idp/callback), whose tokens are handed to the
//   impersonation and never become a session. The person's session is never touched, so nothing is written back to
//   the session store (server/blocks/sessions.ts).
import type { RawGateway } from "../../functions/_lib/gateway.ts";
import { encryptGrant, grantAad, isGrantKey, type BlocksOsGrant } from "../../functions/_lib/blocksOsGrant.ts";

export type EngineGrantCode =
  /** IAM refused the tokens (expired, revoked or replayed): the person signs in again. */
  | "sign_in_again"
  /** IAM does not know our OIDC client for impersonation (invalid_client): an admin registers it. */
  | "not_registered"
  /** The Blocks OS project is not shared with this person, or does not exist. */
  | "not_shared"
  /** IAM or the Factory data could not be reached, or answered in an unexpected shape: try again later. */
  | "unavailable"
  /** MF_BLOCKS_OS_GRANT_KEY, the IAM address, root key, client id or the service identity is missing. */
  | "not_configured";

export type EngineGrantResult = { ok: true; status: "active" } | { ok: false; code: EngineGrantCode };

/** A fresh root-tenant sign-in of the person (access + refresh token), used once and never kept. */
export interface GrantLineage { accessToken: string; refreshToken: string; userId: string }

export interface EngineGrantDeps {
  /** Developer IAM base, e.g. https://dev-iam.blocksdevelopers.com (VITE_BLOCKS_OIDC_URL or MF_BLOCKS_OS_IAM_URL). */
  oidcBase: string;
  /** Root (platform) tenant key the IAM is called with (BLOCKS_X_BLOCKS_KEY / MF_BLOCKS_OS_ROOT_KEY). */
  rootKey: string;
  /** Our OIDC client id (VITE_BLOCKS_OIDC_CLIENT_ID / MF_BLOCKS_OS_CLIENT_ID). */
  clientId: string;
  /** MF_BLOCKS_OS_GRANT_KEY: 64 hex chars. */
  key: string;
  /** Factory-tenant data with the service identity (writes the Project row). */
  svcRaw: Pick<RawGateway, "update"> | null;
  fetch?: typeof fetch;
  now?: () => number;
  /** One short line per failure (code and HTTP status only, never a token). */
  warn?: (line: string) => void;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Maps an IAM refusal to a plain code (pure; exported for tests). */
export function impersonateFailure(status: number, body: unknown): EngineGrantCode {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const text = `${str(b.error)} ${str(b.error_description)}`.toLowerCase();
  if (/invalid_client|client configuration/.test(text)) return "not_registered";
  if (status === 403 || /invalid_target_tenant|not shared/.test(text)) return "not_shared";
  if (status === 401 || /session_expired|invalid_grant|invalid_user|session changed/.test(text)) return "sign_in_again";
  if (status === 400 && /refresh|token/.test(text)) return "sign_in_again";
  return "unavailable";
}

export function createEngineGrants(d: EngineGrantDeps) {
  const base = d.oidcBase.replace(/\/+$/, "");
  const doFetch = d.fetch ?? globalThis.fetch;
  const now = d.now ?? Date.now;
  const configured = Boolean(base && d.rootKey && d.clientId && isGrantKey(d.key) && d.svcRaw);

  /** Impersonates `lineage` onto the Blocks OS project `tenantId` and stores the sealed grant on Project `projectId`.
   *  The lineage's refresh token is consumed by IAM whatever the outcome once IAM accepted it. */
  async function grant(projectId: string, tenantId: string, lineage: GrantLineage): Promise<EngineGrantResult> {
    if (!configured || !d.svcRaw) return { ok: false, code: "not_configured" };
    if (!projectId || !tenantId || !lineage.accessToken || !lineage.refreshToken || lineage.refreshToken === "oidc-session") {
      return { ok: false, code: "sign_in_again" };
    }
    let res: Response;
    try {
      res = await doFetch(`${base}/api/auth/impersonate`, {
        method: "POST",
        headers: { authorization: `Bearer ${lineage.accessToken}`, "x-blocks-key": d.rootKey, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ targeted_tenant_id: tenantId, refresh_token: lineage.refreshToken, client_id: d.clientId }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      d.warn?.("[engine-grant] IAM unreachable");
      return { ok: false, code: "unavailable" };
    }
    const body = await res.json().catch(() => null) as unknown;
    if (!res.ok || (body && typeof body === "object" && str((body as Record<string, unknown>).error))) {
      const code = res.status >= 500 ? "unavailable" : impersonateFailure(res.status, body);
      d.warn?.(`[engine-grant] impersonation refused (http_${res.status}, ${code})`);
      return { ok: false, code };
    }
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const top = b.data && typeof b.data === "object" ? (b.data as Record<string, unknown>) : b;
    const accessToken = str(top.access_token) || str(top.accessToken);
    const refreshToken = str(top.refresh_token) || str(top.refreshToken);
    if (!accessToken || !refreshToken) {
      // cookie_set: IAM put the tokens into cookies for a browser domain; a server call must not get there.
      d.warn?.(`[engine-grant] impersonation answered without tokens${top.cookie_set === true ? " (cookie mode)" : ""}`);
      return { ok: false, code: "unavailable" };
    }
    const expiresIn = Number(top.expires_in);
    const at = new Date(now()).toISOString();
    const sealed: BlocksOsGrant = {
      refreshToken, accessToken,
      accessExpiresAtMs: now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(expiresIn, 86_400) : 300) * 1000,
      userId: lineage.userId, tenantId, clientId: d.clientId, at,
    };
    try {
      await d.svcRaw.update("Project", projectId, {
        BlocksOsGrantCiphertext: encryptGrant(d.key, grantAad(projectId, tenantId), sealed),
        BlocksOsGrantStatus: "active",
        BlocksOsGrantAt: at,
      });
    } catch {
      d.warn?.("[engine-grant] grant not saved");
      return { ok: false, code: "unavailable" };
    }
    return { ok: true, status: "active" };
  }

  return { configured, grant };
}

export type EngineGrants = ReturnType<typeof createEngineGrants>;
