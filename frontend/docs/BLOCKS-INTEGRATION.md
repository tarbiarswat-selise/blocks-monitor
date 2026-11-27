# MADP Factory frontend — Blocks migration handoff

## Purpose and status

This is the local, living implementation guide for replacing the frontend's local platform services with SELISE Blocks OS, starting with end-user OIDC authentication. Keep it current at each implementation checkpoint so another agent can resume without relying on conversation history.

**Current status — 29 October 2026:** the active runtime is embedded Blocks IAM with a same-origin Node backend, caller-scoped Gateway reads, service-backed workspace/project commands, real GitHub OAuth/immediate private repository creation code, and working private Storage uploads. The actual browser upload → ready Gateway record → reload → byte-matched download has passed. Workspace bootstrap is no longer blocked by the old hosted-Function checkpoint.

**Current-state review and acceptance matrix:** [END-TO-END-INTEGRATION-REVIEW-2026-10-29.md](END-TO-END-INTEGRATION-REVIEW-2026-10-29.md). Read it first. It records what is live verified, automated-only, incomplete and production-blocking. The real engine, all downstream schemas, production session hosting and every ancillary service are **not** claimed complete.

The sections below retain the original plan, observations and chronological checkpoints. Old present-tense statements, pending decisions and the final 28 October Storage workaround are historical and superseded where the current review says otherwise. No old checkpoint authorizes re-creating its test project or tenant.

Canonical handoff: `frontend/docs/BLOCKS-INTEGRATION.md`. Update this repository-local document at every implementation checkpoint. The earlier machine-local planning file is a historical starting point, not the current source of implementation status.

## Non-negotiable scope

- Work on `frontend/` and its Blocks platform integration only.
- MADP engine changes, orchestration, execution, engine bridge integration, engine-project registry migration, and engine artifact/progress contracts are OUT OF SCOPE. Address them later in a separate task.
- Do not modify `engine/`, root `MADP/`, or redesign engine-facing behavior.
- Preserve all existing visual design: layout, typography, colors, spacing, illustrations, 3D studio, responsive behavior, themes, navigation, journey screens, and component styling.
- No opportunistic redesigns or component rewrites. Make integration changes beneath existing UI wherever possible.
- Hosted Blocks login is a deliberate navigation to a platform-owned page, not authorization to redesign the application's sign-in page. If an existing password/signup control cannot work unchanged with hosted OIDC, propose the smallest behavior/copy change and obtain approval first.
- Autofill was removed by the owner on 08.11.2026 and must not be added back (product forms and auth forms alike).
- SQLite is not the target frontend platform. The final in-scope frontend runtime must use Blocks-backed services, without silently falling back to local accounts or data.
- Preserve existing local databases and files. Do not delete, reset, import, or migrate their contents without explicit approval.
- Do not migrate or modify engine-owned persistence as part of this task. Identify remaining shared SQLite dependencies honestly; they cannot be reported as removed while an out-of-scope engine module still requires them.

## Verified environment and completed preparation

- Repository: `D:\Work\Selise\selise-madp`.
- Frontend stack: React 18, TypeScript, Vite, Tailwind, TanStack Query, Zustand.
- Node verified: v24.22.1.
- Blocks CLI upgraded with approval to 0.11.0.
- CLI account: `default`, explicitly selected by the user.
- Blocks project: shared `MADP Factory`, environment `dev`.
- Tenant: `D9c1e01c294f04d9e8af59b5caf80ebcb`.
- Project verified through `blocks projects get`; do not substitute another project.
- Assigned application domains returned by the CLI:
  - `https://dbsaun.slsblx.com`
  - `https://dbsaun-epysd.slsblx.com`
- `frontend/blocks.json` pins the chosen tenant.
- `frontend/.env.local` exists, is gitignored, and contains user-supplied server credentials plus the public tenant setting. Never print its values or copy secrets into this guide.
- Credentials were pasted into the conversation: rotate the exposed GitHub and Blocks service secrets before relying on them beyond initial local setup. Rotation is not recorded as completed.
- Frontend was launched at `http://localhost:5310`; Playwright confirmed the landing page loaded. A 401 from `/api/auth/session` was observed while signed out, not a completed real OIDC login.
- Typecheck passed before migration.
- No commits have been made by this work.

## Agent tooling and instructions

- Root `AGENTS.md` contains imported Blocks routing and safety rules.
- `.agents/skills/` contains 24 verified, unmodified Blocks skills.
- Supported agents: OpenCode, Codex, Antigravity CLI; all use the shared instruction/skill paths.
- Anonymous Blocks reporting is opt-in, recorded in `.agents/skills/.blocks-reporting`. Follow its privacy and validation rules; consent does not allow including application data or secrets.
- Provenance is in `.agents/skills/.blocks-skills-source`:
  - Rules `main`: `447bc45a5bc24ada6f616326cd9c19a05b7e1972`.
  - Skills `main`: `d10217910cfd5708ddcfdec5e2b56ad11cd7da0b`.
- Playwright MCP is configured and connection/browser launch verified for OpenCode in root `opencode.json`.
- Playwright uses isolated browser contexts. `.playwright-mcp/` outputs are ignored by root `.gitignore`.
- MCP configuration for Codex and Antigravity has NOT been added or verified; do not imply that shared Blocks skill support configures MCP in every client.
- Read `frontend/CONTEXT.md`, `frontend/CLAUDE.md`, and `frontend/docs/design/STEP-STANDARD.md` before UI-affecting work. Some handover statements about the old repository-root app are stale; verify against current files.

## Verified auth baseline

Read-only checks against the selected tenant returned:

- `blocks auth oidc-clients list`: empty client list, successful response.
- `blocks auth idp list`: empty provider list, successful response.
- `blocks auth config get`: `isOidcEnabled: false`.
- Existing `accountActionBaseUrl`: `https://dbsaun.slsblx.com:5300`; review activation/reset behavior before changing it.
- The CLI has a valid project token pair after selection. CLI sign-in is separate from MADP end-user sign-in.

Recheck live state before implementation because the shared project's configuration can change independently.

## Relevant code and architecture

