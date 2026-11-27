# Freshness: what is read and written how often

What matters to the person on screen is read near real-time; everything else is read calmly or in batches, so the Data
Gateway carries as little as it can. This page lists every client read on a clock and every periodic write the engine
makes, the tier each one has, and why.

## The tiers

`src/blocks/data/freshness.ts` defines them (`FRESHNESS_MS`, `freshnessQuery(tier, { busy })`):

| Tier | Pace | For | Rule |
|---|---|---|---|
| **LIVE** | 30 s while something runs, 60 s otherwise | what someone watches move: job status, the engine host cards | only while the tab is shown; never faster than the source changes (the engine heartbeat is 30 s) |
| **USAGE** | 10 s while an engine job runs, 60 s otherwise; at once when a job starts or ends | tokens, credit used and left, agents working: the credit pill and its panel, the account menu line, Plan and usage, the Build and 3D office usage pills ("This build" included), Usage & costs, the overview's credit tile, Credits & coupons | one shared query per workspace (`src/blocks/billing/usage.ts`); the server keeps an answer 5 s at most |
| **NEAR** | 60 s (120 s when the data says nothing runs) | overview tiles, AI accounts, purchase requests, the queue | figures that follow work with a short lag |
| **CALM** | 5 min | plans, coupons, settings, paywall, organization lists, the signed-in person's own name, super admin flag and platform permissions | change only by someone's edit; the edit's own mutation refreshes the screen at once |
| **BATCH** | 30 min, or when the job that makes it ends | engine sample history, generated artifacts, outputs, documents, wiki pages, design exports | produced, not watched |

Every tier:

- pauses while the tab is hidden (`refetchIntervalInBackground: false`). Coming back reads what is older than the
  focus window (30 s) once.
- backs off after failed reads (a 429, a busy host or a timeout all fail the read): the interval doubles with each
  failure in a row, up to 10 min, and returns to its pace with the next answer.
- keeps half its pace as `staleTime`, so a screen opened again within that time shows the cache without a read.

The Build, Board, Queue and Release lists keep their own clock (`src/blocks/data/livePoll.ts`): 5 s for the job list
while a job runs, 10 s for tickets and their moves while a job runs, 30 s for the records a job writes, and 60 s or
120 s when nothing runs. That clock sends every due list as one `POST /api/data`, stops while the tab is hidden, and
waits out the server's 429 or 503 pause.

## Client reads

"Before" is the code at `7bfc9a68`. "After" is this change.

