# Storage/UI verification — 2026-10-28

> Historical failure/review evidence. Uploads and GitHub have advanced since this checkpoint; see [END-TO-END-INTEGRATION-REVIEW-2026-10-29.md](END-TO-END-INTEGRATION-REVIEW-2026-10-29.md) for current status. The ad hoc probes discussed below were subsequently replaced by `scripts/check-auth-ui.mjs`.

## Scope

Reviewed changes after `627dd064`, particularly `deed8351`, plus the untracked `scripts/playwright-ui-test.mjs`. No implementation files or existing user changes were overwritten. GitHub authorization remains deferred. No commits, pushes, deployments, new Projects or new Blocks tenants were performed.

## Findings

1. **Confirmed: the actual upload UI still fails.** In the existing dashboard wizard verification Project, opened **Add files → Choose files** and selected a harmless, authorized 101-byte text attachment, `madp-playwright-upload-verification.txt`. The real `doc.file.presign` request returned HTTP 500 / `internal` (request `d420906d-8a4a-4fb2-b31d-97bb5d6500de`). Both upload lists rendered failure. No presigned upload URL reached the browser, so no provider PUT, commit, or download could be verified. A subsequent caller-scoped Data Gateway read returned zero matching DocFile records. The precise backend cause remains unconfirmed; a direct service-level Storage probe is not evidence that this complete UI path works.
2. **Confirmed and repaired with approval: live Project schema drift blocked the setup page.** `WebsiteUrl`, `LandingPageAddOn`, and `LandingPageSection` existed in the frontend contract but not live Data Gateway. The single-project `/api/data` request returned 503 and the UI showed “This project could not be loaded.” After a reviewed dry-run, the user approved adding only these three String fields. CLI field update and automatic reload succeeded (Gateway version 222). The Project page now loads, and `npm run check:wizard-schema` passes all eight audited contracts. No existing fields, access rules or records were removed.
3. **Potential access regression, not proven by a second-user test:** `functions/_lib/storage.ts:310–318` no longer sends `objectAccessLevel: Creator` / `inheritsParentAccess: false`. The existing access model/comment at the top of this file describes service-owned Storage with access mediated by workspace-authorized functions. Blocks' documented omitted access-level default is legacy allow-all; `Private` concerns the file modifier and must not be assumed to reproduce Creator-only authorization. Verify cross-user/workspace Storage reads before accepting this as secure. Existing docs callers still request Creator-only behavior, but the shared adapter drops those options. No new IAM user was provisioned to test this.
4. **Reliability/testability issue:** `storage.ts:333–344` adds a global `fetch` HEAD without an AbortSignal/timeout and bypasses the adapter's injected `fetchImpl`. A stalled provider can occupy the request until outer deadlines; tests cannot control this path through the existing injection. `fileRecord` also catches every direct-get exception (including auth/outage errors) before trying metadata fallback, potentially obscuring the actual failure.
5. **False-green risk in browser scripts:** `scripts/playwright-probe.mjs:17–25` reports `ok: true` even when expected form elements are absent. Untracked `scripts/playwright-ui-test.mjs:59–60` prints an unconditional success banner and does not fail the process if a recorded boolean is false. The sign-in checks do not test authenticated material upload/download. These scripts were reviewed, not modified.

No existing `*.test.ts(x)` test directly references `createFiles`, so current passing suites do not establish coverage of the changed Storage adapter.

## Checks run

- `npm run typecheck`: passed.
- `npm run build`: passed; Vite build completed in 8.22s. Non-blocking warning about the non-module theme-init script remains.
- Focused Blocks-host/guided/storage/project test selection: 103 passed.
- Full suite: 55 files passed, 5 failed; 607 tests passed, 4 failed, 7 skipped. Failures included SQLite disk-full / ENOSPC in engine fixtures plus deterministic/industry timeouts. No files were deleted or timeouts changed to hide failures.
- Isolated industry suite rerun with one worker: 5 passed, confirming that particular full-run timeout did not reproduce in isolation. Other failing suites were not reclassified as passes.
- Live schema audit: failed before the approved alignment; passed afterward.

## Playwright checks

Used the live HTTPS app and an existing signed-in Factory session for dashboard/setup/material checks. In a separate anonymous browser context, all six checks passed:

1. Empty sign-in validation.
2. Invalid email validation.
3. Password reveal.
4. Password hide.
5. Invalid forms issue no IAM login POST.
6. Anonymous dashboard navigation redirects to sign-in.

The signed-in dashboard loaded three existing Projects. Setup-page loading passed after schema alignment; live upload failed as detailed above. Left the failed attachment visible for diagnosis rather than silently retrying, deleting user work, or substituting a backend-only probe.

## Next verification gate

Trace and fix the real `doc.file.presign` failure, preserve/test workspace-mediated Storage access, add adapter-specific tests for root creation, get/info fallback and bounded HEAD requests, then repeat browser upload → commit → Gateway ready record → download byte comparison. Obtain any necessary cloud-mutation approval before further changes.
