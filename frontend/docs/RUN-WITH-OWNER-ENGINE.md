# Run the app locally against the owner's engine

For the current native Figma screen-design workflow, see `docs/FIGMA-SCREEN-DESIGN.md`.
For agent-friendly cloud setup and migration, see `docs/FIGMA-WORKER-CLOUD.md`.
The older Factory HTML and Make import sections below are legacy workflows, not
the setup instructions for the native Figma screen designer.

You can run this branch on your own machine (or deploy it anywhere) in Blocks mode. The app then works on the
shared Factory DEV tenant. You need only Node and a browser. You do not need Claude, the MADP engine or VS Code.

## How the work is split

- **The web app** is this Vite server, on your machine or anywhere else. It signs people in, runs the business rules
  (`functions/**`), and reads and writes rows in the Blocks Data Gateway and files in Blocks Storage.
  - It never runs Claude, an AI runner, the engine's writers, builds, git or the Blocks CLI.
  - Everything people ask for becomes an `EngineJob` row: reading a shared file (`file.extract`), the analysis, the
    designs, the board, builds, previews and replies.
- **The MADP engine** runs only on the owner's machine, in its own isolated environment. It picks up the queued jobs of
  every project of every user on the tenant, runs them, and writes the results back to Blocks.
  - It also keeps a folder per project on the owner's machine.
  - It creates the Blocks projects for new Factory projects.
- **Shared files** are read by the engine. When an upload is committed, a `file.extract` job is queued.
  - The page shows "Waiting to be read", then "Reading…", until the engine is done.
  - What the engine found is stored in the project's Storage folder. The brief on every server is built from it.
  - Decisions on the brief are `ProjectAnswer` rows. Every server and the engine therefore see the same decisions.
- **Previews** are served by the owner's machine for now. Later each app gets its own preview on Blocks.
  - Preview and release links point to the owner's machine, so they open only there for now. On your machine
    the build, the board and every other step work; only the built app itself opens on the owner's machine.
  - The "What MADP produced" page reads the project folders on the engine host, so it shows its outputs on the
    owner's machine and says they are unavailable elsewhere.

## Set up

1. Install Node 24. In `frontend/`, run `npm ci` using the committed lock file.
2. Copy `frontend/.env.example` to `frontend/.env.local`.
3. Ask the owner for these values and fill them in:
   - `FACTORY_PLATFORM`
   - `VITE_BLOCKS_AUTH_MODE`
   - `VITE_BLOCKS_API_URL`
   - `VITE_BLOCKS_PROJECT_KEY`
   - `VITE_BLOCKS_OIDC_*`
   - `MF_BLOCKS_TENANT`
   - `MF_SVC_CLIENT_ID` and `MF_SVC_CLIENT_SECRET` (these are secret: keep them private)
   - for repositories, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `MF_GITHUB_TOKEN_KEY`
4. Leave everything under "Engine host only" empty. Above all, keep `MF_BLOCKS_PROVISIONING_ENABLED` unset or `false`.
5. Choose a host name and port: `VITE_BLOCKS_DEV_HOST` and `VITE_BLOCKS_DEV_PORT`.
   - The host name must resolve to `127.0.0.1`. Ask the owner which host names the tenant accepts for sign-in.
   - On the owner's machine, port 5310 is taken. Any other free port works.
6. Run `npm --prefix frontend run cert` once (local HTTPS), then `npm --prefix frontend run dev`.
   - Make sure no `claude` is needed: the app never calls it. If `MADP_CLAUDE_BIN` or any `MF_ENGINE_*` value is set
     in your shell, unset it.
7. Open `https://<host>:<port>` and sign in with your Factory account.

## Check that work reaches the engine

- **Health:** `curl -k https://<host>:<port>/api/health` answers `{"ok":true,...}`.
- **Jobs:** every step shows its job's state: "Waiting to start", "In progress", "Done" or "Failed".
  - A job that stays queued for more than about 45 seconds shows "Waiting for the engine". The owner's engine is then
    offline. Nothing is lost: the job starts as soon as the engine is back.
- **Shared files:** on the Project understanding step, each file shows "Waiting to be read", "Reading…", "Read" or
  "Couldn't read it". "Read it" or "Read again" queues a new reading.
- **On the tenant:** the job rows are `EngineJob` rows (Kind, Status, Progress, Message, ClaimedBy, FinishedAt). The
  owner's engine log shows `picked up N s after it was queued` and `done in N s` for each job.

