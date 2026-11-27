# Upload verification diagnosis

## Confirmed cause

The existing verification attachment has a pending `DocFile` row in Blocks Data Gateway and uploaded Azure bytes. Reading the corresponding Storage file through the application's client-credentials service identity returns `isSuccess: false` and `errors.access: forbidden`. A CLI administrator read succeeds and reports `objectAccessLevel: Creator` with an empty `createdBy` value. This establishes a service-identity/private-file access problem, not malformed test bytes.

The metadata listing includes the original presigned upload URL. Its SAS permission is `w`, not `r`; a HEAD request receives HTTP 403. The previous fallback treated failed measurement as size zero and the commit operation consequently rejected valid files.

## Local repair

- Stop on access-denied Storage reads instead of falling back to metadata upload URLs.
- Propagate failed size measurements as retryable unavailability instead of returning zero bytes.
- Preserve private access and the pending Gateway row when verification is unavailable.
- Add regressions for both failure modes in `test/blocksHost/storageAdapter.test.ts`.

Focused upload/Storage tests: 9 passing. Typecheck passes.

## Resolution and live verification

With approval, configured the existing `mf` app directory with a direct `Owner` grant to role **slug** `mf-service` and disabled its inheritance from the module directory. Role policy principal ids must match token role slugs, not IAM role database ids. The shared adapter now requires this isolated root before creating a project directory, and creates Private / Creator files inheriting the service role's access through that root. It refuses a missing/unconfigured root rather than silently creating an unsecured one. No public, Everyone, or Organization grants were added.

The presign → provider PUT → commit flow then succeeded in the actual browser UI in the existing verification project:

- `doc.file.commit` returned HTTP 200, with DocFile `5bb608a7-fdbe-4034-9bb2-3cbcaee5ad65` at `Status: ready`.
- Storage object `d32f15e4-dfdb-4444-a3ea-fa18d2d7653a` was created without a manual per-file grant.
- The file remained visible in Client documents after a full reload; the materials checklist showed one item shared.
- The workspace-authorized `doc.file.url` operation issued a download URL. Browser download returned HTTP 200, 101 bytes, and SHA-256 matching the original verification fixture.
- A direct end-user Storage SDK call did not receive a download URL (the BFF returned 503). This checks that probe only, not a complete multi-workspace isolation test.

The successful harmless attachment is retained in the verification project. No project, tenant or schema was created or changed for this fix.