| Data | Where | Before | Tier | After |
|---|---|---|---|---|
| Engine job list (Build, Board, Queue) | `blocks/delivery/hooks.ts`, `blocks/engine/jobs.ts` (live clock) | 5 s running, 60 s idle | LIVE | unchanged |
| Tickets and ticket moves | `blocks/delivery/hooks.ts` (live clock) | 10 s while a job runs | LIVE | unchanged |
| Change requests, milestones, previews, releases | `blocks/delivery/hooks.ts` (live clock) | 30 s, 120 s idle | NEAR | unchanged |
| Credit pill, usage card, account menu, Build and 3D office usage pills (`billing.summary`) | `components/billing/billingData.ts` (live clock) | 30 s while agents work, 60 s otherwise | USAGE | 10 s while a job of the workspace runs, 60 s otherwise; at once when a job in a list on screen starts or ends; 5 s server cache (12.11) |
| "This build" in the usage pill (`billing.jobs.usage`) | same | never shown | USAGE | read when the summary's used credit or tokens change (a charge landed), when a job starts or ends, and on mount; no clock of its own (12.11) |
| Engine host cards (`platform.engine.status`) | `components/platform/engineData.ts` | 30 s, **with a full day of samples per host every time** | LIVE | 30 s while a host runs work or has a queue, 60 s otherwise; **hosts only** (`samples: false`) |
| Engine sample history (24 h charts) | same | 30 s (part of the above) | BATCH | read in full when the page opens and then every 30 min. Between those reads each host's live reading is added as the newest point, so the charts still end at "now" |
| Overview: engine hosts tile | `components/platform/overviewData.ts` | 60 s with a day of samples | NEAR | 60 s, hosts only |
| Overview: usage this month | same | once per visit | USAGE | 10 s while a job runs on the platform, 60 s otherwise; 5 s server cache (12.11) |
| Overview: AI accounts tile | same | once per visit | NEAR | 60 s |
| Overview: pending purchase requests | same | once per visit | NEAR (idle) | 120 s |
| Overview: organization counts (`workspace.list`, audited) | same | on open, at most once per 5 min | CALM | unchanged: never on a clock, because every read writes an audit row |
| AI accounts page | `components/platform/engineData.ts` | 60 s | NEAR | 60 s |
| Credits: balances, credit history | `sections/CreditsSection.tsx` | 60 s | USAGE | 10 s while a job runs on the platform, 60 s otherwise; balances from a 5 s server cache (12.11) |
| Credits: purchase requests | same | 60 s | NEAR | 60 s |
| Credits: coupons, plans | same | 60 s | CALM | 5 min |
| Usage & costs report | `sections/UsageSection.tsx` | 60 s | USAGE | 10 s while a job runs on the platform, 60 s otherwise; 5 s server cache (12.11) |
| Plans, billing settings | `sections/PlansSection.tsx` | on open (30 s stale) | CALM | 5 min |
| Paywall settings and its organization list | `billing/PaywallSettingsCard.tsx`, `billing/checkoutData.ts` | on open | CALM | 5 min |
| Plan catalogue (`billing.plans.list`) | `components/billing/billingData.ts` | on open (5 min stale) | CALM | 5 min |
| Roles, people, organizations, audit, settings sections | `blocks/iam*`, `sections/*` | on open and after edits | CALM | unchanged (no clock) |
| The signed-in person's session profile: name, e-mail, super admin flag (`GET /api/auth/session`, from IAM) | `blocks/sessionFreshness.ts`, `blocks/session.ts`, followed by `blocks/workspaces/sync.ts` | at sign-in; the token keep-alive and a tab shown again refreshed the session, but the workspace store kept the sign-in's super admin flag and name | CALM | 12.11: every 5 min while the tab is shown, when the window or tab comes back (at most once per 30 s focus window), and at once after the app's own role changes (platform roles saved, deleted, assigned or removed; super admin granted or removed; IAM roles and access). The workspace store, its workspace list, the account button's role line and every permission check follow the same refreshed profile |
| The signed-in person's platform permissions (`me.access`, read-only: nothing written, no invitation accepted) | `blocks/workspaces/sync.ts` `refreshAccess` | once per sign-in (`me.bootstrap`) | CALM | 12.11: read with the profile above; a changed answer also reads the platform role list again, so the roles shown and the permissions agree |
| Pricing page plans (`GET /api/public/plans`) | `components/pricing/pricingData.ts` | on open (5 min stale); the four built-in plans when it could not be read | CALM | 12.11: the catalogue kept 5 min; a failed read is kept for no time (opening the page again or Try again reads it) and shows "Plans couldn't be loaded", never built-in plans |
| Bell (notifications) | `blocks/workspaces/bell.ts` | 60 s; 5 min while realtime is connected | NEAR | unchanged |
| Agent chat while it waits for a reply | `blocks/collab/chat.ts` | short poll only while awaiting | LIVE | unchanged |
| Feedback thread while open | `blocks/collab/feedback.ts` | 3 s while live | LIVE | unchanged |
| Scope outputs while a scope job runs; project being set up | `blocks/scope/hooks.ts`, `blocks/projects/reads.ts` (live clock) | job-bound | LIVE | unchanged |
| Clarifications while the analyst reads | `components/sanitization/*`, `analysis*/QuestionsStep.tsx` | 3 s while reading, else none | LIVE | unchanged |
| Brief and attachment status | `components/analysis/doc/briefQuery.ts` (`briefRefetchInterval`, shared by `understanding/UnderstandingStep.tsx`, `analysis*/AnalystColumn.tsx`, `ProductManagerPanel.tsx`, `AnalysisConversation.tsx`) | 3 s while files are read, **20 s otherwise** | LIVE | 3 s while files are read, 60 s otherwise (12.11: each read costs the server seven gateway reads) |
| Setup agent jobs | `components/setup/agent/data.ts` | 2 s active, **5 s idle** while live | LIVE | 12.11: the live clock while a reading runs (5 s); 20 s idle while the step is open |
| Design context | `blocks/requirements/designContext.ts` | 10 s, no cache | LIVE | 12.11: 30 s (`freshnessQuery("live")`), under the DesignBrief key so a finished design job reads it again, and at once after a requirements write that touched its sources |
| Dashboard jobs | `blocks/dashboard/hooks.ts` | only while a job is active | LIVE | unchanged |
| Landing page section while it is written | `components/requirements/LandingPageSection.tsx` | 3 s for as long as it says "being written" | LIVE | 12.11: 3 s for 10 minutes, then 60 s |

## Server reads

In the function host, `functions/billing/ops/readCache.ts`. The access check runs on every call, and only the
computed answer is shared:

| View | Before | After |
|---|---|---|
| `billing.summary` (every credit entry of the organization, subscription, plans, running jobs, pending requests) | read on every call | shared 5 s per organization (15 s until 12.11) |
| `billing.usage.report` (every usage entry of the period, and the platform's running jobs) | read on every call | shared 5 s per period and grouping (60 s until 12.11). A period that ends "now" (within 60 s), as the overview asks for it, is one key |
| `billing.balances.list` (every organization, every credit entry, and the platform's running jobs) | read on every call | shared 5 s (30 s until 12.11) |
| `billing.jobs.usage` (at most 20 jobs' usage entries by their unique key) | — | never cached |
| `platform.engine.status` | up to 1,450 samples per host on every call | `samples: false` reads only the host rows |

Any billing command, and any credit entry written through `writeEntry`, drops the affected summary (or all of them),
every report and the balances. A read that was in flight during a write never fills the cache. Usage the engine
charges from its own process (`server/local/engine/usage.ts`) is seen when the window ends: 5 s at most, half the 10 s
the usage screens read at while a job runs. Every sum pages through all its rows (the gateway's 100-row pages, up to
5,000 rows; more fails loudly, never a short sum).

## Engine writes

| Write | Where | Before | Tier | After |
|---|---|---|---|---|
| Engine host heartbeat (EngineHost row) | `server/blocks/engineWorker/heartbeat.ts` | 30 s | LIVE | unchanged |
| Host sample (EngineHostSample) | same | 1 per minute | BATCH (reads) | unchanged. One tiny insert a minute; batching it would only delay the charts |
| Sample retention prune | same | every 10 min, at most 50 | — | unchanged |
| AI account sync | `engineWorker/aiAccountSync.ts` | 60 s, changed fields only | NEAR | unchanged |
| Job progress lines (EngineJob Progress and Message) | `server/local/engine/run.ts` `step()` | per lane step, merged while a write is in flight | LIVE | unchanged |
| **Job lease heartbeat** (EngineJob) | `run.ts` `heartbeat()`, called by the driver (30 s) and by each lane or long step (20 s) | about 5 writes a minute per running job, all rewriting the same progress | LIVE (lease) | **a beat within 25 s of the row's last write writes nothing**: about 2 a minute. A failed write does not count, and the lease (120 s) is renewed at least every ~55 s |
| Ticket moves and ticket events | `kinds/delivery.ts` `moveTicket`, `noteAfterDeploy` | per lane transition | LIVE | unchanged: the Build page shows them |
| Usage capture (EngineJob.UsageJson + one CreditEntry per job) | `local/engine/usage.ts` | per lane exit | USAGE (reads) | unchanged. The official lane prints its usage only when it ends, so a running lane's tokens show when that lane ends (an engine gap) |
| Milestones, releases, previews, change request checks, notifications | `kinds/delivery.ts` | on completion | BATCH | unchanged |
| Design screens (PNG upload + DesignScreen row) | `kinds/feedback/screen.ts`, `kinds/scope/*` | after all screens are rendered, at the end of the job | BATCH | unchanged: already on completion |
| Wiki pages | `kinds/collab.ts` `wikiGenerate` | one row per page as it is written | BATCH | unchanged: each page's row is the resume checkpoint, and a run is a few pages |
| Lane logs, job logs, artifacts, context files | `official/madp.ts`, `run.ts`, `server/engine-context` | engine host's own disk only | — | unchanged: nothing is uploaded, so there is nothing to batch |
| Renewals, daily skills sync, failed-build notices | `engineWorker/worker.ts` | 1 h, 10 min, 60 s checks (rare writes) | CALM | unchanged |

## Measured

`test/platform/pageReads.test.ts` renders the real data hooks without a DOM over a fake function caller and counts
the calls over 30 minutes (two engine hosts). Run it with `READS_REPORT=1 … --disableConsoleIntercept` to print the
table.

| Page | Calls per minute, before → after | Engine samples read per minute, before → after |
|---|---|---|
| Engine & capacity | 2.0 → 2.0 | 5,760 → 96 |
| Platform overview | 1.0 → 3.5 (tiles that never refreshed now follow the work) | 2,880 → 0 |
| Credits & coupons (Balances tab) | 2.0 → 2.0 (balances now served from the 30 s server cache) | 0 → 0 |
| AI accounts | 1.0 → 1.0 | 0 → 0 |
| Build page | unchanged: at most 20 requests a minute while a build runs, 6 idle (`test/delivery/buildPageReads.test.ts`), plus the usage summary's function calls: 6 a minute while a build runs, 1 when nothing runs (one query for every pill on the page, 5 s server cache), and "This build" once per landed charge | — |

Engine side, for each running job: about 5–7 EngineJob writes a minute before, about 2–3 after
(`test/engine/heartbeat.test.ts`).