- `frontend/vite.config.ts`: currently mounts the local backend plugin and serves plain HTTP on port 5310.
- `frontend/server/local/plugin.ts`: mounts both local platform routes and the newer engine/GitHub API middleware. Avoid blindly removing it without mapping shared dependencies.
- `frontend/server/local/runtime.ts`: hardcodes the local origin and local tenant.
- `frontend/server/local/backend.ts`: builds the business-operation routers with local gateway/IAM/storage adapters and starts the local workflow simulation.
- `frontend/src/blocks/config.ts`: public SDK settings; currently API/project settings only.
- `frontend/src/blocks/client.ts`: shared SDK instance; rewrites API calls to `/api/blocks`, strips auth/project headers, and does NOT configure OIDC. Hosted OIDC cannot be added by environment settings alone.
- `frontend/src/blocks/session.ts`: Zustand identity/session lifecycle currently backed by same-origin `/api/auth/*`, not direct hosted OIDC.
- `frontend/src/blocks/http.ts`: existing same-origin auth transport.
- `frontend/src/blocks/account.ts`: activation/password/reset flows using the existing local auth contract.
- `frontend/src/state/identity.ts`: maps session identity into the app's existing state/persona layer. Preserve its user-facing behavior while replacing the identity source.
- `frontend/src/blocks/workspaces/sync.ts`: starts workspace reads and `me.bootstrap` after sign-in. Real OIDC alone does not make these local services cloud-backed.
- `frontend/src/App.tsx`: routes and existing sign-in/signup/account-link screens; no `/login/callback` handler currently wired.
- `frontend/functions/`: existing business operations with validation, permissions, auditing, and idempotency; preserve these invariants during migration.
- `frontend/blocks/data/`: existing local schema/rule/index definitions. Inventory cloud state before publishing anything.
- `frontend/server/local/`: local SQLite platform replacement to retire from the in-scope runtime.
- `frontend/server/api/middleware.ts` and `frontend/server/api/github.ts`: also use `engine.db`. Engine code is deferred; GitHub credential persistence needs an explicit boundary decision before migration to avoid crossing scope.

## Implementation phases and approval gates

### Phase 0 — confirm decisions and baseline design

Pending user decisions:

1. Choose the primary app domain from the two verified project domains. Proposed: `dbsaun.slsblx.com`; not approved yet.
2. Choose initial end-user sign-in method: Blocks-hosted email/password or an explicitly requested social provider. Do not configure Google/Microsoft simply because GitHub OAuth exists.
3. Choose onboarding policy: invite-only recommended initially, but not approved yet. Define who can join a workspace and who may grant roles.
4. Confirm whether existing local data should be migrated, replaced with clean cloud data, or retained only as an archive. Default: retain untouched; do not upload sample data.
5. Clarify GitHub connection-storage migration ownership if it requires changes to shared engine API modules.

Capture pre-change Playwright screenshots and behavior baselines for the existing sign-in page, landing page, core app shell, representative journey screens, and light/dark/mobile layouts. If authentication blocks access, agree on baseline access rather than creating a permissive production auth path.

### Phase 1 — register real end-user OIDC

Read skills:

- `.agents/skills/blocks-bootstrap/SKILL.md`
- `.agents/skills/blocks-bootstrap/flows/existing-app.md`
- `.agents/skills/blocks-bootstrap/flows/oidc-client.md`
- `.agents/skills/blocks-iam-sso-oidc-configuration/SKILL.md`

Steps:

- Recheck clients/providers/config and reuse a suitable client if another teammate has created one.
- Inspect live CLI help before constructing commands.
- Propose a public browser client, PKCE required, scopes matched to the actual app needs, and a linked Blocks identity provider.
- Register exact callback URLs for the approved local HTTPS origin and approved deployed origins. Proposed local path: `/login/callback` on port 5310. Do not register arbitrary extra origins.
- Show dry-run output and obtain explicit approval before client/provider creation or enabling OIDC. These are shared-project security changes.
- Verify public client type, PKCE, usable provider endpoints, and `isOidcEnabled: true` after changes.
- Confirm activation/reset links reach usable hosted IAM pages; do not preserve the old port-5300 setting blindly.
- Never use the service client as the public end-user OIDC client. No client secret belongs in browser configuration.

Acceptance: valid public client + provider + enabled OIDC, with approved callbacks and no credential exposure.

### Phase 2 — local HTTPS without design changes

Read `.agents/skills/blocks-frontend-local-https/SKILL.md` and verify against the current CLI/SDK guidance. This is an existing app, not a new scaffold; do not scaffold over it.

- Configure Vite for the approved project hostname, HTTPS, and strict port 5310.
- Generate a per-machine certificate in an ignored directory; arrange local trust and hosts mapping with the user's knowledge of Windows elevation prompts.
- Do not alter the application's visual styling.
- Use a verified API endpoint compatible with the app's cookie domain. Read endpoints from CLI/platform output rather than inventing them.
- Keep public `VITE_BLOCKS_*` values separate from server-only credentials.
- Reconcile app-origin checks, CSP, file/share links, and GitHub callback origin when changing from localhost. Do not silently break existing integrations or modify engine execution logic to do so.

Acceptance: the approved HTTPS frontend loads with the same design, and the exact callback URI is reachable.

### Phase 3 — replace local auth with hosted OIDC

Read `.agents/skills/blocks-iam-sso-oidc-implementation/SKILL.md` and inspect the installed SDK types/source before changes; upgrade dependencies only if required and approved.

- Keep one shared `createBlocksClient` instance with verified public project/API/OIDC configuration.
- Replace or narrowly route the old `/api/blocks` rewriting so hosted SDK auth reaches Blocks correctly; do not create a raw-HTTP auth workaround.
- Integrate `auth.idp.redirectToProvider()` and `auth.idp.callback()` into the existing design.
- Add an unguarded callback route, safe internal return paths, one-shot callback handling under React Strict Mode, and clear error states using existing visual components.
- Confirm identity via SDK `userInfo()`; do not infer login from localStorage or merely from the callback URL.
- Preserve the existing session/identity contract where practical to limit changes across screens.
- Implement session restoration, expiry recovery, sign-out, cross-tab cache clearing, and protected-route handling against real IAM.
- Remove local walk-in sign-in, arbitrary-password acceptance, and implicit workspace-admin grants from the active auth path.
- Do not manufacture memberships or platform roles from successful OIDC authentication.
- Adapt activation/signup/password reset only according to approved onboarding policy and hosted IAM behavior.
- Keep secrets out of browser bundles, browser storage, logs, screenshots, and committed files.

Acceptance: one real MADP end user signs in through hosted IAM, reload restores a validated session, logout works, and a denied/inactive user cannot bypass access checks.

### Phase 4 — Blocks-backed application bootstrap and data

OIDC is not a complete SQLite migration. Treat sign-in and cloud-backed app bootstrap as separate checkpoints and report partial readiness accurately.

