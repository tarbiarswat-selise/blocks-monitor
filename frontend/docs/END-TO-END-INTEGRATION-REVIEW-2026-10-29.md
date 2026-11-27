# MADP Factory — identity through project setup: implementation and review

Reviewed: 29 October 2026. This is the **current-state summary**; older checkpoint documents are historical evidence, not current operating instructions.

## 1. Outcome and boundaries

The active development runtime uses **real Blocks IAM, Data Gateway and Storage**, with a same-origin Node backend hosted by Vite. GitHub uses real OAuth and server-side provider calls. It does not silently use the local SQLite adapter.

Confirmed live during this work: embedded sign-in/session use, workspace bootstrap, guided project persistence, separate Blocks tenant provisioning, GitHub OAuth connection, folder/note persistence and cleanup, and browser file upload → ready Gateway record → reload → byte-matched download.

**This is not a claim that every application stage or production deployment is complete.** The real MADP engine is not connected by this work. Two downstream schemas and several fields remain absent live. Admin/public-share hosting and durable multi-instance sessions are not wired into the current Blocks backend. These limitations are detailed below.

### Evidence levels

- **Live verified:** observed against the existing development app/Blocks tenant.
- **Automated:** real application/router code exercised with test doubles; not a live provider mutation.
- **Reviewed:** code path inspected, but no complete live acceptance test performed.
- **Incomplete:** missing runtime wiring, schema or deployment capability.

## 2. Active configuration

| Setting | Current state |
| --- | --- |
| App | `frontend/`, React 18 + TypeScript + Vite |
| Factory platform | `FACTORY_PLATFORM=blocks` |
| Identity mode | `VITE_BLOCKS_AUTH_MODE=embedded` |
| Development origin | `https://dbsaun.slsblx.com:5310` |
| Shared Factory tenant | `D9c1e01c294f04d9e8af59b5caf80ebcb` |
| SDK / CLI baseline | `@seliseblocks/client` 0.2.0 / Blocks CLI 0.11.0 |
| GitHub server configuration | Present; credentials never belong in browser variables |
| Automatic product-tenant provisioning | Enabled in the current local configuration; disabled by default in `.env.example` |
| Local SQLite adapter | Retained for explicit `FACTORY_PLATFORM=local`, tests and historical flow development; not the active cloud data source |

Settings were inspected as configuration flags/presence only. No passwords, tokens, client secrets, encryption keys, cookie values or private configuration files are reproduced here.

## 3. Architecture and trust boundaries

```text
Browser
  sign-in/account actions -> /api/auth -> Blocks IAM SDK
  scoped reads           -> /api/data -> caller-token Blocks Data SDK
  business commands      -> /api/fn/workspace or /api/fn/project
                              -> verified IAM identity
                              -> membership/permission/row-scope checks
                              -> service-token Blocks Data Gateway
  GitHub connect/picker  -> /api/github -> OAuth + GitHub API
  file bytes             -> presigned Azure URL (no Blocks auth headers)

Backend-only
  private Storage access -> mf-service role under isolated mf directory
  GitHub token storage   -> authenticated encryption -> service-only GithubConnection
  product tenant worker -> explicitly configured operator Blocks CLI account
```

Important distinction: application business operations are currently **Node-hosted implementations using Blocks services**, not proof that cloud Logic Functions were deployed. `__MF_FN_HOST__="local"` selects the same-origin transport in embedded mode; it does not mean SQLite is selected.

Relevant wiring: `vite.config.ts`, `server/blocks/plugin.ts`, `host.ts`, `backend.ts`, `src/blocks/client.ts`, `functions/_lib/router.ts`.

## 4. Identity integration

### What changed

1. Inventoried the existing Factory tenant and prepared CLI dry runs for hosted OIDC.
2. Registered the approved public PKCE client/provider and exact HTTPS callback/logout URLs; enabled OIDC. Those records remain available for the optional hosted mode.
3. Added local HTTPS certificates, trusted-host handling and the `/login/callback` implementation.
4. At the user's direction, switched the active experience to the original in-app email/password screen, backed by Blocks IAM through the Node backend.
5. Removed the additional application invitation/Account eligibility gate. **IAM is the identity registry**; workspace memberships authorize application access, not sign-in itself.
6. Kept signup disabled in the inspected onboarding configuration. Workspace owners do not provision IAM users.

