# MADP Factory — historical local frontend context

> **Historical baseline, not the active runtime.** The app now defaults to Blocks-backed embedded IAM, Data Gateway and Storage. Read [docs/END-TO-END-INTEGRATION-REVIEW-2026-10-29.md](docs/END-TO-END-INTEGRATION-REVIEW-2026-10-29.md) and [README.md](README.md) for current operation. The local-store/any-password instructions below apply only to the deliberately selected legacy local adapter; do not use them as cloud authentication guidance. Retained for local tests, fixtures and design history.

*State as of 26 October 2026, branch `feat/madp-factory` (SELISEdigitalplatforms/selise-madp). Written for the
developer and the Claude Code agent taking over `frontend/`. Read this, then `CLAUDE.md`, then
`docs/design/STEP-STANDARD.md`.*

---

## 1. What this is and why

MADP Factory is SELISE's product for building software with AI agents. Management is still defining its **user flow**
(steps, fields, order). To change the flow live in calls with the team, the project owner needs the app's front end
running **fully locally**, with realistic sample data, without SELISE Blocks — so a field or a step can be changed in
minutes and shown immediately.

`frontend/` is that app:

- A **copy of the whole MADP Factory app** (every page and flow), with every SELISE Blocks dependency replaced by
  local equivalents: a SQLite store, local sign-in, local file storage, local e-mail drop.
- **Realistic sample data** (3 client companies, 20 people, 10 projects at every step) that a reset restores.
- A **local engine** that does the agents' work behind the scenes (questions, drafts, plans, builds, previews,
  releases, replies) in seconds — no AI, no real MADP engine.
- A **redesigned journey** (see §4) that follows the owner's step standard.

The Blocks-backed app at the **repository root is the reference implementation and is not changed from here**.
`engine/` (the MADP engine) is owned by its own developer and is never touched from `frontend/`.

Nothing in the UI may read like a prototype: no "prototype", "mock", "demo", "sample", "test data", "fake",
"simulated".

---

## 2. Run it

Node **24** (uses the built-in `node:sqlite`). Works on Linux, macOS and Windows.

```bash
# repository root, once (npm ci installs exactly the committed package-lock.json and never rewrites it;
# don't run npm install inside frontend/ — it has no dependencies of its own)
npm ci
# the local app
npm --prefix frontend run reset     # clean sample data; prints every account
npm --prefix frontend run dev       # http://localhost:5310
npm --prefix frontend run mailbox   # e-mails the app "sent" (invites, activation, password reset)
npm --prefix frontend run typecheck
```

- **Sign in:** `sandra.keller@selisegroup.com` (workspace admin, Alpine Fresh AG). **Any password works** for a known
  e-mail; an unknown e-mail gets an account on the spot with owner access to every sample workspace. Only the
  deliberately deactivated sample person (Oliver Schmitt) is refused. All accounts and what each project shows:
  `seed/README.md` (seed password `Factory2026`).
- **Data** lives in `frontend/data/` (SQLite `factory.db` + uploaded files) — git-ignored; `reset` wipes and re-seeds it.
  The dev server picks up a replaced database by itself.
- **Engine speed:** `frontend/data/engine.json` → `{"pace": 0.4}` (lower = faster; read live),
  `{"enabled": false}` pauses it. Or `FACTORY_ENGINE_PACE=0.5 npm --prefix frontend run dev`.
- **Windows:** if the browser shows an old module error after pulling, restart the dev server and hard-refresh
  (Ctrl+Shift+R). File names must never differ only by case (see §8).

---

## 3. Architecture

```
frontend/
  src/            the app (React + Vite + Tailwind; same theme as the root app)
  functions/      the business rules ("ops"), copied from the root and changed freely here
  server/local/   the local host that replaces SELISE Blocks
  server/local/engine/   the local engine (the agents' work)
  seed/           sample data (one module per area / per project)
  blocks/data/    data schemas, rules, indexes (used by the seed test and the ops)
  test/           unit tests, one vitest config per area
  docs/design/    the owner's diagram, the step standard, the flow spec
```

- **Data path:** browser reads → `POST /api/data` (served from SQLite); writes → `POST /api/fn/<function>` → the ops in
  `functions/**` → a SQLite `RawGateway` (`server/local/gateway.ts`, `rowStore.ts`) with the same semantics as the
  hosted Data Gateway (no client ItemId, unique `RequestKey`/`SeedKey`, row visibility by `ReaderIds`). The store is
  **schemaless** (JSON per row), so new fields need no migration.
- **Sign-in / IAM:** `server/local/iam/*` (users, sessions, roles in SQLite; scrypt hashes).
- **Files:** signed same-origin upload/download URLs → `frontend/data/files/`.
- **E-mail:** stored in a mail drop (`npm run mailbox`); activation/reset links are real app links.
- **Engine:** `server/local/engine/` — a driver claims queued `EngineJob`s and runs one writer per kind
  (`kinds/*`): `setup.assist`, `sanitization.assist`, `requirements.draft`, `design.generate`, `milestones.suggest`,
  `scope.draft`, `scope.grill`, `scope.success`, `board.plan`, `build.run`, `preview.deploy`, `change.build`,
  `chat.reply`, `fix.analyse`, `wiki.generate`. All content is derived from the project's own records; restart-safe.
