# Product identity and Blocks releases

> **Superseded on 05.11.2026:** releases and promotions now run on the official MADP engine (`madp feature` deploys to dev, `madp promote` to stage and production). See [OFFICIAL-MADP-ENGINE.md](OFFICIAL-MADP-ENGINE.md). The release adapter described below was removed.


## Identity contract

The actual product's Blocks OS DEV tenant ID is `Project.BlocksProjectRef`.
Provisioning sets it only from a verified CLI creation/reconciliation result and
marks `BlocksProvisioningStatus` as `ready`. Product builds and releases refuse
pending, missing or malformed identities.

Gateway assigns `Project.ItemId` and does not accept caller-chosen ItemIds.
Existing `ProjectId` foreign keys still reference that immutable Factory record.
They are **not** Blocks tenant IDs and must never be sent as CLI `--project` or
SDK `projectKey`. This change does not rewrite those foreign keys. Replacing
their meaning requires a separate coordinated, backed-up migration of references,
ACLs, request keys, URLs, storage paths and engine folders; do not mass-replace IDs.

Every new real Blocks-worker build commits `blocks-project.json` with the actual
product project ID, its Factory record ID (explicitly named `factoryRecordId`),
and any separately mapped environment IDs. Agent prompts and project context
carry the same mapping. Vite builds use the product tenant as
`import.meta.env.VITE_BLOCKS_PROJECT_KEY`; a build variable selecting an unlisted
tenant fails. The release adapter verifies the identity in the **accepted git
commit**, not just in the working tree. Rebuild older preview-only builds first.

## Engine configuration

Set these on the engine host, not in browser variables:

```dotenv
MF_ENGINE_BUILD=claude
MF_BLOCKS_RELEASE_ENABLED=true
MF_BLOCKS_RELEASE_ACCOUNT=<explicit-authorized-cli-account>
```

The operator must deliberately enable cloud releases and configure that account's
CLI login. A user's release/promote request authorizes the corresponding
target-specific dry-run/apply sequence. No cloud action is performed by merely
installing this code. Provisioning continues to use its independently configured
`MF_BLOCKS_PROVISIONING_ACCOUNT`.

Before enabling:

1. Apply the additive Project/Release schema changes through the Blocks CLI,
   previewing and approving them first, and reload the Factory Data Gateway.
   The field-only migration files are `project-release-environments.json` and
   `release-blocks-identity.json` under `blocks/data/migrations/`.
2. Connect the product's GitHub repository in MADP. Link that same `owner/repo`
   and environment branch to the actual product tenant in Blocks OS. A Factory
   GitHub connection does not itself register a repository in Blocks Release.
3. Configure engine-host GitHub git credentials. The release pushes the accepted
   commit, never force-pushes, never embeds tokens in URLs, and refuses divergence.
4. Existing manually linked projects must have their real tenant verified and
   provisioning marked `ready` by an operator. No new tenant is automatically
   created for a legacy project simply because its release mapping is absent.

## Release behavior

Milestone previews remain on the preview server. Cloud DEV releases, change
releases and promotions on Blocks workers never fall back to that server.
Missing configuration, non-real builds, missing repository linkage and uncertain
submissions fail instead of producing a misleading successful cloud release.

Every CLI call specifies both account and actual target tenant. The adapter:

1. Resolves exactly one registered GitHub repo on the environment branch.
2. Dry-runs `release setup` for an unconfigured repo or `release deploy` for an
   existing namespace, verifying the target before applying.
3. Dry-runs/applies the repo's public `VITE_BLOCKS_PROJECT_KEY` build variable
   without removing its other variables.
4. Pushes only the accepted commit to `dev`, `stg`, or `main`.
5. Submits once, journals the Blocks build ID, waits for `succeeded`, and
   smoke-tests the deployed URL from the target's repository inventory.
6. Records `BlocksProjectId`, `BlocksBuildId`, `SourceCommit` and the real URL on
    the Release row only after those checks pass.

The completed build must expose matching source evidence (`build.commitSha`,
`build.sourceCommit`, or `sourceCommit` in the status document). Missing or
mismatched evidence fails closed with `release.source_unverified`; these response
fields have not yet been confirmed on a live successful Blocks build. Do not
interpret a branch-head check or a dry-run as proof that the accepted commit was
deployed. Platform response compatibility remains a live acceptance prerequisite.

Generated apps include a port-8080 static Docker image, nginx configuration and
a dockerignore that excludes local environment files. The Dockerfile declares
the public project-ID build argument used by Blocks Release.

The durable journal is `<project-engine-folder>/releases/<jobId>.json`, shared
across attempts of the same job; an identifier-only copy is in the attempt's job
folder. A restart resumes a confirmed build. A submission whose response was lost
is held for operator reconciliation rather than automatically submitted again.
Do not delete journals to bypass this guard. Reconcile the remote build first.

## Additional environments

Provisioning creates DEV only. Operators must create/verify other environments
in Blocks OS, then set the server-owned `BlocksStageProjectRef` (actual `stg`
tenant) and `BlocksProductionProjectRef` (actual `prod` tenant). They are not
client-editable setup fields. Rebuild to include these mappings before promoting.
Absent mappings block promotion; DEV is never used as a fallback.

The Python registry path also writes DEV's actual `tenant_id`, passes it on
release commands (including default-environment calls), and refuses cloud deploy
or variable sync without a valid target. Set `MF_BLOCKS_RELEASE_ACCOUNT` for an
explicit operator account on that path too.

## Remaining platform setup

This wiring does not automatically create product business schemas, OIDC clients,
or additional environments. Product-specific agents must use the committed
identity and the appropriate Blocks CLI/SDK surfaces for those operations.
Repository linking remains an operator prerequisite: the current CLI also offers
`git connect`, but it requires an explicit history strategy (including potentially
destructive ones). This worker never chooses such a strategy automatically.
Deployed OIDC
callbacks must be registered separately before hosted-login acceptance testing.