- Inventory existing cloud schemas, policies, roles, indexes, functions, and storage before proposing changes.
- Compare `frontend/blocks/data/` with cloud definitions; avoid overwriting shared data or policies.
- Preserve row visibility, workspace isolation, permission checks, request idempotency, and audit behavior.
- Connect authenticated account/workspace bootstrap to Blocks-backed data/functions so real users can land in the app without local IAM or SQLite membership dependencies.
- Move remaining project intake, BRD/PRD, requirements, scope, and approval records/read-write operations to Blocks incrementally.
- Prefer existing business-operation contracts and frontend query/record mappings over broad UI rewrites.
- New users with no access see an intentional, existing-style onboarding/access state, not an empty crash or automatic admin membership.

Acceptance: authenticated users can use the agreed intake workflows with persisted cloud data; cross-workspace isolation is verified; those paths do not use SQLite.

### Phase 5 — remaining in-scope platform services

- Documents and uploads: Blocks Storage.
- User/account administration: Blocks IAM with approved roles and onboarding policy.
- Business operations: Blocks Functions where suitable, preserving existing authorization and validation.
- Email and notifications: Blocks services.
- GitHub integration: retain secrets server-side; agree on a Blocks-backed secure credential-storage approach without modifying out-of-scope engine behavior. Do not store provider access tokens in browser-readable Data rows.
- Disable the local workflow simulation from the final cloud runtime. Do not replace it with real MADP integration in this scope; agree on honest unavailable/waiting behavior for engine-dependent actions without redesigning screens.
- Remove in-scope local SQLite initialization and runtime wiring only after replacement paths are verified. Preserve old data files; source deletion is not required merely to disable a runtime path.

Acceptance: in-scope frontend services are Blocks-backed; deferred engine capabilities are explicitly documented and do not silently use a local simulation.

### Phase 6 — verification and handoff

- Run TypeScript checks, production build, relevant existing suites, and new auth/integration coverage. Never weaken tests just to make the migration pass.
- Playwright: sign-in, cancellation/failure, callback replay protection, safe redirects, reload, new tab, expiry, logout, direct protected links, and access-denied paths.
- Verify non-admin identity cannot access another workspace or privileged operation.
- Compare screenshots to baseline at desktop and 390px mobile width, in light and dark mode. No intentional visual differences unless separately approved.
- Confirm user creation, membership rules, activation/reset behavior, and account deactivation against real IAM.
- Check no secrets leak into Vite bundles, responses, logs, or git changes.
- Confirm no in-scope code initializes/reads SQLite in the cloud runtime. Document any remaining out-of-scope engine dependency as deferred rather than claiming complete repository-wide SQLite removal.
- Update this guide and the approved repository handoff location with actual changes, commands, test results, non-secret configuration, and remaining work.

## Checkpoint format for every implementation session

Append or update:

- Current phase and completed acceptance checks.
- Exact files changed and why; note any approved UI behavior change.
- Cloud changes applied, approval obtained, and verified non-secret record identifiers.
- Public env variable names and setup requirements; never secret values.
- Commands/tests run and outcomes; distinguish tested behavior from assumptions.
- Current run URL, required certificate/hosts setup, and how to start the app.
- Known blockers, deferred engine dependencies, and the single next action.
- Local data remains preserved unless its disposition was explicitly approved.

## Historical next action (superseded)

Inventory existing cloud Functions and workspace data, then prepare the workspace/bootstrap integration and any required deployment dry runs for approval. Do not fabricate a workspace/membership or grant roles just to dismiss the post-login error. Live logout/expiry and cross-user authorization still require separate checks. Do not create a user, grant membership, enable public signup, or configure social providers without explicit approval.

## Checkpoint — OIDC dry runs prepared (2026-10-28)

- Rechecked the shared MADP Factory dev tenant: no clients/providers; OIDC disabled.
- Read live CLI help for `auth oidc-clients save` and `auth config save`.
- Successfully ran both commands with `--dry-run --json`, using explicit account `default` and the pinned tenant. No cloud mutations performed.
- Proposed client: `MADP Factory Frontend`, public, active, PKCE required, `openid profile`, linked identity provider, automatic redirect.
- Proposed callbacks:
  - `https://dbsaun.slsblx.com:5310/login/callback`
  - `https://dbsaun.slsblx.com/login/callback`
- Proposed post-logout returns:
  - `https://dbsaun.slsblx.com:5310/sign-in`
  - `https://dbsaun.slsblx.com/sign-in`
- CLI-resolved discovery URL: `https://iam.seliseblocks.com/D9c1e01c294f04d9e8af59b5caf80ebcb/.well-known/openid-configuration`. Endpoint population must still be verified after approval and creation.
- Auth-config dry run enables OIDC, changes `accountActionBaseUrl` from the old app port-5300 URL to `https://iam.seliseblocks.com`, and changes `accountActivationPath` to `oidc/activate/`. The existing lockout, password-policy and token-lifetime values are retained in the proposed request.
- Domain/callback proposals require user approval as part of the cloud change confirmation.
- Application code, existing design, engine, and local data unchanged. No new tests run: this checkpoint only inspected configuration and generated dry runs.
- Next: obtain approval, apply these exact changes with `--yes`, safely suppress any returned secrets, verify client/provider/auth config, and record actual non-secret identifiers and results here before frontend HTTPS/auth wiring.

## Checkpoint — approved OIDC applied and frontend wired (2026-10-28)

### Approved and verified cloud changes

- User approved the dry run, then requested completion of the OIDC integration.
- Created `MADP Factory Frontend` as an active public PKCE browser client with the exact callback/post-logout URLs from the dry run.
- Public client ID: `57de3972-756a-4fc7-a9cb-00e443efe58f`.
- Identity provider: `madp-factory-frontend`; item ID `9024c217-b59e-4ff3-a247-1586b595d6c8`.
- Verified `clientType: public`, `tokenEndpointAuthMethod: none`, `requirePkce: true`, `useTokensCookie: true`, and linked provider authorize/token/userinfo/JWKS/issuer fields populated.
- Requested scopes `openid profile`; the platform also added `offline_access` on the client/provider. No service secret is used by the browser.
- Enabled OIDC. Re-read auth config confirms `isOidcEnabled: true`, `accountActionBaseUrl: https://iam.seliseblocks.com`, and `accountActivationPath: oidc/activate/`.
- Creation response was captured and secret fields redacted before display. No secret was written to this guide or the frontend public settings.
- No social provider, user creation, initial-role assignment, or signup-policy change was made. Existing invite-only application UI remains in place.

### Local setup and runtime

