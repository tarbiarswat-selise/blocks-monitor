# One engine: the Factory runs the official MADP engine

The Factory does its planning and conversation steps itself: reading files, analysis, questions, requirements, scope,
Figma screens, feedback, change-request analysis, the board, the wiki and chat. Everything that writes, checks,
commits, pushes, deploys or promotes a product runs on the **official MADP engine** (`engine/selise-madp`), through
its lanes (`engine/selise-madp/MADP/QUICK-LANE.md`). There is no second code writer: the Factory's former template
builder and its separate Blocks release adapter were removed on 05.11.2026.

| Factory job | Official MADP lane |
|---|---|
| First build of a product | `madp new-app --layout unified` (one repo: React screens and the Node server, one deployment; GitHub, Blocks data with every table locked to the service role), then `blocks release setup` for each registry repo after it is linked in the portal |
| `build.run` (a milestone) | `madp feature`: Opus planner, parallel Sonnet dev agents, gate, optional review, commit, push, deploy to dev, smoke test, and for a repo whose registry has `acceptance:` the change's own live tests on dev (see "Checking each change on dev") |
| `change.build` (one ticket) | `madp quick`; a change with more tickets, or one that the quick lane cannot place in one repo, uses `madp feature` |
| `change.build` of a new feature on an existing product | `madp feature` for one increment, `--max-steps` sized by the increment (see "New features on existing products") |
| `preview.deploy` (preview, release to dev) | the address the lane deployed, checked once more (`build/publish.ts`); a former template builder's product deploys its dev commit first, once (`official/firstDeploy.ts`) |
| `preview.deploy` with stage or production | `madp promote` (fast-forward of the tested dev commit, then deploy and smoke) |

The code is in `server/local/engine/official/`:

- `madp.ts` runs a lane and streams its steps.
- `app.ts` sets a product up once (or uses an attached existing product as it is).
- `build.ts` turns the Factory's approved plan into the lane's description.
- `handoff.ts` puts the approved design and the work's attached files into the repositories for the lane (see "The
  approved design and attached files").
- `blocksLogin.ts` keeps each product's own Blocks sign-in (see "Blocks sign-in per product").
- `onboarding.ts` runs a product's checks once on its untouched dev branch, reads its real languages, suggests (and,
  when it can run, turns on) checking each change on dev with the product's own live tests, and writes the onboarding
  report (see "Onboarding checks" and "Checking each change on dev").