### Session/security behavior

- `server/blocks/iam.ts` calls SDK login, refresh, `iam.me`, logout and account-action methods. `me` rejects inactive identities.
- `server/blocks/sessions.ts` stores credential state only in Node memory, indexed by a hash of a random opaque cookie value.
- Cookies are Secure, HttpOnly and SameSite=Lax. The active BFF session cookie is **opaque, not an encrypted token container**.
- Token refresh is coalesced; refresh identity changes end the session. Server restart ends in-memory sessions.
- Auth and business routes enforce host/origin checks, bounded bodies and rate limits. Passwords/tokens are not application log fields.
- MFA/other login extra steps do not count as successful sign-in; a full embedded MFA challenge UX is not verified here.

### Evidence

Historical live sign-in/session reload and authenticated route access were observed. The replacement public-auth smoke check was run during this review in an isolated browser context: sign-in rendering, empty/invalid email validation, zero invalid-login POSTs, password reveal/hide and anonymous dashboard protection all pass. It does not submit real credentials or claim to test MFA, activation-email delivery, expiry or logout across multiple live users.

Key code: `server/blocks/iam.ts`, `sessions.ts`, `server/fnHost/authRoutes.ts`, `src/blocks/session.ts`, `iamResult.ts`, `src/components/signin/`.

## 5. Workspaces, membership and authorization

- Workspace creation writes Workspace and owner Membership records through the Gateway with request-key retry protection and reader restamping.
- `me.bootstrap` accepts invitations using the IAM-verified identity/email and returns the permitted workspace set. The Blocks identity path no longer depends on an Account mirror.
- Workspace owners can invite an **existing IAM identity**; missing users go to the pending-account/access-request flow, not implicit IAM creation.
- Membership role assignment/removal is permission-checked; ReaderIds and audits are maintained.
- Business commands operate as the service identity **after** caller membership/permission checks. Browser Data reads use the caller's token and Gateway policies.
- Cross-workspace/cross-project resource refusals now have dedicated router regression tests. A complete two-person live isolation exercise remains separate from these automated tests.

Evidence: the existing `madp-default` workspace and owner bootstrap were observed live earlier; `test/blocksHost/membershipFlow.test.ts` covers creation idempotency, invitation/acceptance, role changes, removal and outage refusals.

Key code: `functions/workspace/ops/me/bootstrap.ts`, `workspace/create.ts`, `member/*`, `functions/_lib/access.ts`, `scopedGateway.ts`, `acl.ts`, `src/blocks/workspaces/`.

## 6. GitHub integration

### Connection and credentials

- OAuth state is random, expiring and bound to the verified user and backend session; callback state is consumed once.
- Callback is `https://dbsaun.slsblx.com:5310/api/github/callback` in local HTTPS development.
- GitHub tokens stay server-side, encrypted with a 32-byte server-only key and tenant/user-bound authenticated encryption.
- Ciphertext and connection metadata are stored in the service-restricted **GithubConnection** Gateway schema, not SQLite or browser-readable Project fields.
- Status checks validate provider credentials; disconnect removes the stored connection.

### Existing repository path

The backend lists the connected user's repositories and branches. Selection is checked server-side against GitHub using that user's credentials before saving the Project. Current list requests are capped at 100 repositories/branches per provider call; pagination is a review follow-up for larger accounts.

### New repository path

The user changed the requirement from build-time creation to **immediate creation during project submission**:

1. Derive a GitHub-safe slug from the selected project name; the wizard displays it read-only.
2. Require GitHub connection and a repository selection before cloud Project creation.
3. Create a private repository in the connected personal account, initialized with a README.
4. Establish the requested starting branch if the account default differs.
5. Save owner/name/branch/provider/visibility through the existing Project Gateway write only after GitHub succeeds.

A server-generated HMAC marker in the repository description permits same-submission recovery after an ambiguous response. An unrelated name collision is rejected; it is never silently adopted. If GitHub succeeds but a subsequent Gateway write fails, the original submission can be retried; the repository is not automatically deleted.