- Public OIDC settings added to gitignored `frontend/.env.local` and documented without secrets in `.env.example`.
- Added `frontend/scripts/generate-cert.mjs` and `npm run cert`; existing certificates are never silently overwritten. Generated certificate/private key are ignored under `frontend/.cert/`.
- Windows hosts mapping added after elevation: `127.0.0.1 dbsaun.slsblx.com`.
- Development certificate trusted in the Windows CURRENT USER Root store using `certutil -user -addstore Root`. No private key was printed. Certificate generated with a 90-day lifetime.
- Dev server restarted at `https://dbsaun.slsblx.com:5310`; `npm --prefix frontend run dev` starts it. Plain HTTP is no longer the current app URL.
- `frontend/vite.config.ts` defaults to Blocks mode. The legacy local plugin is dynamically imported only for explicitly selected legacy mode; Blocks mode does not initialize SQLite, local IAM, the workflow simulator, or the old engine/GitHub API middleware.
- `frontend/server/blocks/plugin.ts` provides CSP/security headers, a loopback-to-canonical-host redirect, and explicit 503 responses for unmigrated `/api/*` routes. This is fail-closed, not a completed application API migration.
- CSP now permits the configured Blocks API origin for SDK calls. No wildcard API origins or HTTPS-error bypasses were added.
- Removed the SQLite experimental flag from the standard dev/build scripts; historical reset scripts remain untouched.

### Frontend changes

- `src/blocks/config.ts` / `client.ts`: one SDK instance with public OIDC config; hosted requests go directly through the SDK with cookies, bounded network waits, and sanitized HTTP-status errors. The auth SDK otherwise returns response bodies even for non-2xx statuses, so status preservation is intentional.
- `src/blocks/oidc.ts`: SDK redirect/callback, tab-scoped timestamp/return-path coordination, safe internal return destinations, expired/unsolicited callback rejection, and one exchange across React Strict Mode mounts. IAM owns PKCE/state verification. No tokens are stored by this module.
- `src/blocks/oidcProfile.ts`: conservative mapping of live IAM claims into the existing profile contract, including no implicit admin/workspace access.
- `src/blocks/http.ts` / `session.ts`: preserve existing session/store consumers while using live SDK session/logout/account calls; revalidate on tab visibility and keep cross-tab sign-out/cache clearing. Startup session probing is skipped until callback completion on the callback route.
- `src/pages/LoginCallback.tsx` / `App.tsx`: unguarded callback with the existing auth-card styling; code/state removed from address bar; controlled retry error state; session must be confirmed before navigation.
- `src/components/signin/SignInForm.tsx`: the existing styled sign-in button starts hosted IAM. Email/password entry and auth Autofill no longer collect credentials in the application in hosted mode. Those credentials are entered on Blocks' hosted page.
- `AuthScreen.tsx`: additive content slot for callback progress/errors; existing shell, cinema pane, tab/navigation styling, colors, fonts, and layout classes retained.
- `src/blocks/data/transport.ts`: hosted mode uses the existing SDK GraphQL path rather than the local `/api/data` transport. No schemas were deployed by this work.
- `src/blocks/github/source.ts`: hosted mode no longer silently falls back to a fabricated preview GitHub connection. Its actual backend migration is still pending; no engine code changed.
- `frontend/README.md`: current HTTPS/OIDC instructions added above the clearly marked historical local-store documentation.

### Verification completed

- `npm --prefix frontend run build`: passed, including TypeScript. Existing/non-fatal Vite warning about the classic theme-init script remains; no UI script redesign performed.
- Ran every `test/*/vitest.config.ts` plus the seed config: 530 tests passed across 11 suites, including the first 31 OIDC tests. After adding one trusted-link test, reran the OIDC suite: 32/32 passed. Aggregate covered tests now 531; the non-OIDC suites were unchanged after their passing run.
- New OIDC coverage: live-claim mapping, no automatic privilege grants, safe return paths, initiate failure, HTTP refusal, Strict Mode single exchange, missing/stale attempt, provider error, absent cookie, session status/network distinctions, legacy password-login refusal, SDK logout, and trusted account-link parsing.
- An initial existing-suite regression (SDK trying to derive a browser callback during Node tests) was fixed by attaching browser OIDC defaults only in a browser. Existing tests were not weakened.
- Playwright verified trusted local HTTPS page load and successful navigation through SDK initiate to the real `Blocks IAM` login screen. Authorization URL includes S256 PKCE and the approved callback.
- Playwright verified unauthenticated `/dashboard` returns to `/sign-in`; the removed local password-login endpoint returns 503, not permissive login.
- Playwright verified an error/unsolicited callback renders a controlled retry screen and removes query parameters.
- Sign-in screenshots captured before/after; retained existing auth card/cinema pane/typography/colors. The necessary functional UI difference is removal of the in-app password form in favor of hosted sign-in.
- Mobile 390px light/dark screenshots inspected; measured page width 390px and content width 390px (no horizontal overflow). App sign-in renders zero password inputs.
- Generated screenshots/snapshots are local and ignored in `.playwright-mcp/`.

### Not yet verified / not complete

- No real end-user password was available or requested. Successful callback, reload restoration, live cookie expiry, sign-out, and role behavior require a real user to finish hosted sign-in. Unit mocks do not count as live verification.
- Cloud Function IDs in `src/blocks/function-ids.json` remain null. Workspace bootstrap and write operations are NOT yet cloud-configured and can show the existing not-configured states after successful auth.
- No data schemas/policies, file storage, email/notification configuration, GitHub credential persistence, or project records were migrated as part of OIDC.
- Full signed-in journey screenshots could not be compared without a real session and configured application services. Do not describe this checkpoint as a fully operational factory or completed SQLite-to-Blocks platform migration.
- Engine execution/integration remains out of scope. The old local databases/files were preserved, not deleted or uploaded.
- The supplied GitHub/service secrets still need rotation; this work did not rotate them.
- Nothing committed or pushed.
- Final safety check: supplied server secrets were absent from generated browser assets; `.env.local`, certificate/private key, and Playwright artifacts are gitignored. `git diff --check` passed. No files under `engine/` or root `MADP/` were changed.

## Checkpoint — live signed-in flow rechecked (2026-10-28)