- `legacy.ts` onboards a product of the former template builder as an existing one-repo product.
- `firstDeploy.ts` deploys such a product's dev commit once through the official engine's own deploy (see "Products of
  the former template builder").
- `uilm.ts` syncs the texts a build or change changed to Blocks Localization after the deploy (see "Translations
  after a deploy").
- `fileMap.ts` reads a product's registry and builds the FILE MAP of its repositories by the feature lane's rules
  (read-only: `git ls-files` and line counts), so `change.analyse` analyses a change against the product's code.

`kinds/delivery.ts` moves the board's tickets as the lane really finishes each step: plan, dev, gate, review, commit, push and deploy.

## Where things live on the engine host

Each product has its own folder, `<project folder>/madp/`, which holds:

- the registry (`<name>.yml`);
- the repositories the registry lists (a new product: one, `<name>`; older products: `<name>-api`, `<name>-web`; an
  existing product: `<name>-<repo key>`);
- `factory.json`, the set-up state;
- `onboarding.json` and `ONBOARDING.md`, the onboarding report of an attached or former product (shown in "What MADP
  produced", section "On the MADP engine");
- `work/`, the lane descriptions;
- `reports/`, the feature, quick and promote reports, and the reports of a dictionary check or sync (`reports/uilm`,
  `MADP_UILM_REPORT_DIR`);
- `uilm.json`, the last texts' sync after a deploy, the modules still waiting for one and the dictionary problems
  changes brought in that nobody fixed yet;
- `data-sync.json`, the last data tables' sync after a deploy and the repos still waiting for one;
- `accept.json`, the last run of a change's own checks on dev and, by job, the ones that did not get through;
- `logs/`, one log per lane run.

The official engine itself stays read-only for the engine user. Its reports go to the product folder through the
`MADP_*_REPORT_DIR` variables.

## Settings (engine host only)

| Variable | Meaning |
|---|---|
| `MF_ENGINE_BUILD=claude` | Builds are real, which means they run on the official engine. |
| `MF_MADP_ENGINE_HOME` | Where the official engine is. Default: `engine/selise-madp` of this repository. |
| `MF_MADP_PYTHON` | Python 3.11+ with PyYAML. Default: `python3`. |
| `MF_MADP_GITHUB_ORG` | Owner of new product repositories. Default: the engine's `gh` login. |
| `MF_BLOCKS_RELEASE_ACCOUNT` | The Blocks CLI account the lanes and the product sign-ins use. Default: `default`. |
| `MF_BLOCKS_PRODUCT_STORES` | Login-store folder for environments that sign in separately. Default: `<engine home>/.config/seliseblocks-products`. |
| `MF_BLOCKS_SHARED_SESSION` | Factory-provisioned Dev projects reuse the engine's provisioning login when configured. Set to `0` to use separate project sign-ins. |
| `MF_ACCEPTANCE_SECRETS` | The folder of the products' test accounts for checking each change on dev (`<name>-dev/<repo>`, copied in as `.local/`). Default: `<engine home>/.config/madp-acceptance`. |
| `MF_MADP_GIT_BASE` | Where a former product's repository is read and cloned from. Default: `https://github.com`. |

The engine host also needs:

- the Factory's own Blocks CLI login (`blocks login`, the default store); each product signs in on its own page (below);
- `gh auth login` plus `gh auth setup-git`;
- Claude Code (`MADP_CLAUDE_BIN`).

## The one manual step

Blocks Release has no CLI command for linking a repository. The first build of a new product therefore stops once with
a plain message that names exactly the registry's repositories (a new product: `<org>/<name>`, branch `dev`): add them
in the product's Blocks project (Release, Add repository), then start the build again. The engine then does the first
deployment of each (API-role repos first) and builds the milestone.

## Blocks CLI authentication

Factory-provisioned Dev projects reuse the worker's `MF_BLOCKS_PROVISIONING_ACCOUNT` login. The engine runs one Blocks CLI
operation at a time and restores the account session after each operation so the provisioning scan can use it.
Build and test work can run concurrently. A deployment command that waits for its result holds the CLI queue until it exits.
Run one bridge worker for a shared CLI store. Project subprocesses receive a CLI client limited to the job's Dev tenant.

Attached projects, separately managed environments, and workers with shared mode disabled use individual login stores.
A Blocks CLI login store (`BLOCKS_CONFIG_DIR`) keeps one impersonated project session at a time. An individually signed-in
environment uses `<MF_BLOCKS_PRODUCT_STORES>/<registry name>-<env>` (mode 700).

- **In the registry**: `environments.<env>.cli_config_dir` names the store, so the official lanes run the CLI in it
  (`deploy_ops.cli_env`). A new product gets it right after `madp new-app` writes the registry; an attached product gets
  it from the attach command for each attached environment (`--stage-cli-config-dir` still overrides STAGE). A registry
  written before this, or one that names the engine's default store, gets it on its next use. A lane also runs with
  `BLOCKS_CONFIG_DIR` set to the store, and the set-up's own CLI calls and data step use it too.
- **Connect to Blocks**: before a set-up step or a lane needs a product environment's session, the engine asks the CLI
  (`auth status --json --account <MF_BLOCKS_RELEASE_ACCOUNT> --project <tenant>` in the store). The engine tries to
  select the project if only an account session is available. If it still needs a session, it starts
  `blocks login --account <account>` in the store and shows the
  device login's link and code as the job's line; the product's build, change and release pages show it as a card:
  "Connect <product> to Blocks: open this link, sign in with the Blocks account that may deploy this product, confirm
  code XXXX-XXXX. It expires in about 10 minutes." The job waits (its heartbeat goes on). Right after the approval it
  selects the tenant in that store (`release repos list --project <tenant>`, then `use <tenant>`) and the work goes on.
- **When it does not work**: an expired code fails the job in plain words; starting it again gives a new code. An
  account that cannot reach the tenant fails it with "sign in with the Blocks account that may deploy this product".
- **Nothing secret is shown or logged**: the CLI prints token states, the link and the code only; the link and the code
  go to the product's own job line, and the engine log names neither.

A session lasts about 30 days (it refreshes itself); after that, the product's next build or release asks again.

## Existing products

An existing product (it has its own official registry, GitHub repos and Blocks dev tenant) is attached once by an
operator on the engine host; the Factory then develops it through the same lanes. No Factory schema changes.

```
node scripts/attach-existing-product.mjs --project-id <id> --project-folder <engine folder of the project> \
  --registry <the product's official registry .yml> --dev-tenant <D + 32 hex> --web-url <https dev address> \
  [--live-url <https dev address> [--live-version x.y.z]] [--author-name N --author-email E] [--commit-trailer T] \
  [--with-stage [--stage-cli-config-dir D] [--stage-cli-cwd D]] \
  [--allow-live-tests] [--keep <repo>.<kind>.<check>]... [--leave-out <repo>.<kind>.<check>]... [--yes]
```

- **Dry run by default**: it prints the repos, the registry, `factory.json`, the Factory rows it would write and what
  it leaves out, and writes nothing. The official validator checks the registry in both modes.
- **`--yes`**: `git clone` (branch `dev`) and `npm ci` of every repo into `<project folder>/madp/<name>-<key>`, the
  engine host's registry (validated, paths included), then `factory.json` with `existing: true`. In the Factory's
  data (the engine's service identity, as the worker uses it): the project is linked to the dev tenant by a
  compare-and-set while it has no Blocks project (another tenant is an error), and with `--live-url` it is recorded as
  live: `Stage: "release"` and one dev Release row (the version from `--live-version`, else the web repo's
  `package.json`, else 1.0.0), so "Request a change" opens. Running it again changes nothing. After the registry is
  in place, the command runs the onboarding checks (below) and rewrites the registry with their result.
- **The registry on the engine host** (`official/hostRegistry.ts`) keeps the agent rules, localization, checks,
  keywords, health URLs, live tests and standards. Repo paths, the CLI and the engine's own scripts point at the
  engine host, and each attached environment signs in to Blocks in the product's own store (`cli_config_dir`, see
  above). The git author is the Factory's and the commit trailer is empty unless given. Only dev is attached;
  STAGE and production stay locked unless `--with-stage`. Nothing from the operator's machine is carried over (home
  paths, CLI session folders, secrets files, `work_dir`, the `pipeline:` section); a check that still names such a path
  is left out and listed. A check that reads a `.env` is listed too: that file is not in git and must be placed on the
  engine host by hand.
- **`ensureApp`** sees `existing: true` and uses the registry as it is, with any repo keys: no `new-app`, data sync,
  release setup or OIDC client.
- **The provisioner** never creates a Blocks project for a project with `RepoMode: "existing"`; it stays pending
  until the attach command links it.

### Neutral commits and code

A product's history and code never carry what is internal to the people who order the work (`official/neutral.ts`):

- **The commit** (`build.ts` `commitOf`, passed as `--title`/`--summary`): a short subject in the product's words from
  the change request's title (a new feature's noun phrase gets "add": `feat(api): add partial invoices`, an increment
  keeps `(part n of m)`), and a body of at most about three lines on what changed for the people who use the product
  (a feature increment's goal, else the change analysis's summary, else the request's own description when it is
  not a brief). No change request code, no task text, no planning notes ("Why: ... parity", priorities), no people,
  e-mail addresses or @-mentions, no codenames and no tool or AI line. The author and any trailer come from the
  registry's `git:` section: for an existing product, give a neutral `--author-name`/`--author-email` and no
  `--commit-trailer`.
- **The lane's task** (`describeWork`): planning notes are left out, a built-in codename becomes "the previous
  software" (in code blocks "legacy"), a private term is left out, and the ground rules tell the agents to keep
  codenames, people's names and the task's text out of code comments, strings, file names and commit messages.
- **The terms**: the built-in codenames (`CODENAMES`) plus the host's private terms (`MF_PRIVATE_TERMS_FILE`, the
  privacy guard's file), any case, whole words.

## Onboarding checks

A product that comes from outside (attached, or made by the former template builder) can have checks that already
fail on its untouched dev branch: a check script that names another machine's path, a dictionary check that fails on
its keys, a live-test suite that needs a `.env` file that is not in git and runs against the live DEV environment. A
build would then stop at "the checks" for a reason it did not cause. So onboarding (`official/onboarding.ts`):

1. runs each repo's gate **once** on the pristine dev branch of the engine host's clone: `fast_verify`, then `verify`.
   `live_test` runs only with `--allow-live-tests`; by default live tests are off for dev, because they run against
   the live environment. A clone that is not on a clean dev branch is not checked (its checks keep their place).
   Files a check writes that git does not ignore go into a `git stash`, never deleted, so the clone stays clean;
2. records for each check whether it passed or failed and why, in short plain words (for example "it needs a .env
   file, which is not in git" or "the language files do not match"). The tool output stays in `onboarding.json` for the
   engine team, redacted (no credentials, tokens or home folders), and is never shown on a page;
3. decides per failing check. **Default: left out** of the engine gate, with its reason recorded in the registry
   (top-level `onboarding.left_out`, which the official engine ignores) and flagged in the report's "Needs your team".
   **Keep** (`--keep <repo>.<kind>.<check>`): the check stays in the gate, and builds stop at the checks until the
   product fixes it. The choice is recorded in `onboarding.choices` and kept on every re-check. A repo keeps at least
   one `verify` step, because the official registry requires one: when every verify step fails, they stay in the gate
   and the report says builds stop until the product fixes them. A check that names a file on another machine is left
   out before it can run (`hostRegistry.ts`), and the report lists it too;
4. reads the product's real languages from its `<module>.<culture>.json` files and corrects `localization.cultures`
   (and `source` when it has no files) when the registry named fewer or other languages. A product without a
   `localization:` section gets its languages in the report only;
5. writes `madp/onboarding.json` and `madp/ONBOARDING.md`. "What MADP produced" shows the report first, under "On the
   MADP engine", in words for the product's people (no paths, commands or tool output).

**Re-check** (no hand edits of the engine host's registry):

```
node scripts/recheck-product.mjs --project-folder <engine folder of the project> \
  [--allow-live-tests] [--keep <repo>.<kind>.<check>]... [--leave-out <repo>.<kind>.<check>]...
```

It runs every check again (the left-out ones too), keeps the choices made, rewrites the registry (checked by the
official validator first) and renews the report. A check the product has fixed comes back into the gate by itself.

## Checking each change on dev

The lanes' smoke test proves the app answers, not that the change works. A repo whose official registry entry has an
`acceptance:` section (engine `MADP/QUICK-LANE.md` "Live acceptance on the deployed environment") gets one more lane
step after deploy and smoke, `accept[<repo>]`: the product's fixtures script (re)creates or validates its test data,
then the live test files the change's commit added or modified (else the section's smoke set) run against the deployed
dev address, with the repo's test accounts copied in as `.local/` from a folder on the engine host. Nothing of it is
committed, printed or left behind; a failing test's output reaches only the lane report, redacted.

**What the Factory reads.**

- Progress: `accept[api]: ok: 2 file(s) passed, 37 checks (the change's own tests) (14.2s)` or `accept[api]: FAILED: …`
  (`parseStepLine`); the build page says "checking the API change on the development environment" (`plainStep`).
- Exit code **12** (`LANE_EXIT[12]`, code `madp.accept`): the change IS deployed and live, nothing was rolled back, but
  its own tests on dev did not pass. `needsAttention(code)` tells it from a failed build or deploy (8, 9).
  `laneFailure` words it as "<work> is deployed to dev, but needs attention at "checking the API change on the
  development environment": the change's own tests on the development environment did not pass (nothing was rolled
  back)." `runOfficialWork` throws a `LaneAttention` for it: a `JobFailure` (so a caller that does not know it still
  fails the job in plain words) that carries the work (`work.commits`, `work.steps`), so the job outcome can finish
  the steps after the deploy (data tables, texts) and show the work as needing attention instead of failed.