**Evidence:** live OAuth completed and connected status was read back. Immediate repository creation, requested-branch initialization, collisions, provider failures, concurrent responses and Gateway ordering are covered by automated tests. A new live GitHub repository was not created by these verification steps; do not equate those tests with a complete new-project live provider acceptance test.

Key code: `server/blocks/github.ts`, `githubCrypto.ts`, `githubStore.ts`, `src/blocks/github/`, `src/domain/guidedStart.ts`, `functions/project/ops/projects/create.ts` and `bind.ts`.

## 7. Project creation and setup

### Guided start and persistence

- Existing visual journey retained: product kind → about → goal/users → code/product location → review/create.
- Project creation persists client/project details, goal, users, setup answers/status and repository selection in Project.
- Guided answers also produce a pinned Project brief in DocNote; scratch-pad creation is idempotent.
- Project/brief retry keys recover partial failures without creating a second project or brief.
- Existing-product WebsiteUrl and landing-page add-on/section fields from upstream were preserved during integration.
- The active Project setup has About, Goal & users, Code and Material checklist items. Removed historical must-have/approver wizard flows are not required before analysis.

### Cloud schema changes already applied with approval

Earlier checkpoints record Project creation/setup field reconciliation, five provisioning fields (`BlocksProjectDomain`, `BlocksProvisioningStatus`, `BlocksProvisioningName`, `BlocksProvisioningAt`, `BlocksProvisioningError`), and `DocNote.IsProjectBrief`. A subsequent approved repair added `Project.WebsiteUrl`, `LandingPageAddOn` and `LandingPageSection` after the upstream merge.

The current eight-schema wizard audit passes: Project, DocNote, DocFolder, DocFile, AuditEvent, Operation, EngineJob and ProjectAnswer have all locally declared fields with matching types/array flags. This audit does not verify policies/indexes or every downstream schema.

### Separate product Blocks tenants

Factory users remain in Factory IAM; a product's separate development tenant is created under the operator's explicitly configured CLI account.

- Worker is opt-in through `MF_BLOCKS_PROVISIONING_ENABLED` and `MF_BLOCKS_PROVISIONING_ACCOUNT`.
- Gateway status progresses through pending/creating/ready or needs-reconciliation.
- CLI dry-run precedes create; durable compare-and-set prevents competing workers from resubmitting uncertain attempts.
- The immutable provisioning name includes the MADP Project UUID. Reconciliation does not blindly create again.
- Product tenant references cannot be overwritten by an ordinary setup edit.
- Enabling this worker accepts real cloud provisioning responsibilities, including the operator's approved Blocks terms/exclusive-use consent. It is not a browser IAM privilege or a free test action.

Historical live verification created and linked exactly the approved test tenants. **No new project or tenant was created during this review.**

Key code: `server/blocks/provisioning*.ts`, `src/components/guided/`, `components/setup/`, `components/business/`, `functions/project/ops/projects/`.

## 8. Files, folders and notes

### Final upload path

1. Permission-check the caller and project; validate filename/type/count/size and folder scope.
2. Insert a pending DocFile record with project/workspace visibility metadata.
3. Resolve the project's Storage directory beneath the isolated `mf` app root.
4. Request a Private / Creator presigned upload, inheriting the service-role ACL only through that root; pass type/size/checksum metadata and preserve required headers.
5. Browser PUTs bytes directly to the provider, without Blocks bearer/project headers.
6. `doc.file.commit` reads Storage metadata and actual bytes through the service identity, validates size and file signature, and marks DocFile ready.
7. `doc.file.url` rechecks project access before issuing a short-lived download capability.

### Diagnosis and repairs