- User requested another flow check after the browser reached `/dashboard`.
- Existing browser showed a real authenticated app shell on the approved HTTPS origin. Network history showed live SDK `GET /iam/v4/auth/me` responses with HTTP 200 and Data Gateway requests with HTTP 200. HTTP 200 alone is not evidence that every application query succeeded; UI/error state was checked separately.
- Reloaded `/dashboard` from the server: the authenticated shell returned without another hosted login prompt. Secure-cookie session restoration is now verified in the live browser.
- Navigated to `/sign-in`: after session restoration the app redirected to `/dashboard`, with no sign-in form remaining visible. The authenticated-login redirect is verified.
- Current visible post-login blocker: `Workspaces aren't available yet (the workspace function isn't configured).` The existing no-workspace screen is shown instead of the main dashboard contents.
- Re-read `src/blocks/function-ids.json`: `workspace`, `admin`, `project`, `delivery`, `collab`, and `engine` IDs are all null. The missing workspace Function prevents `me.bootstrap`/workspace writes; do not misdiagnose it as an OIDC failure or bypass it with SQLite.
- No workspace creation, role assignment, cloud mutation, logout, engine change, or visual design change was performed during this flow check. The user's live session was preserved.
- Earlier notes stating that no user sign-in had completed describe the prior checkpoint only. Current live coverage includes the signed-in landing result, reload restoration, and authenticated sign-in redirect. Live logout, expiry, callback replay/cancellation after a real login, and cross-user isolation still need testing.
- Next action: inspect and connect the Blocks workspace/bootstrap service with existing authorization and idempotency rules; obtain approval for any cloud deployment/configuration changes before applying them.

## Checkpoint — embedded login implementation started

- User approved the combined plan stored at `C:\Users\mrbis\.opencode\plan\madp-next-dev-tasks.md`. Source review/drafts are in the adjacent `madp-design-alignment` and `madp-workspace-review` folders; these are not blindly deployable exports.
- Confirmed via CLI: platform signup, email/password signup and SSO signup are all disabled. No signup-policy mutation was needed.
- Confirmed via CLI: there are zero deployed Logic Functions. Local IDs were not merely stale pointers to an existing workspace deployment.
- Verified SDK public login options and service credential access using `npm run check:blocks-auth`. Probe returns aggregate counts only, never identities/records/credentials. Existing cloud Account/Membership/Workspace data was found and is preserved.
- Verified the live IAM `me` response contains `data.itemId`, `email`, boolean `active`, and `organizationId`; the server adapter maps these actual fields.
- Implementing a local-development SAME-ORIGIN Node BFF that calls real Blocks SDK APIs; it is not a Blocks cloud Function deployment. All persistent app records remain in Blocks. Cloud function hosting and production session hosting require separate approved deployment decisions.
- Session implementation uses random opaque Secure/HttpOnly/SameSite=Lax cookies, with credential state only in Node process memory. No SQLite, passwords at rest, or browser token storage. Restarting the dev server ends BFF sessions. Multi-instance production deployment needs shared revocable sessions before release.
- `VITE_BLOCKS_AUTH_MODE=embedded` now selects the original styled email/password form; public OIDC records are retained, not deleted. Real auth form credential Autofill is suppressed, while product-form Autofill is preserved.
- New protected server adapter checks live IAM identity and existing invitation/membership eligibility before granting an app session; no automatic account/workspace creation or role assignment. Existing explicit super-admin assignment is an administrative bootstrap exception, not a public bypass. **(Superseded by the next checkpoint: the eligibility layer was removed by user decision.)**
- Workspace router is being connected through the existing Node Host A contract using real SDK/service adapters, not the local SQLite adapters. Missing project/intake services remain explicitly unavailable until their approved schema/service phases are finished.
- No workspace, owner, membership, domain allow-list, cloud schema, cloud function or engine changes have been applied in this checkpoint. The first workspace name/owner and broader domain policy remain unchosen.
- Typecheck passes. New server-side regression suites are in place and passing (18 tests: invite-only eligibility, opaque BFF session store, embedded SDK IAM adapter); live browser sign-in verification is still pending, so embedded login must not yet be labeled verified end to end.

## Checkpoint — Pivot: Blocks IAM is the user store (2026-10-28)

- User decision after seeing a real `401 login_failed not-invited`: Blocks auth IS the user registry. One project carries its own IAM users; sign-in is the SDK's email/password `auth.login`. No app-level user mirror, no second eligibility system, no `Account` identity mirror at login, no invitation-gated sign-in.
- The 401 itself proved Blocks embedded login works: credentials were accepted by IAM and the rejection came from the now-removed app gate. The gate never reached the user's record of intent (invite-only is enforced by IAM user creation/activation, done by an administrator — not by app data).
- Structural changes made this checkpoint:
  - `server/blocks/iam.ts`: identity comes ONLY from live `iam.me()`; `me()` refuses only inactive IAM identities (401). No Data Gateway involvement.
  - `server/blocks/host.ts`: gateway/service-token construction removed from the auth path; per-request identity recheck retained.
  - Deleted `server/blocks/access.ts` and `test/blocksHost/access.test.ts` entirely; "not-invited" reason removed from `src/blocks/iamResult.ts` / `session.ts` / `authRoutes.ts`.
  - `npm run scripts/check-blocks-access.mjs` diagnostic deleted with its premise.
- Membership/Workspace schemas RETAIN their prior job — recording which workspace a user holds a role in — but must never gate identity or sign-in. They gate workspace-access inside ops (`functions/_lib/access.ts`), which is separate code from the removed file of the same name.
- Verification this checkpoint: typecheck clean; blocksHost suites 10/10 after rewrite (login payload shape, no signup calls, extra-step never counts as success, active IAM user passes `me()` with zero Data Gateway calls, inactive IAM identity → 401). Full-suite timeouts seen once while running 53 vitest workers + the dev server (engine/delivery/scope/seed/industry 5s determinism tests) proved to be load flake: all five passed when re-run quieter; no repo test config was changed.
- Dev server restarted (required for middleware changes) and `https://dbsaun.slsblx.com:5310/sign-in` verified live via Playwright: original design intact, signed-out `/api/auth/session` probes 401 as designed.
- Still to verify end to end: a real sign-in with an activated IAM user of THIS project. `me.bootstrap` still creates the `Account` mirror and accepts invitation rows on first permitted sign-in — under the new direction that mirror and the invitation-acceptance path are candidates for removal/rework; do NOT re-gate login on them, and treat their removal as the next approved step (scope: `functions/workspace/ops/me/bootstrap.ts`, `member/*`, plus their tests).
- Decisions still pending: whether every activated IAM user may create workspaces, first-workspace naming, and where invitations live if/when re-introduced (proposed: administrator creates the IAM user via IAM, then only the Membership row records the workspace grant).

## Checkpoint — IAM-backed workspace membership implementation (2026-10-28)