- **Local preview:** `/preview/<project>/<version>[?env=staging|production]` renders a believable app shell from the
  project's screens/features (`src/domain/appPreview.ts`).
- **3D office/characters** use the shared cast in the repo-root `public/models/people-real/` (Microsoft Rocketbox,
  MIT — see its `CREDITS.md`); `frontend` serves the root `public/` folder.

---

## 4. The journey (what the owner decided)

Every step follows **`docs/design/STEP-STANDARD.md`**: like a software company working role to role, each step has
**one role, one deliverable, one action for the client, one sign-off**, on the shared
`src/components/step/StepFrame.tsx` (header with ONE primary button · "who / delivers / your part" line · one row of
checklist chips · agent line with the shimmer bar · the deliverable as the main area · everything secondary in a
collapsed "Details"). The layout stays the same after sign-off (read-only, "… by X on …", link to the next step).

| # | Step (UI name) | Role | Deliverable | Client's part | Sign-off | Code |
|---|---|---|---|---|---|---|
| — | **New project** dialog | Business agent | answers | new or existing product → about → goal & users → where the code/product is | Create my project | `src/components/guided/` |
| 1 | **Project setup** | Business agent | Project brief + organised material | answer the start questions, share documents | **Start project analysis** | `src/components/business/`, `setup/`, `setup/agent/` |
| 2 | **Understanding your project** | Product manager | What we understood + answered questions | answer questions one at a time (answer / not sure / later) | Continue | `src/components/sanitization/` |
| 3 | **Goals & requirements** | Product manager | Requirements document (goal, Must/Should/Could requirements, key workflows, not included, constraints, look & feel) | review, comment, ask for changes | **Approve requirements** | `src/components/requirements/` |
| 4 | **Scope & success** | Product manager + solution architect | Scope & delivery plan (features, screens, milestones, success & performance) | review screens, settle targets | **Lock the scope** (Gate 1) | `src/components/scope/` |
| 5 | **Build** | Development team (engineers + QA) | working previews per milestone | try the preview, give feedback | **Accept the milestone** | `src/components/build/`, `board/` |
| 6 | **Release** | Release manager | releases to Test / Staging / Production + release notes | approve or request changes | **Approve release** | `src/components/delivery/` |

Behind the scenes (fewer steps for the client, more agent work):
- **Setup flow update:** the Must-haves chip and its entire manual wizard (intended changes, must-haves, workflows,
  exclusions and constraints) have been removed. The Approver chip and selection dialog are also removed, including
  their dedicated helpers and save hook. Neither `?setup=must` nor `?setup=approver` opens a window. Setup has four chips:
  About, Goal & users, Code, Material. It never requires either retired flow before analysis. Shared document-agent
  findings, existing stored details and the later Goals & requirements step are preserved; they do not depend on that
  wizard. Shared error messages and document-review priority controls live in `setup/messages.ts` and
  `setup/PriorityPicker.tsx`, not in the removed wizard.
- Scope sign-off, release approvals, stored approval owners and the creator default remain unchanged; removing the setup
  selector does not remove downstream approval permissions or overwrite existing records.
- **Project setup:** dropped files are filed into folders and must-haves / workflows / constraints are extracted as
  suggestions to review (`setup.assist`); the approver defaults to the project's creator; "create a new repository for
  me" is the default (GitHub is a placeholder — connect is a click, no real API).
- **Start project analysis** queues the reading automatically; questions appear one by one; when the last question is
  answered or set aside, the first requirements and a plain "Look & feel" are drafted (`requirements.draft`) and
  appear in step 3 (the client never sees a raw draft form in step 2).
- **Scope** is drafted from the requirements (`scope.draft`); every success/performance value can be "Not sure yet",
  which becomes a question for the product manager that must be answered or accepted before the lock.
- **Build:** a milestone with a ready preview **waits for the client's acceptance**; feedback creates a fix ticket and a
  refreshed preview; release 1.0.0 to Test happens only after the **last** milestone is accepted.
- **Journey bar** (`src/components/project/ProjectNav.tsx`): six clickable steps with a shimmer progress bar.
- **Home / Dashboard / Projects** show "Waiting for you" items from one model (`src/domain/projectNow.ts`).

Source of the flow: the owner's project-setup diagram (`docs/design/project-setup-diagram.png`) and
`docs/design/FLOW-SPEC-setup.md`. The diagram is a guide for the information to collect, not the exact order. The owner
dropped "connect the ticket board" (MADP has its own board) and put success & performance under Scope.

---

## 5. UX rules (apply to every change)