- The initial real UI failure was a Gateway operation-journal batch read, before Storage. Failed batch roots can retry through canonical SDK collection reads without bypassing row rules.
- The old adapter dropped access/header options; provider-required upload headers are now preserved.
- Creator-only files created by the service identity did not have a usable creator identity for subsequent reads. Explicit role access proved the actual missing capability.
- Metadata listing returned the **original write-only upload URL**, not a usable read capability. Failed HEAD requests previously looked like zero-byte content and falsely rejected valid files.
- Access-denied file reads no longer fall back to that upload URL. Failed size measurements remain retryable rather than proving invalid bytes.
- With approval, the existing `mf` directory received an Owner grant for **role slug `mf-service`**, and inheritance from the module root was disabled. The role's database id does not match token role claims.
- New files inherit the private application-root role grant; no manual per-file grant is needed. Missing/unconfigured roots fail closed. No Everyone/Public/Organization grants were added.

### Live verified attachment

Existing Project: `4410978d-d69a-4dc8-8f00-fc12bb9e3b39`.

- Fresh actual browser upload of harmless `madp-playwright-upload-verification.txt` succeeded.
- `doc.file.commit`: HTTP 200; DocFile `5bb608a7-fdbe-4034-9bb2-3cbcaee5ad65`, status **ready**, size 101 bytes.
- Storage object: `d32f15e4-dfdb-4444-a3ea-fa18d2d7653a`.
- Full reload retained the file in Client documents; checklist showed Material complete.
- Authorized download returned HTTP 200 and exactly the original SHA-256/101 bytes.
- Attachment is retained as verification evidence; older rejected/pending records are not silently deleted.

### Folder/note behavior

Folder create/rename/move/delete, note create/update/move/delete, stale-note protection, scratch-pad restrictions and subtree delete are implemented through Gateway commands. Earlier live tests created a temporary folder/note, saved title/body, observed reload persistence, then deleted the temporary subtree. New `docResources.test.ts` covers the full CRUD chain, audits, foreign-project ids and cross-workspace refusal using the real router and a test Gateway.

### File picker incident

Manual clicks in the testing-controlled browser queued intercepted file-picker events instead of showing a native dialog. Clearing those events and using a normal browser window avoids that tooling issue. This was separate from Storage authorization. Public smoke checks now run in a separate headless context so they do not take over the user's tab.

## 9. Code-review findings and remaining work

| Priority | Finding | Disposition |
| --- | --- | --- |
| High | Real engine execution is not connected in the active Blocks host; queued agent work must not be described as completed analysis/build/release. | Remains an explicit engine integration task; no engine code changed. |
| High | Current backend routes are Vite `configureServer` middleware. Static `dist` or `vite preview` alone does not host auth, GitHub, commands or the provisioning worker. | Needs a production Node/BFF deployment entry point and operational configuration before release. |
| High | BFF sessions and pending OAuth states are process-local. | Suitable for the single development host; shared/revocable multi-instance session/state storage is required for production. |
| High | Live model still lacks downstream schemas/fields listed below. | Reviewed read-only; no unapproved cloud schema mutations. |
| Medium | Only workspace/project routers are loaded by `server/blocks/backend.ts`; admin functions and public-share routes are not fully mounted in this host. | Do not label those screens/APIs fully integrated. Unknown API routes intentionally fail 503. |
| Medium | Notifications are custom Gateway inbox/outbox rows; external mail delivery and Blocks Notifier real-time integration are not verified by this setup work. | Separate integration/acceptance tests required. |
| Medium | GitHub repository/branch lists stop at 100 entries. | Add provider pagination before promising complete large-account inventory. |
| Medium | Full live MFA, activation/reset mail, expired-session recovery, logout-all and two-user isolation were not exercised in this review. | Existing code/unit coverage is not a substitute for these live acceptance tests. |
| Medium | Presign then failed Gateway update can require orphaned Storage metadata cleanup. | Failure/reconciliation coverage should be expanded; no broad deletion performed. |
| Low | Two ad hoc browser probes could print success despite missing UI/false checks. | Removed; replaced with assertion-based `check:auth-ui` and explicit scope. |
| Low | README/status/environment comments described hosted auth, deferred GitHub creation and superseded Storage behavior. | Corrected and linked to this review; old checkpoints retained as history. |
| Low | Default 5-second test limits fail some local engine/Autofill tests on this machine. | Record both results; bounded-worker run with a 20-second invocation override passes. No assertions/config limits weakened in source. |

### Broader read-only schema inventory