- User approved workspace creation and collaboration flows, then clarified that workspace owners may invite existing IAM users only; workspace owners must never create IAM users. Missing users and IAM `403` checks route to the existing pending-account/access-request path. IAM outages return unavailable without creating membership rows.
- Blocks host now explicitly opts workspace dispatches into caller-token IAM. The workspace router exposes only `iam.users.exists` to that function; IAM mutations and user listing remain unavailable there. The local SQLite host keeps the previous Account-backed path.
- `member.invite` checks IAM by verified email in Blocks mode, records an existing IAM `userId` on invited memberships, and does not provision users or use Account mirrors for the lookup. Blocks-mode access-request notifications omit email delivery; platform admins remain responsible for IAM provisioning outside the workspace-owner flow.
- `me.bootstrap` no longer reads/writes the Account mirror in Blocks mode. It still accepts pending memberships by the verified IAM email, stamps `UserId`, resolves the invitation, restamps workspace readers, and audits. In Blocks mode active status is enforced by the per-request `iam.me()` check; deactivated Account rows are not used in restamps.
- Display name is carried from verified IAM context for audit/notification actor names. `me.passwordChanged` is a no-op in Blocks mode because that legacy temporary-password flag is not an IAM identity store.
- Added `test/blocksHost/membershipFlow.test.ts` for workspace-create idempotency/owner membership, existing-user invite/acceptance, role change, member removal/restamp, missing-user and 403 access-request routing, and outage fail-closed behavior. `npm run typecheck` passes; targeted Blocks host tests pass (15/15).
- Removed the active workspace member-name query against the `Account` schema; names now use the verified caller profile or Membership's invite-time copy, with email-prefix fallback. Updated the access-request notification copy to direct platform admins to Blocks IAM.
- Full suite attempted: 549 passed, 5 engine/autofill tests failed due to `ENOSPC` / SQLite disk-full and resulting timeouts. No test configuration was changed and no temp data was deleted. Re-run after available disk space is restored.
- Live invite/activation and workspace isolation are not yet verified. No IAM user was created, no cloud workspace was created, and no deployment was performed.
- Dev server restarted at `https://dbsaun.slsblx.com:5310`; the landing page and original `/sign-in` screen load. The browser is signed out, so cloud mutations cannot be performed as the user's owner identity until they sign in themselves and provide a workspace name plus an existing IAM invitee (or explicitly authorize provisioning the previously nominated test account).
- `npm run build` reached Vite/Rolldown but failed with a Rolldown worker out-of-memory panic while the dev server was running. Typecheck remains clean; retry a build with more available memory after closing the dev server if needed.
- Live action (2026-10-28): the signed-in owner submitted `madp-default` once through the existing `/dashboard` create-workspace form. `workspace.create` returned success; a subsequent `me.bootstrap` read from the Blocks Gateway returned `madp-default` as active with the caller's owner membership, and a separate caller-token Data Gateway read returned that active Membership. Do not submit another create.
- Follow-up issue observed and partially resolved: the dashboard's batched browser data read includes Project queries that fail against known cloud/local Project schema deltas. The BFF now isolates reads after a global GraphQL/client schema error. After re-sign-in, the workspace switcher and dashboard header show `madp-default`; Data Gateway reads independently return the Workspace and active owner Membership. Project reads still fail and the dashboard's project-dependent panel reports an error; Project schema reconciliation remains out of scope.

## Checkpoint — Project creation and OS provisioning capability (2026-10-28)

- The user approved the 16 missing live Project fields; the mutation and automatic Gateway reload succeeded. Dashboard Project reads subsequently succeeded.
- Embedded Blocks hosting now loads both workspace and project function routers. Project lane bindings accept the verified IAM caller without requiring an Account mirror; membership/permission enforcement remains intact.
- Created exactly one project through the existing `/new` form: `MADP Live Verification - Greenfield`, Project `887d4e76-ffcb-42e5-80ad-f90f77f8d266`, Workspace `64f21bfa-ec00-48c2-9556-caed33b2d01b`. The request returned 200 and the app opened its Business/setup page. Do not create it again.
- Setup is not fully verified: the subsequent `project.setup.agent.wake` request returned internal error. Engine execution remains outside the current integration scope.
- The user explicitly requested one new Blocks OS tenant per MADP project and consented to the Blocks terms for provisioning the verification tenant. After CLI dry-run, CLI 0.11.0 created and verified tenant `D177a8535d9e94f9d8909569ff6c98b0f`, group `177a8535d9e94f9d8909569ff6c98b0f`, development domain `https://ddjhdj.slsblx.com`. Selection was not changed. **This tenant is NOT linked to the MADP record yet. Reuse it; do not provision another.**
- An attempt to save that tenant reference using existing `project.setup` returned 401 after the development server restart invalidated the in-memory session. Sign in again before completing the linkage and re-reading it from the Gateway.
- Installed SDK 0.2.0 and published SDK 0.3.0 have no typed Blocks OS project create/list API. Published README explicitly lists project create/list/use as excluded control-plane operations belonging to the CLI. Checked published 0.3.0 client typings and README; no dependency upgrade was performed.
- Automatic provisioning is **not implemented**. It needs a trusted backend/control-plane integration with explicitly authorized OS account credentials (not a tenant IAM token or silently borrowed developer CLI session), durable idempotency/recovery, and Gateway-stored tenant/domain/provisioning metadata. The browser SDK alone cannot provide this.
- GitHub integration is **not connected/verified in Blocks mode**. The existing GitHub backend uses SQLite `engine.db` and client-supplied identity/OAuth state; it must not simply be mounted into the authenticated Blocks host. Keep wizard/repository UI, replace backend identity binding and credential persistence securely, and verify real repository access. Do not store GitHub access tokens in browser-readable Project fields.
- Added `test/blocksHost/projectCreation.test.ts` covering verified IAM creation despite an inactive legacy Account row, no Account reads, repository/Blocks reference preservation, and refusal of an outsider. Typecheck passes; Blocks host plus guided create suites pass (32 tests). Full build/suite not rerun.
- Under the existing reporting opt-in, filed anonymous control-plane provisioning documentation/server-SDK suggestion `dba7f4de-2c8f-4ac3-870a-79dd804e3743`. No app code, identifying data or credentials were included.
- No commits, pushes, or deployments performed. Collaboration remains deferred.

## Checkpoint — Main-account CLI provisioning implemented and verified (2026-10-28)