## What not to do

- Do not start `npm run engine:blocks` on your machine. The engine runs only on the owner's machine.
  - It needs Claude, the engine folders and the service identity's write access.
  - Two engines on one tenant split the project folders between two machines.
- Do not change the Blocks schemas from your machine. Schema changes go through the owner (dry run and approval).
- Local mode (`FACTORY_PLATFORM=local`) is for tests and offline work only. It has its own SQLite store and runs the
  same engine writers in-process.

## Explicit local planner setup

When the project owner chooses to run the planner on this machine instead, use the scoped launcher:

```bash
npm --prefix frontend run engine:local -- <projectId>
```

This runs the **same** Blocks worker implementation, not a separate Figma service. By default it is
paused/read-only and polls at most every 30 seconds. Its operator-owned scope permits only that
project's `design.generate` jobs; the driver also checks scope after project snapshots are loaded.
It never claims jobs, enforces job timeouts, or provisions tenants in this mode. Provisioning is also
disabled for scoped workers when active, regardless of an inherited provisioning environment flag.

State is private and gitignored under `frontend/data/local-planner/`: `profile.json` keeps the project
and a fixed first-start cutoff, `host/` keeps the PID/config, and `engine-root/` keeps project files.
Restart with the same command. Do not delete the profile or recovery state to retry a design, and do
not start this command twice.

Before activation, ensure the previous worker no longer claims this project's design requests; local
scope does **not** change or remotely stop the old worker. Atomic claiming prevents two workers from
owning the same attempt, but does not make an outdated worker choose the correct generator. Also:

1. `npm --prefix frontend run figma:check -- --capabilities` must report authorization and Make tools
   `ready` on this machine.
2. The engine owner must approve billing/limits and set `MF_ENGINE_FIGMA_CREDITS_APPROVED=1` privately.
3. Restart this local command with `--activate`. Activation checks operator billing approval and the
   Make catalog before starting a worker that can write. No customer credit checkbox is needed.

```bash
npm --prefix frontend run engine:local -- <projectId> --activate
```

Only new requests after the persisted cutoff are eligible. Old succeeded screenshot jobs are not
rewritten or replayed automatically. A future cloud deployment can use `engine:blocks` with the same
implementation, persistent state, service identity and operator-selected project/job scope.

## Recovering a failed private Make import on this host

The one-off approved import (and only it) records its attempt in
`frontend/data/local-planner/private-import.json`. A failed attempt that may already have created a
Make file keeps its provider start marker; it does not silently repeat or create another file. The
engine host first checks `provider-error.log` / `provider-error.json` in the job's
`artifacts/design-ref/<job id>/` folder for the redacted provider output. Then:

1. If the Figma team contains no Make file from the failed attempt, archive it and resume:
   `node frontend/scripts/private-make-import.mjs <projectId> --recover-new`.
2. If the attempt did create a Make file, give its destination and resume:
   `node frontend/scripts/private-make-import.mjs <projectId> --recover-destination <fileKey>`
   (the file key is the segment of its `figma.com/make/<fileKey>` URL).
3. A provider result naming another destination must be archived first; the job stays
   `design.figmaRecoveryRequired` until the operator archives it.

Recovery resumes the same job id and the same Make destination; it never runs the screenshot-era
writer and never publishes publicly. When the local worker (`engine:local`) is active, coordinate
with it: stop it before recovering so only one process claims the resulting job.

## Show the finished design live in Look & feel

An imported Make file always opens in Figma from the panel's link. To embed it live in the panel
(desktop/phone toggle), the file must be **published** in Figma — engine tooling never publishes — and
its preview site recorded once:

```bash
node frontend/scripts/set-make-preview.mjs <projectId> <https://name.figma.site> <fileKey>   # preview
APPLY=1 node frontend/scripts/set-make-preview.mjs <projectId> <https://name.figma.site> <fileKey>
```

The file key is the segment of the file's `figma.com/make/<fileKey>` URL. After a new revision is
imported, publish again in Figma and re-run the command so the embed shows the current version.

A failed design job whose row predates the honest error codes can be annotated once with the
verified cause (preview without `APPLY=1`):

```bash
node frontend/scripts/note-design-job-failure.mjs <jobId> design.figmaProviderFailed "<verified cause, ≤ 200 chars>"
APPLY=1 node frontend/scripts/note-design-job-failure.mjs <jobId> design.figmaProviderFailed "<verified cause, ≤ 200 chars>"
```