- The stdout line `accept   api: FAILED 1 of 2 file(s), 35 passed, 2 failed` and the report section "Acceptance on the
  deployed environment" (in `<project folder>/madp/reports/{feature,quick}/`) hold the details.

**Order with the steps after the lane** (`official/acceptance.ts`). The lane would check the change right after its
smoke test, before the Factory's own steps after a deploy, and a change whose tests need a NEW data table would fail
there. So for a product whose registry checks a change on dev (`acceptanceRepos`), when the installed engine has
`madp accept` and the lanes' `--no-accept` (`engineAccepts`; an older engine has no acceptance at all), the build and
change jobs run the lane with `--no-accept` (`build.ts` `laneArgs`), then the data tables, then the texts, then
`madp accept --project <registry> --env dev --repo <key> --commit <deployed commit> --report-dir reports/accept` for
each repo the work changed, in deploy order, through `runLane` (the product folder, its Blocks store, the report
folder). Exit 0 is passed (or nothing to run), 12 checks that did not pass, 3 or anything else checks that could not
run. Neither is a failed build: the code is live, nothing is rolled back, and the job needs attention
(`accept-failed=<failed>/<files>` or `=fixtures`, `accept-not-run`; see "A build is done only when everything after its
deploy finished"): "<work> is on development, but not usable yet. Its own checks on the development environment did
not pass: 1 of 2 test files failed. It is not usable there yet: the development team fixes what the checks found in a
fix round of the change." (see "When a change's checks fail"). A lane that checked the change itself anyway (an
older engine without `--no-accept`) and failed (exit 12, `LaneAttention`) is caught: its data tables and texts still
run, and its own accept steps give the same outcome. What did not get through is kept in `accept.json` ("open", by
job: repo keys and commits), so "Finish the steps after the deploy" runs the same checks again once the test data or
accounts are fixed.