- User clarified that Factory users stay in the existing Factory IAM tenant; each product tenant must be provisioned under the operator's main OS account. Reviewed `authentication-demo/app/server/projects.mjs` in the supplied reference. Reused its authentication/control-plane separation, not its demo JSON storage or interpolated shell commands. No files outside `frontend/` were changed for this implementation.
- User approved five new live Project String fields after CLI dry-run: `BlocksProjectDomain`, `BlocksProvisioningStatus`, `BlocksProvisioningName`, `BlocksProvisioningAt`, `BlocksProvisioningError`. They were applied to the Factory tenant and automatically reloaded successfully (Gateway version 217). Migration input: `blocks/data/migrations/project-provisioning-fields.json`; local schema updated too. Existing row-security policies remain unchanged: only the service identity writes Project rows.
- Backend modules: `server/blocks/provisioningCli.ts` invokes only fixed CLI commands under an explicit operator-selected account; `provisioningStore.ts` reads/writes through the Blocks SDK and uses atomic GraphQL conditional updates; `provisioning.ts` serializes work, claims pending rows, runs dry-run before create, saves verified tenant/domain, and reconciles uncertain attempts without ever blindly resubmitting creation. No local application database or JSON registry is used.
- `server/blocks/plugin.ts` starts the worker in the embedded Blocks host when `MF_BLOCKS_PROVISIONING_ENABLED=true`; the operator selects `MF_BLOCKS_PROVISIONING_ACCOUNT=default`. Both are server-only settings. The local ignored `.env.local` was enabled with user approval; `.env.example` stays disabled by default. Account credentials stay in the CLI's protected store and are neither read by app code nor exposed to Factory users. The operator's standing approval covers the Blocks terms/exclusive-use accepted by CLI create.
- IAM-backed `project.create` stamps `BlocksProvisioningStatus=pending` and ignores user-supplied tenant references. `project.setup` cannot clear/replace the automatic tenant link. Local-mode behavior remains unchanged. Workspace membership and `project.create` permission remain enforced by the existing router. Browser Project reads include the safe domain/status/error metadata and refresh while pending/creating; no wizard layout or journey change was made.
- Creation is asynchronous: MADP creation succeeds with a durable pending row, then the worker attaches the separate OS tenant. Startup/30-second scans recover pending work. A creation that times out or whose output/save cannot be confirmed is reconciled by its immutable OS name (including the MADP Project UUID), never automatically re-created. Recent creating attempts are left alone across hosts; stale attempts are reconciled. Ambiguous matches fail closed. Shared projects from other accounts are never adopted.
- `scripts/reconcile-blocks-project.mjs` is an operator-only recovery/attachment tool. Default is dry-run; `--apply` uses SDK compare-and-set and verifies a fresh Gateway read. It does not create tenants. With approval, it attached the existing verification Project `887d4e76-ffcb-42e5-80ad-f90f77f8d266` to the already-created tenant `D177a8535d9e94f9d8909569ff6c98b0f`, domain `https://ddjhdj.slsblx.com`, status `ready`. This resolves the previous unsigned-session attachment blocker.
- User signed in again and explicitly approved one additional live test. Submitted `MADP Automatic Provisioning Verification` through `/new`, which returned 200 and opened its Business step. MADP Project: `c1b0ffd7-de56-41c5-ab2a-4f7beb7c5dba`, Workspace: `64f21bfa-ec00-48c2-9556-caed33b2d01b`. The backend alone provisioned tenant `Dd4cbb929d4e1495f9252227d851132e9`, domain `https://dbyjdq.slsblx.com`; a signed-in browser Gateway read returned the saved reference/domain/ready status and empty error. Independent `blocks projects list --account default --json` confirmed exactly one matching development project. No manual CLI create or attachment was used for this new test. Do not create either test again.
- Focused validation: typecheck passes; Blocks host + guided suites pass (82 tests, including setup-reference preservation). Tests cover two competing workers, idempotent repeated wakeups, dry-run failure, uncertain creation, failed linkage save/restart recovery, no bulk provisioning of historical rows, shell metacharacter rejection, and exclusion of shared projects. Full suite/build not rerun due prior resource issues.
- Remaining: GitHub backend migration/real OAuth and repository creation are still not complete in Blocks mode. Setup material/agent calls still show pre-existing service/schema errors; engine work remains out of scope. This checkpoint verifies automatic OS tenant provisioning, not completion of GitHub or analysis. The provisioner runs in the current Vite embedded backend; a production backend must host the same worker and CLI account context (static assets alone cannot provision).
- No commits, pushes, or deployments performed.

## Checkpoint — Actual dashboard modal wizard completed (2026-10-28)

- User requested the dashboard **New project** modal specifically, rather than `/new`. Completed its five screens manually: Something new → About → Goal/users → Where code lives → Review/Create. Name: `MADP Dashboard Wizard Verification`. GitHub status/connect returned 503; the user explicitly selected **Finish; connect GitHub later**. No repository was created or represented as connected.
- Initial create request `e2429b91-3b04-4a74-b238-76612d6e404e` inserted the Project but failed inserting its guided brief. Before retrying, a caller-scoped Gateway read confirmed the saved Project and ready tenant, so no new request id or second Project was submitted.
- Audited local-versus-live field names/types/array shapes for Project, DocNote, DocFolder, DocFile, AuditEvent, Operation, EngineJob and ProjectAnswer. Only `DocNote.IsProjectBrief` was missing. After dry-run and the user's direction to align/make the wizard work, added that Boolean using `blocks/data/migrations/docnote-project-brief-field.json`; automatic reload succeeded (version 218). No existing fields, rules, or data were removed.
- Retried **Create my project** with the same request id. It returned 200, reused Project `4410978d-d69a-4dc8-8f00-fc12bb9e3b39` in Workspace `64f21bfa-ec00-48c2-9556-caed33b2d01b`, created its brief, closed the modal, and opened `/p/4410978d-d69a-4dc8-8f00-fc12bb9e3b39/business`. The subsequent setup wake returned 200 with `queued:false`; analysis was not started.
- Fresh signed-in Gateway reads verified exactly one matching Project and exactly one linked `IsProjectBrief=true` note (`1acbe00f-6b30-4201-9f44-9f7e965d20be`). Name, goal, target users, description/full wizard answers in SetupAnswers, draft status, RepoMode=new, and ready tenant linkage persisted. Draft/connect-later is intentional; a repository has not yet been selected/created.
- Automatically attached tenant `D8aa71f9f80b14c7193784d956ce3064c`, development domain `https://dqkvap.slsblx.com`. Main-account CLI inventory independently confirmed exactly one such tenant. Do not recreate this wizard test project.
- Reloaded the setup URL; the document tree and pinned Project brief loaded successfully and visibly rendered the description, goal and users. Left the browser on this real project page. Material upload/analysis execution were not triggered.
- Added read-only `npm run check:wizard-schema` (explicit account/project overrides supported). It reports missing schemas/fields and type/array mismatches for the eight creation/immediate-landing contracts. Live audit passes with no differences. This deliberately does not claim downstream engine or GitHub compatibility: `SetupSuggestion` is still absent live and belongs to a later analysis/setup-assistance checkpoint.
- Added a router regression proving retry of the same guided submission after a brief-write failure preserves one Project and one correctly linked brief. Typecheck passes; Blocks-host/guided suites pass (83 tests). Full production build/suite not rerun. No commits, pushes or deployments.