- Users are **non-technical**. Plain words; never "greenfield/brownfield" (say *new product / existing product*),
  never "sanitization", "engine", "ops", internal ids or codes.
- **One primary action per screen**; at most ~6 chips per step; secondary things in "Details".
- **Fewer steps:** let the engine prepare drafts; people review, comment, approve.
- **No Autofill:** it was removed by the owner on 08.11.2026; do not add one-click form filling back.
- **Light mode by default** (`src/state/store.ts`, `theme-init-local.js`); dark mode must still look right.
- **Sticky top bar**; its height is `--topbar-h` for anything sticky below it.
- Works at **phone width (390 px)** without sideways scrolling.
- **No 3D/characters in the new-project flow for now** — the owner will add 3D after the flow is confirmed. The 3D
  office in Build (Studio) stays as it is.

---

## 6. Common changes

- **Add a field:** UI + the op's input schema (`functions/project/ops/**`) + the record mapping
  (`src/blocks/**/records.ts`, `functions/**/records.ts`) + seed if sample projects should show it. No migration.
  README "Adding a field quickly" has an example.
- **Change the journey:** step ids/routes in `src/domain/journey.ts` (labels `STEP_LABEL`); transitions are enforced by
  the ops (e.g. `functions/project/ops/projects/handOver.ts`), so change both.
- **Add a checklist chip / change a step's header:** the step's model + `StepFrame` props (keep the API additive).
- **New agent behaviour:** add or extend an engine writer in `server/local/engine/kinds/`, register it in
  `kinds/index.ts` and the job kind lists (`src/domain/engineJob.ts`, `functions/project/ops/jobs/permissions.ts`).
- **Sample data:** `seed/data/**` (plain tables) + `seed/build/**`; `seed/seed.test.ts` checks every row against the
  schemas and the app's readers.

---

## 7. Data added on top of the root app's model

- `Project`: `Goal`, `TargetUsers`, `AppUrl`, `TestEnv`, `RunInstructions`, `BlocksProjectRef`, `SetupAnswers`,
  `SetupStatus`, `SetupMustHaves`, `SetupWorkflows`, `SetupExclusions`, `SetupConstraints`, `IntendedChanges`,
  `IntendedChangeTags`, `ApprovalOwnerUserId`, `RepoExisting`, `RequirementsConfirmedByUserId`.
- New schemas: `RequirementExtra` (workflows / not included / constraints), `SetupSuggestion` (business-agent findings).
- `ScopeVersion`: success & performance targets. `Milestone`: `AcceptedAt`, `AcceptedByUserId`.
  `Ticket.Source`: `"feedback"`. `Ticket.DependsOn` (ticket ItemIds it waits for; planned by `board.plan` / `change.build`
  with the rules in `src/domain/ticketDeps.ts`, honoured by `build.run`: a ticket leaves Planned only when they are done).
- Ops added (examples): `project.setup`, `project.setup.save`, setup-agent wake/decide, analysis auto-start,
  sanitization auto-draft, requirement extras save/remove/move, scope success, `milestone.accept`,
  `milestone.feedback`.

---

## 8. Quality bar and checks

```bash
cd frontend
npx tsc --noEmit -p .                                  # must be 0 errors
for c in test/*/vitest.config.ts seed/vitest.config.ts; do npx vitest run --config $c; done
```
One suite per folder in `test/` (delivery, engine, goals, guided, journey, scope, setup, understanding, …) plus
`seed/`. Never weaken a test.

**Before any push** (lessons from 26.10):
1. `frontend/.gitignore` ignores only `/data/` (an unanchored `data/` once dropped `src/data`, `seed/data`,
   `blocks/data` from the repository).
2. No two paths may differ only by letter case (Windows/macOS): `assistantWindow.ts` vs `AssistantWindow.tsx` once
   broke the app on Windows.
3. Verify from a **fresh clone**: typecheck, `npm --prefix frontend run build`, `reset`, tests.
4. Push only with the project owner's OK; never commit `frontend/data/`.

---

## 9. Known open items

- Requirement titles extracted from **older** material can still shorten oddly; new material is clean.
- Drafted screen images use a blocky pixel font (the preview looks like a rough design).
- Release notes have no print/PDF yet.
- The 3D office still shows a few technical tags ("SecOps", "Release gate").
- The root app (SELISE Blocks) is unchanged: once the flow is confirmed, changes made here must be ported back there
  deliberately.

## 10. Where things are (quick map)

| Need | Path |
|---|---|
| Agent instructions | `CLAUDE.md` |
| How to run, data, engine | `README.md` |
| Product standard / flow / diagram | `docs/design/` |
| Accounts & sample projects | `seed/README.md` |
| Shared step layout | `src/components/step/StepFrame.tsx`, `stepModel.ts` |
| Progress bar | `src/ui/ShimmerProgress.tsx` |
| Local host | `server/local/` |
| Local engine | `server/local/engine/` |