**Onboarding (dry run first).** For each repo with a fixtures script (`test/fixtures.mjs`, `test/fixtures.js`,
`tests/…`) and live test files beside it (scripts that read the base address from their arguments and call it; files
that export something, `run-all` style runners and other scripts are left out), the onboarding builds the section:
`node <fixtures> {api_url}`, `node {file} {api_url}` over `<dir>/*.mjs`, the others excluded, `max_files: 8`,
`node_modules` linked, and `secrets_dir` = `<MF_ACCEPTANCE_SECRETS, else ~/.config/madp-acceptance>/<registry
name>-dev/<repo key>` (`home.ts` `acceptanceSecretsDir`). It is written into the registry ONLY when that folder exists
on the engine host and the registry knows the dev address the tests need (`environments.dev.urls.<name>` or a health URL
of that repo); otherwise it stays a suggestion in `onboarding.json` (the section, for the engine team), in the
report's "Checking each change on the development environment" (plain words, no paths) and on the operator's console
(`attach` and `recheck-product.mjs` print where to put the accounts). The engine team puts the QA account files there
by hand (never in git), and the next re-check turns it on. A section that names a folder that is gone is flagged under
"Needs your team": every build would stop at the lane's preflight. An attached product's own `acceptance:` (its
folder is on the operator's machine) is left out by `hostRegistry.ts` with a note and suggested again by the
onboarding. The official validator refuses a `secrets_dir` that is inside the repo or, paths checked, missing.

## Products of the former template builder

A product the Factory's former template builder made before 05.11.2026 has one GitHub repo (React + Vite), a ready
Blocks project and maybe a preview or Release row, but no official registry. `ensureApp` recognises it (`legacy.ts`)
before it would run `madp new-app`. These signs count, in this order:

- the engine host still holds the builder's clone (`<project folder>/repo`, its `origin` names the GitHub repo);
- the Factory has earlier previews or releases of the project;
- the Factory project says `RepoProvider: "github"` with `RepoOwner`/`RepoName`, the Blocks project is ready, and that
  repository exists on GitHub with code. A repository that does not exist yet means a new product. GitHub being out
  of reach stops the build in plain words, so a former product is never mistaken for a new one.

Such a product is onboarded as an **existing one-repo product** (repo key `app`, role web) with the attach logic, and
never through `new-app`:

1. what a failed `new-app` attempt left (its scaffold folder `<name>`, a registry that never deployed) is moved aside
   as `<name>.set-aside-<date>-<time>`, never deleted;
1. commits the builder made only in its clone on the engine host (`<project folder>/repo`, origin the product's repo)
   are pushed to GitHub as branch `dev` first: a plain push, never forced, that makes `dev` or moves it forward when
   `dev` is part of that work. A `dev` with other work stops the build in plain words and nothing is pushed. GitHub's
   branches are read into the clone's own `refs/madp/github/*`; uncommitted changes stay there and are named in the
   report;
2. `git clone` into `<project folder>/madp/<name>-app`. When the repository has no `dev` branch, MADP makes one from
   its branch (`RepoBranch`, else main) and pushes it (a plain push, never forced); the report says that Release must
   list the repository on branch `dev`;
3. `npm ci` (or `npm install` without a lock file), the checks `madp project add` proposes (type check of
   `tsconfig.app.json`, `npm run build`, the incremental type check as `fast_verify`), the registry (dev tenant, the
   Factory's git author, the engine user's Blocks CLI), checked by the official validator;
4. the onboarding checks and languages above, then `factory.json` with `existing: true, legacy: true`. Every later
   build, change and promotion uses it like an attached product, starting with the same steps: every environment's own
   login store in the registry and the dev session ("Connect to Blocks" when it has none);
5. its first preview (or dev release) deploys the dev commit as it is, no code change, through the official engine's
   own deploy (`deploy_ops`: the explicit dev tenant and account, the product's store, `release repos list`, the
   `--dry-run` check, `release setup` for a repo never deployed, else `release deploy`, `--wait`, then the smoke check
   of the health URLs), then the Factory's own check of the address. A repository Release does not list on `dev` gets
   the portal step's message. `factory.json` records the commit (`firstDeploy`); it runs once.

A milestone whose build succeeded but whose preview never came online (the preview failed, also after its retries, or
the build came from the former builder) is not stuck: "Put the preview of milestone N online" (`build.start`) queues a
new preview, never the old finished build again, and the page says what it really queued (or that it already runs).

## Data tables after a deploy

A product keeps its Blocks data tables as files in the API repo, `blocks/data/schemas/<Table>.json`, and has its own
sync script that pushes them and regenerates the rules that lock every table to the API's service role: the
`selise-blocks-app` template's `scripts/data-sync.mjs` (`npm run data:sync`: a dry run by default, `--yes` applies), or an
existing product's `scripts/data-sync.mjs` (`--dry-run` previews, no flag applies). The build and change lanes commit,
push and deploy the API, but nothing in them creates a new table, so new API routes would fail on dev. So after every
successful `build.run` or `change.build` lane, before the texts' sync, `official/dataTables.ts` does this for each
API-role repo of the registry (or the one repo of a one-repo app):

1. **What changed.** The schema files (`*.json` directly in `blocks/data/schemas`) at the deployed commit (the lane's
   newest commit in that repo) against the commit before the lane's first one in it. A lane that changed no schema
   file runs nothing. A sync an earlier build could not finish (`data-sync.json` "pending") keeps the commit it started
   from, so the next build retries it by itself, also when that build changes only code.
2. **Additive only.** A new table and a new field on an existing table are fine (a changed description or unique flag
   too). A removed table, a renamed table (another `collectionName` or `schemaName`), a removed field, a renamed field
   (one gone, one of the same type added) or a field whose type or `isArray` changed stops the step: nothing is run,
   the deploy stands, and the tickets and the job's message say "The new build changes existing data fields; an
   engineer must apply this by hand." The details are in `data-sync.json` and the engine log.
3. **The script.** package.json `"data:sync"` (run as `npm run data:sync`, reading the file its `node <file>` names),
   else `scripts/data-sync.mjs` (run with the engine's node). Its dry-run convention is read from the committed source:
   `argv.includes("--dry-run")` means `--dry-run` previews and no flag applies; `argv.includes("--yes")` means no flag
   previews and `--yes` applies. A repo without such a script, or one whose preview the engine cannot tell, gets "The
   new build changes its data tables, but the API has no data script the engine can preview and run; an engineer
   must apply them by hand."
4. **Dry run, then apply.** Both in a clean, detached `git worktree` of the repo at the deployed commit (hooks off),
   never in a working tree someone may be editing, with the clone's own `node_modules` linked in (nothing is
   installed), the dev environment's Blocks login store (`environments.dev.cli_config_dir` as `BLOCKS_CONFIG_DIR`),
   the registry's `cli.env` and the account the lanes use (`MF_BLOCKS_RELEASE_ACCOUNT`). The apply runs only when the
   dry run exits 0. The worktree is removed afterwards. The tickets the work finished get the note "Data tables updated
   on Blocks (N new, M changed fields added)." (N new tables, M new fields on existing tables), and the job's message
   carries it before the texts' line.

**Why after the deploy, not before.** The `feature` and `quick` lanes commit, push, deploy and smoke-test in one run
and cannot pause between the push and the deploy. So this step runs right after the lane, before the texts' sync. Only
additive changes are applied, so the code that is already live keeps working; the new routes work once the step is
done, a few minutes after the deploy.

**When it does not work** (the script stops, a schema file cannot be read, the clone has no `node_modules`): the deploy
stands. The tickets and the job's message say "The new build is deployed, but its data tables did not reach Blocks
yet, so new screens may not save. The next build tries again; if that fails too, ask the engine team." The repo stays
pending in `data-sync.json` and the next build tries again. The script's own output goes only to the engine log
(tokens and credentials hidden, clipped), never to the page or the tickets.

**After a refusal**, an engineer applies the change by hand (for example: add the new field, backfill it through the
API, remove the old one in a later release, as the template's schema rules say), runs the product's data sync, and then
removes the repo's entry from `data-sync.json` "pending". Until then a later build that changes schema files again
gets the same note and nothing is applied, because the product's script always pushes the whole schema folder and
would carry the earlier change too; a build that changes only code says nothing about it.

### New data tables are public until their rules are deployed: how the engine closes it

`blocks data schema push` creates a new table open: CLI 0.9.x makes it **Public** for read, insert, update and delete
(`makeSchemaPublic`; it prints `"grantedPublicAccess": [...]`, with no flag to opt out), later CLIs leave it at User
(`"newSchemaAccess"`). Only the rules the product's sync deploys right after the push close it. A sync that stops in
between leaves the table open: on 05.11 a product with 128 tables pushed a new one, read one page of
`data schema list` (it is paged: `--page`, `--page-size`, default 100, `{ data: { totalCount, items } }`), stopped with
"Schema X was not found after push" and never deployed the rules; the table stayed public for about 30 minutes and the
job still said it was done. Two layers close this now:

1. **The template's script** (`selise-blocks-app` `templates/{app,api}/scripts/data-sync.mjs`, the same file in both)
   reads every page of the schema list, and fails closed: it lists the tables before the push, so it knows which ones
   the push created even when the push stops half-way; when any step after the push stops, it still deploys the rules
   of every table whose id it knows (`data rules deploy`, never `data sync`, which would push again and create the
   missing tables open), prints one line starting with `SECURITY:` naming the new tables that may still be open,
   prints `{"createdTables": [...]}`, and exits non-zero. The dry run is unchanged. Tests:
   `engine/selise-madp/MADP/orchestrator/tests/test_data_sync_template.py` (the real script against the fake Blocks CLI
   `tests/fixtures/fake_blocks_data_cli.mjs`).
2. **The engine** (`official/dataTables.ts`, for every product, also those with an earlier copy of the script):
   - it reads the tables the apply's push created from its output (`grantedPublicAccess`, `newSchemaAccess.schemas`,
     `createdTables`, wherever the JSON sits in the text);
   - an apply that stopped after its push created tables (or printed `SECURITY:`) runs **once more right away** (the
     scripts are idempotent), instead of waiting for the next build;
   - then it checks on Blocks itself: `blocks data rules pull` with the script's own CLI
     (`node_modules/@seliseblocks/cli-os`, else the registry's `cli.run_js`), store and account, in the temp worktree
     (never the product's clone; the rules file the apply wrote there is removed first). Every new table of the build
     (and every table the push created) needs policies for all four operations (0 read, 1 insert, 2 update, 3
     delete). After an apply that stopped, a table the output does not name counts only if Blocks has it (a paged
     `data schema list`): a sync that stopped before its push created nothing. A check that cannot run fails closed for
     the tables known to exist;
   - a table it cannot confirm is a `SECURITY:` line in the engine log (tables, deployed commit, what to run), an entry
     in `data-sync.json` `exposed: [{ repo, table, since, commit, job }]` (kept with its first `since` until a later
     sync confirms it locked), the repo stays pending (the next build syncs and checks again), and the tickets and the
     job's message say first: "A new data table may be readable by anyone until its access rules are deployed. The
     engine team was alerted." (job status `exposed`).

**Limits.** `rules pull` returns policies, not the tables' access levels, so a table with all four policies counts as
locked; it reads the project's first 500 tables only (a table beyond them is not confirmed, which fails closed). `blocks
data schema aggregation` has the access level per table and operation and can make the check stronger once its
response shape is pinned down. When `data-sync.json` has an `exposed` entry (or the engine log a `SECURITY:` line), an
engineer fixes the cause and runs the API's data sync at the deployed commit (`npm run data:sync -- --yes`) at once,
rather than waiting for the next build.

## Translations after a deploy

A product whose registry has a `localization:` section shows its screen texts from SELISE Blocks Localization (UILM)
at runtime: Blocks wins over the dictionaries in the repo. A lane that changes a text in
`<dir>/<module>.<culture>.json` therefore deploys code whose new text nobody sees until the dictionary is synced. So
after every successful `build.run` or `change.build` lane, `official/uilm.ts` runs the official uilm lane
(`MADP/QUICK-LANE.md`, `madp uilm`) for the changed modules only:

1. **Which modules.** The lane's commits in the localization repo (`git diff-tree`), the files directly in
   `localization.dir`: `<module>.<culture>.json` belongs to `<module>`, and with `parts: merge` a part file
   `<module>-<part>.<culture>.json` (lowerCamel part) belongs to `<module>` too, as the lane merges them. A product
   without a `localization:` section, or a lane that changed no dictionary, runs nothing. Modules an earlier sync could
   not finish (`uilm.json` "pending") are added, so the next build retries them by itself.
2. **The plan.** `madp uilm --project <registry> --env dev --modules <m> --json --report-dir <product>/reports/uilm
   --repo-path <copy> --baseline-path <before>`: the check, the Blocks sign-in, the tenant's languages,
   `localization validate` and `push --dry-run`. `<copy>` is a scratch copy of the dictionary folder at the lane's last
   commit, so the sync carries exactly what was committed and deployed, never a working tree. `<before>` is the same
   folder at the commit before the lane's first commit (the previous deployed commit; the deployed one when the lane
   changed nothing in that repo): a problem the check finds there too was there before the work, is listed in the
   report and does not stop the sync, so old problems in a module never keep its new texts from Blocks (an unreadable
   dictionary or a culture without a file still stops it). A module with problems the work brought in (`new_problems`)
   is held back: the engine log lists them, `uilm.json` keeps them under "problems" (until a check no longer finds
   them) and the module stays pending; the plan runs again for the other modules, which go on. The tickets and the
   job's message say "The new texts are deployed, but this change brought N text problems into <module>, so they did
   not go to Blocks Localization yet; the next build syncs them again." The next build compares against a commit that
   has them, so it syncs the module. The lanes' gate catches such problems before the deploy (`MADP/QUICK-LANE.md`,
   "Dictionary check in the gate"), so this is rare.
3. **The safety comparison.** The same call with `--pull`, into a second scratch copy, reads what Blocks holds (the
   repo is never written). A key whose Blocks value differs from the repo, or a key only Blocks has, counts as a text
   edited in the portal when this work did not change it and the repo never had that value (the git history of the
   module's files, so a change that was never synced before is not mistaken for a portal edit). Then that module is
   not pushed (the other changed modules are): the job stays done and the tickets and the job's message say "The new texts are deployed, but Blocks
   Localization has texts edited in the portal for <module>; sync them first (madp uilm --pull) so nothing is lost."
   The keys are in `uilm.json` and the engine log.
4. **The push.** Otherwise the same call with `--yes` (and the same `--baseline-path`): each culture (source first), then `generate-uilm-file`, so the
   app shows the new texts at once. The tickets the work finished get the note "Texts synced to Blocks Localization."
   and the job's message ends with it.

Every call runs with the dev environment's own Blocks login store (`environments.dev.cli_config_dir` as
`BLOCKS_CONFIG_DIR`) and the account the lanes use (`MF_BLOCKS_RELEASE_ACCOUNT`, or the registry's `cli.env`), and
writes its report to `<product>/reports/uilm`.

**When it does not work** (sign-in, a culture missing on the tenant, a dictionary that fails the check, a push that
stops): the deploy stands. The tickets and the job's message say "The new texts are deployed, but syncing them to
Blocks Localization did not go through for <module>, so the app may still show the old texts. The next build syncs
them again; if it does not, ask the engine team to look into it." The module stays pending for the next build, and the engine log names
the command the engine team can run now: `madp uilm --project <registry> --modules <m> --yes`. After a portal-edit
note, pull the portal's texts into the repo first (`madp uilm --project <registry> --modules <m> --pull`, review and
commit them); the next build then finds nothing in Blocks that the push would lose and syncs the module.

## A build is done only when everything after its deploy finished

After the lane the code is live on dev, so a `build.run` or `change.build` job whose data tables or texts did not
finish still ends as `succeeded` (the deploy is never undone), but it is not reported as done
(`official/afterDeploy.ts`, `src/domain/afterDeploy.ts`):

1. **One more try, inside the job.** Data tables that `failed` run their sync once more right away; texts whose sync
   `failed` too. The security path (`exposed`) already ran its apply twice and read the rules twice in
   `dataTables.ts`, so it is not run a third time; a refusal waits for an engineer, and texts held back for portal
   edits or for problems the change brought in wait for a person. The tickets get the final outcome's note only.
2. **What is still open is the job's ErrorCode**, `after-deploy:<issue>[=<detail>][,<issue>]`, most urgent first:
   `data-exposed` (a new table may be open: also when an earlier build's table is still listed in `data-sync.json`
   `exposed`), `data-failed`, `data-refused` (also an earlier refusal still waiting), `accept-failed` (the change's own
   checks on dev, run last: "Checking each change on dev"; detail `<failed>/<files>` test files or `fixtures`),
   `accept-not-run`, `texts-failed`, `texts-held`. ErrorCode is an
   existing EngineJob field the page already reads: no schema change, and a page or engine of either age keeps working
   (an older page shows such a job as done). The engine log says `not finished after the deploy (...)`, and
   `result.json` carries `attention`.
3. **The page** (Build step, change request, Studio, the job's status block) shows the build as live but not finished,
   with one plain line: first "A new data table may be readable by anyone until its access rules are deployed: keep
   real data out of it until then.", else that new screens may not save until the data tables are on Blocks, or that the app
   may still show its old words until the texts are synced, or that its own checks on the development environment did
   not pass (with how many test files failed). The change request's Development step stays open. A later delivered
   build of the project that finished the data tables or texts closes them there too, because every build retries
   what is still pending; a change's own checks test that change only, so only a later job of the same change or
   milestone closes them (`openAttention`).
4. **"Finish the steps after the deploy"** (delivery op `build.retryAfterDeploy`, offered when running the steps again
   can finish them): a job of the build's own kind and target with `{ afterDeploy: true, afterJobId }` runs only the
   data tables' and the texts' syncs again from what the records still hold pending, then the change's own checks
   again when they did not get through (`accept.json`) (`kinds/delivery.ts` `finishAfterDeploy`): no lane, no ticket
   move, no status change; its ErrorCode says what is still open, like any build's. One delivery job at a time, as for
   every build.

## When a change's checks fail: fix rounds, then development put back

A change whose own checks failed on development (`accept-failed`) is there but **not usable**: the change page, the
Release page (its list, a notice per change, the environment's promotion), the dashboard's release rows, the team
thread and the notifications say "on development, but not usable yet", never released or delivered
(`src/domain/afterDeploy.ts` `AfterDeployAttention.broken`, `changesNotUsable`, `releaseBroken`). Checks that could not
judge the change (`accept-not-run=ready|limit|time`) are not a failure and start nothing.

1. **What the checks found** (`official/failingChecks.ts`): the failing checks of the acceptance step's own result
   (`AcceptOutcome.checks`, verdict `failed`), each with the redacted output tail of the report for the developers
   (an engine without the result: the report alone). Kept on the engine host by job (`checks-found.json`: checks,
   outputs, deployed commits and repos, and the step's own result with the checks that could not judge) and on the
   change (`ChangeRequest.Checks`, JSON v1,
   `src/domain/changeChecks.ts`: every checked deploy with its environment, version, commits, counts and the failing
   checks by name with a short reason; fix rounds and a revert as runs of their own).
2. **A fix round** is a `change.build` of the same change with `{ fixChecks, afterJobId, baseJobId, round, auto,
   version }` (ActiveKey `change.build:<the build it follows>`): the lane's description is the change, the failing
   checks with their output, the deployed commits and the rule "fix the code, or the test where the test is wrong;
   nothing else changes" (`fixBlock`, in place of the tickets); the quick lane (the feature lane when it spans repos),
   the same gates, deploy, steps after the deploy and checks; a patch version of its own; no status change, no ticket
   move (its notes go on the build's tickets). Its commit is `fix: <the change>`. The lane starts from what the checks
   reported (`WorkAsk.failedChecks`, `--failed-checks`: the step's own result kept with that build, `reportedChecks`):
   the engine runs the failed test files on dev before its developers start and hands them the output; a check that
   could not judge the change is the environment's and never one to fix. After the round's deploy, `madp accept --also`
   runs those test files again with the change's own tests, also when the round did not touch them (in a repo the round
   did not change, `madp accept --only` runs exactly them on the code dev runs: `origin/<branch>`, else the clone's
   HEAD, as the engine's own lanes do). The change's record (`--change-record`,
   `docs/changes/<id>.md` in the repos) gets a "fix round <n>" entry; its head keeps the increment and the tickets of
   the build it fixes.
   **Depth** (`fixLaneOf`, `laneArgs`): an engine that takes `--fix-round` gets the round's number and the commits of
   the build (or round) it fixes (`--previous-commit`, `WorkAsk.fixesCommits`) and does the round with depth itself
   (engine `primitives/fix_round_ops.py`, QUICK-LANE.md "Fix rounds with depth"): a diagnose step on the strong model,
   deep (the strong model, a real turn budget, the full gate) unless only tests are shown to be wrong in round 1, a
   no-op guard against a change that touches nothing the failing checks exercise, and deploy, recheck, iterate while it
   makes progress (at most 3 deploys, 120 minutes). Its failing checks in one repo: the quick lane; in more: the
   feature lane; an engine without `--fix-round`: the feature lane (its planner is the strong model). The Factory waits
   180 minutes for such a round (`laneTimeoutMs`), reads the engine's `fixround` line (`fixLoopOf`) and says in the
   job's message how many deploy iterations it took, at what depth and how many changes were not a fix (09.11.2026
   CR-006: a 9-turn quick-lane developer changed one test parameter, the checks after the deploy were the same).
3. **The policy** (`Project.ChecksPolicy`, `cr.checksPolicy`, set on the change page's checks card; default
   `{ autoFixRounds: 2, autoRevert: true }`): after a build whose checks failed with failing test files, the engine
   queues fix rounds itself up to `autoFixRounds` per base build (`afterChecksDecision`); once those did not help it
   queues the revert when `autoRevert` allows. After a round a person started, for test data that could not be
   prepared, or with the policy off, a person decides on the change page: "Fix what the checks found" (the primary
   action), "Put development back" or "Run the checks again" (`cr.fixChecks` `{ action: "fix" | "revert" }`).
4. **Putting development back** (`official/revert.ts`): a `change.build` with `{ revertChecks, afterJobId, baseJobId,
   auto, version }` reverts the commits of the base build and its rounds on dev (`git revert --no-commit`, never a
   reset or force push; a tree with uncommitted files or a conflict with later work stops and a person decides) and
   commits exactly those files through the official quick lane (`--include` each file, `--allow-dirty`, a task that
   says the revert is complete), then the steps after the deploy and the checks. The change's record is never
   reverted (its rounds are the change's history): the lane writes a round that says development was put back and
   which commits were reverted, committed with the revert. Its own patch version (a dev release
   without the change); the releases of the reverted builds become `rolled-back`; the change goes back to `approved`
   with those tickets open again, and its next build gets what the checks found. Staging and production are never
   touched.
5. **Never on top of a broken one**: `cr.startBuild` refuses the next increment while the change is not usable
   (`delivery.checks.notUsable`), and `release.promote` refuses a version that carries a change that is not usable
   (`delivery.release.checksFailed`).
6. **Versions**: `cr.startBuild` gives every build a version above every version held now (every release in any
   environment, every change request's, every delivery build's input: a build that never finished still holds its
   version) and puts it in the job's input; the engine deploys under that version (a free patch when another deploy
   holds it: `freeVersion`), writes its own Release row (never adds itself to another build's), and writes the version
   really deployed back to the change request.

7. **Fair on a long-lived product** (09.11.2026, PrimaBook CR-006 and CR-007 were held back for hours by failures
   older than them). The engine's `madp accept` reports a file that fails the same way as before the change as "known
   before this change" (`AcceptOutcome.known`, `ChecksRun.known`: never a failure of the change, never a fix round's
   target, listed on the change's page with why and in the report). A person marks a failing check "known before this
   change" on the change's page with a short reason (`cr.markKnown`, `ChangeChecks.marks`; "Take the mark back" undoes
   it): the checks get the marks (`madp accept --known`, compared with the run they were made on, so a new failure of
   that file is the change's again), the fix round never targets them, and a build whose every failing check is marked
   is usable (`checksCleared`: the next build, a promotion and `cr.fixChecks` treat it so). A fix round names the
   change's earlier commits (`--change-commit`, to its lane and its checks: never "before this change"). The round's
   structured result (`fixresult`, madp-fix-round/1) gives what its recheck passed on the deployed commit (the checks
   after the deploy count it: `--passed-in-round`; the engine's own run ledger also reuses a recheck that FAILED on that
   commit, once, so `tests[].reused` reads "reused from the fix round's recheck at <time> on commit <sha>" on a passed or
   a failed file, and it paces the files against the registry's declared limits: a file it holds back is not judged
   with `limit` and the time it can run in its reason; engine MADP/QUICK-LANE.md "Limits") and the failing files its
   diagnosis put in the environment with
   evidence (`ChecksRun.diagnosed`): they stay failed (the test decides, never the model), the page shows the diagnosis
   beside them, and no automatic round starts for them (`fixTargets`, decision `environment`); an automatic round after
   one hands them to the lane as the environment's and still runs them after its deploy (`alsoChecks`). A quick lane
   that hands a fix round to the feature lane (exit 2) hands its diagnosis with it (`--diagnosis`). A refused mail
   service is the environment's (`accept-not-run=service`); a test whose fixture the checks did not prepare judged
   nothing (`accept-not-run=fixture`; the engine widens a narrowed fixtures run to what the selected tests use, and
   without widening never runs a test that names a fixture the run does not prepare). A fix round whose engine finds
   that the checks that failed are the environment's (madp-fix-round/1 `nothing_to_change`: every live check could not
   judge, or the diagnosis or the developer put every cause in the environment) changes and deploys nothing and ends
   normally: "<code> fix round <n>: nothing to change: the failing checks are the environment's (<reasons>); a person
   decides" (never a job failure; the change's page says how). Its job carries `ErrorCode` `nothing-deployed` (no delivery:
   `newestDelivered` skips it, so the build it followed keeps its open checks), the change's record keeps it with its
   reasons (`ChecksRun.nothing`), it is not one of the automatic rounds (`sparedRounds`), and the page says a person
   decides (`nothing`). A failure line says what happens next and who acts (`laneFailure`, `failureSentence`), never
   "the engine team has the details". The policy checkboxes show what the op stored (its answer
   goes into the page's cache; a read right after the write could still answer the value before it).

**Later: checks in a per-change preview before development.** The pieces do not assume dev: a checks run names its
environment (`ChecksRun.env`), the fix loop and the decision read only the record and the jobs, `fixBlock` takes the
environment, and the revert is only needed where a red build reached a shared environment. A preview step would run the
same `madp accept` against the preview, record its runs with `env: "preview"`, run fix rounds there, and promote only a
green build to dev.

## A start that really starts

Every delivery op that queues engine work (`build.start`, `cr.startBuild`, `cr.submit` and `cr.answer`,
`milestone.feedback`, `ticket.comment`, `milestone.accept`, `release.promote`, `build.retryAfterDeploy`) goes through
`functions/delivery/ops/common.ts` `startEngineJob`. Its dedupe key may name a job that already finished (a key that
collided with an earlier build's, or a count read before that build was visible); `jobs.create` now answers that job as
it is stored, and `startEngineJob` never takes it for a start: it asks again under a key derived from the finished job
(`<key>~<job id>`, so a replay gets the same new job), and after four finished jobs in a row fails with "This could not
be started. Try again in a moment." The start answers carry `jobStatus`; the web shows an answer whose job is not
queued, claimed or running as an error, never as "building", and a change still at "building" whose newest build
succeeded is never shown as being built (`changeFlow.ts` `changeStage`; `cr.startBuild` builds it again).

## The approved design and attached files

Before a `build.run` or `change.build` lane runs, `official/handoff.ts` copies into the working tree of every repository
of the product's registry:

- the client-approved design, at the paths the official dev agent reads (`MADP/agents/02-dev/AGENT.md`, Step 1.5): a
  native Figma design as `.madp/design/handoff.json`, `design-master.md`, `ux-plan.md`, `screens.json`, the exported
  `screen-<n>.png` files and the optional `design-tokens.json`; a Figma Make or Factory prototype as
  `.madp/design/figma-make.md` (and `prototype.html`). The Storage artifact must match the approved revision; a Figma
  design that is not approved for the current requirements stops the work before the lane starts
  (`design.figmaApprovalRequired`), an artifact that cannot be verified or placed too (`design.figmaHandoffRequired`);
- the files people attached to the work's tickets and their change requests, at
  `.madp/feedback/<run>/<ticket id | cr-<id>>/<file>` (a file that cannot be copied is named without a path).

The work description's "Design" section names them for the planner and the dev agents. They are never committed:
`.madp/` goes into the repository's `info/exclude`, and git must report nothing there before the lane starts (a
`.gitignore` that re-includes it, or the repository's own tracked files at those paths, stop the design instead), so
the lanes' preflight sees no dirty file and their commits, which take only the files the agents changed, cannot
include them. After the lane (also when it fails) the run's files are removed; the design goes when no other run of the
product still uses the repository (`.madp/runs/<run>`). A product without a Figma design and a work without attached
files leave the repositories and the description as they were.

## A change whose build stopped

The engine leaves a change request at "building" when its `change.build` job fails or is cancelled. The change request
page and the Release page's list read the change's newest `change.build` job (`changeFlow.ts` `buildStopped`): a stopped
job shows the build as stopped and offers "Start the build again"; `cr.startBuild` takes it as a retry (a new job).

## New features on existing products

A product attached as existing and live (Project Stage "release", a dev Release, no locked scope: no Feature rows) gets
its remaining features through change requests, one feature at a time. Products with a Factory scope keep the old way: a
new feature there is analysed with route "scope" and goes through Scope & success.

- **Asking.** The change request window and the Release page offer "Add feature" ("Add a feature" next to "Request a
  change"); the lane's line says the feature is built on the existing product in small builds. Changes and enhancements
  on such a product are about the product as a whole (no feature to pick).
- **Analysis** (`kinds/changes.ts`, `kinds/changes/ai.ts`, `hasFactoryScope`). The request is judged against what the
  product does today: its code (the FILE MAP, when its registry is on the host) and what the client told us. A new
  feature is planned as a feature delivery: up to 18 tickets, each in an increment; 1 to 4 increments (milestone-like
  builds, each a usable step with its goal); the parts it changes (API, web app, data); its code areas; the existing
  behaviour at risk and the data to migrate; 3 to 8 acceptance criteria; at most 3 questions when something is unclear
  (who uses it, what data, what it must not change). The engine splits any increment of more than 6 tickets into
  consecutive builds ("Send reminders (part 1 of 2)"), so no build becomes one huge change. There is no locked scope
  to clash with: `scopeChange` is always false and no clash question is asked. The stored Analysis carries the plan
  (`feature`: basis "existing-product", parts, increments; each ticket's `increment`) and route **"feature"**
  (`src/domain/changeAnalysis.ts`). A fix or a change on such a product stays a small change (route "fast").
- **Approval.** The change request page shows the plan before approval: the builds in order with their goals and
  tickets, the parts and code areas, risks and criteria. "Approve feature" (`cr.decide`) puts every increment's tickets
  on the board at once (PlanRef `cr:<id>:<k>`, in build order); `cr.startBuild` accepts route "feature".
- **Builds** (`kinds/delivery.ts` `changeBuild`, `featureIncrementOf`). Each `change.build` builds one increment: the
  first with open tickets. It runs the official feature lane (`runOfficialWork` kind "feature", never the quick lane)
  with `--max-steps` from `featureMaxSteps`: one step per ticket of the increment for each part it changes (API, web,
  data), at least 4, at most the lane's hard cap 12. The lane's description names the increment, its goal, the parts,
  the code areas, what earlier increments built (keep working) and what later ones add (leave room, do not build).
  Each increment is released to dev (a dev Release with its version). While increments are left, the change request
  goes back to "approved" and people are told the release is on dev; the page shows "Increment 1 of 3 is on
  development; try it, then build increment 2" with the primary action "Build increment 2 of 3". After the last
  increment the request is released-dev and goes on to stage and production like any change. A failed build of an
  increment is started again the usual way and builds the same increment.

## Messages people see

A failed lane says, in plain words, which step stopped and why in general terms. Examples: "the code did not pass the
checks", "the Blocks deployment failed". A lane whose change is deployed but whose own tests on dev did not pass says so
("… is deployed to dev, but needs attention …"), never that the build stopped. The lane's own output (tool warnings,
paths, exit codes) is written only to the engine log and the product's lane log.