## Checkpoint — Upstream rebase, conflict resolution, and push completed (2026-10-28)

- Rebased the local working branch `feat/madp-factory` onto remote `origin/feat/madp-factory` (commit `fa55290c`, which introduced brownfield `WebsiteUrl`, Understanding landing-page sections, and Scope per-item feedback).
- Resolved overlapping merge conflicts in three files without losing functionality:
  - `frontend/functions/project/ops/projects/edit.ts`: Preserved both the `WebsiteUrl` clearing logic for non-existing products and repository verification via `ports.verifyRepository`.
  - `frontend/functions/project/ops/projects/setup.ts`: Preserved both `WebsiteUrl` clearing logic and the protection ensuring automatic tenant references (`blocksProjectRef`) are not detached by wizard updates.
  - `frontend/src/blocks/projects/records.ts`: Combined the upstream `WebsiteUrl`, `LandingPageAddOn`, and `LandingPageSection` fields with the automated provisioning metadata fields (`BlocksProjectDomain`, `BlocksProvisioningStatus`, `BlocksProvisioningError`) in `PROJECT_FIELDS`.
- Validation:
  - Typecheck (`npm run typecheck`) passed with 0 errors.
  - Production build (`npm run build`) completed cleanly in 7.59s.
  - Focused suites for Blocks hosting, IAM, automated provisioning, and website handling passed (52/52 tests).
- Published to origin: commit `627dd064` successfully pushed to `origin/feat/madp-factory`.

## Checkpoint — Blocks Storage Material Uploads & Playwright Verification (2026-10-28)

- **Realtime Browser Verification via Playwright**:
  - Launched Playwright with system Edge (`msedge`) against `https://dbsaun.slsblx.com:5310/sign-in`.
  - Confirmed the page loads with title `MADP Factory · Autonomous software factory` and renders the embedded email/password form with complete styling.
  - Verification screenshot captured and saved at `frontend/.playwright-mcp/realtime-signin.png`.
- **Blocks Storage Directory Structure**:
  - Implemented root directory fallback in `functions/_lib/storage.ts`: when creating a tree root without a parent directory, the service uses `/data/v4/directory/create-root-directory`. Root directory `mf` (`45626144-8359-4152-8b77-af97edc91271`) is active.
  - Project directory paths resolve race-safely as `mf/<workspaceId>/<projectId>` (e.g. `80dc0c76-a3a8-448d-ae1b-ffdc4a988428` for verification project `4410978d-d69a-4dc8-8f00-fc12bb9e3b39`).
- **Blocks Storage Service & Presign Adapter Alignment**:
  - Updated `storage.ts` `fileRecord` to pass `{ configurationName: "Default" }` and fall back to `client.data.files.info({ filter: { fileIds: [fileId] } })` when direct read permissions differ.
  - In `presignUpload`, passed `configurationName: "Default"`, `accessModifier: "Private"` and omitted restrictive `objectAccessLevel: "Creator"` so the project service identity and project members retain full read/write access.
  - In `info(fileId)`, added HEAD probe against the SAS URL when metadata reports unpopulated `sizeInBytes`, accurately retrieving the true `content-length` and `content-type`.
- **End-to-End Material Upload Verification**:
  - Tested complete upload pipeline on project `4410978d-d69a-4dc8-8f00-fc12bb9e3b39`:
    1. Presigned upload URL generated from Blocks Storage.
    2. Uploaded raw bytes directly to Azure Blob storage via `client.data.files.uploadToUrl` with `x-ms-blob-type: BlockBlob`.
    3. Verified file metadata and first 64 head bytes from Storage.
    4. Verified `DocFile` record in Data Gateway with status `ready`.
    5. Retrieved read download URL (`sp=r`) from `filesService.downloadUrl` and confirmed byte-for-byte content matching on download.
- **Verification Metrics**:
  - `npm --prefix frontend run typecheck`: 0 errors.
  - All existing frontend design, 3D office, and wizard UI components preserved completely.

## Checkpoint — GitHub, private uploads and comprehensive review (2026-10-29)

- GitHub OAuth completed live. Connection credentials are encrypted server-side in the service-only GithubConnection schema. New private repositories are created during project submission, named from the project name, before Gateway Project persistence; existing selections are server-verified. Creation/collision/recovery behavior is covered by provider test doubles, not a claimed new live repository mutation.
- After the upstream merge, approved Project fields WebsiteUrl, LandingPageAddOn and LandingPageSection were applied. The current eight-schema setup audit passes.
- The original upload UI failure was traced through Gateway batching and Storage authorization. Metadata upload URLs were write-only and must not be used as download fallbacks. The private app-root service-role ACL and restricted inheritance now enable automatic verification without manual per-file grants.
- Approved Storage root boundary: directory `c56502aa-463e-4d25-821e-796ae638395b`, direct Owner grant for role slug `mf-service`, inheritance from module disabled. New Private/Creator files inherit that application-root role access. No Public/Everyone/Organization grants were added.
- Fresh browser UI upload produced ready DocFile `5bb608a7-fdbe-4034-9bb2-3cbcaee5ad65`, survived reload, and downloaded 101 bytes matching the original SHA-256. The existing verification Project/Workspace were reused; no new tenant was needed.
- The browser-testing connection intercepted native file-picker dialogs during manual clicks; normal browser use/drag-and-drop avoids that tooling issue. Replaced two ad hoc false-green browser probes with an assertion-based isolated `npm run check:auth-ui`.
- Added resource CRUD/cross-project/cross-workspace router regressions. Re-ran live read-only IAM/service and eight-schema checks; both pass. Broader inventory found missing SetupSuggestion/RequirementExtra schemas and additional downstream fields; no schema changes were applied during the review.
- Comprehensive findings, exact test invocations, cleanup decisions, architecture, ownership boundaries, recovery and production gaps are recorded in the linked review. Historical/local data, engine source and unrelated changes were preserved. No commit, push or deployment was performed during this checkpoint.