Local definitions: **55**; live definitions: **53**. A broader field-presence comparison found:

- Missing schema: `SetupSuggestion` (setup assistance/suggestion review).
- Missing schema: `RequirementExtra` (later requirements extras).
- `Milestone`: missing `AcceptedAt`, `AcceptedByUserId`.
- `ScopeVersion`: missing `SuccessTargets`, `ScreensReviewedAt`, `ScreensReviewedBy`.
- `Ticket`: missing `DependsOn`.

This broader inventory compared schema/field presence, not complete field types, rules, indexes or provider settings. Approve and dry-run targeted migrations before changing the shared live model. In particular, the passing eight-schema setup audit does **not** mean setup-assistance/engine workflows are ready.

## 10. Verification commands and results

Run from `frontend/` unless stated otherwise:

| Command / check | Result |
| --- | --- |
| `npm run check:blocks-auth` | Live public login options and service Workspace/Membership reads pass; counts only, no credentials printed. |
| `npm run check:wizard-schema` | Live eight-contract field/type/array audit passes. |
| `npm run check:auth-ui` | Five isolated public-browser checks pass; no real login/cloud mutations. |
| `npm run test` | 632 passed, 4 timed out at the default 5-second limit (636 total at that point). |
| Four-file rerun with `--maxWorkers=1` | 33 passed, 2 timeout failures; not treated as a clean default suite. |
| `npm run test -- --maxWorkers=2 --testTimeout=20000` | Final run: **639/639 passed across 63 files**, including the new resource tests. Earlier pre-addition run: 636/636. |
| `npm run test -- test/blocksHost/docResources.test.ts` | Three new CRUD/isolation router tests pass. |
| Prior focused Blocks-host/guided/setup run | 155 passed before this audit's additional tests. |
| TypeScript / production build | Passed again during this review; Vite retains a non-blocking classic-script warning for theme-init-local.js. |
| Actual browser upload/reload/download | Live verified as described above. |

The test suites use test doubles/local fixtures where appropriate; a green unit suite does not establish live cloud engine, mail, release or IAM-admin readiness.

## 11. Cleanup and preservation

Removed `scripts/playwright-probe.mjs` and the unreferenced scratch `scripts/playwright-ui-test.mjs`: duplicated narrow checks and false-green success reporting. Added `scripts/check-auth-ui.mjs` as the reproducible fail-on-error replacement. Corrected current README/status/working guidance and `.env.example` callback comments; retained local-baseline documents with explicit historical labels.

Preserved: all application/engine source, local adapters, seed fixtures, databases, uploaded user files, certificates, private environment files, historical migration inputs, verification evidence and unrelated working-tree changes. Local/engine files are still used by tests and are not disposable merely because the active runtime is Blocks-backed. Ignored caches and browser artifacts were not recursively deleted.

## 12. Operating checklist

1. Use Node 24 and the existing repository dependencies. Do not put service/GitHub secrets in `VITE_*` variables.
2. Configure `.env.local` from `.env.example`, generate/trust the HTTPS certificate with `npm run cert`, and map the approved development hostname locally.
3. Run `npm run dev`; use a normal browser for manual uploads.
4. Run the read-only auth/schema/public-UI checks before treating an environment as aligned.
5. On a different tenant, provision the private app Storage root/role ACL explicitly; never work around missing access with public or organization-wide grants.
6. Keep provisioning disabled unless the operator has explicitly approved account context and cloud terms/provisioning behavior.
7. Retry uncertain project submissions with the original request id; do not create another verification project/tenant to recover a response.
8. Before production, address the High findings and perform the outstanding multi-user/account/engine acceptance tests.

## Related evidence

- `BLOCKS-INTEGRATION.md`: chronological implementation and approved cloud-change ledger.
- `VERIFICATION-2026-10-28.md`: earlier failure observations, not today's final upload status.
- `GITHUB-PROJECT-CREATION-2026-10-29.md`: immediate-repository behavior and recovery.
- `UPLOAD-DIAGNOSIS-2026-10-29.md`: Storage root fix and successful live attachment.
- `../../PROJECT-STATUS.md`: repository summary, linked to this current review.
