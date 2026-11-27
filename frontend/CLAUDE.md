# MADP Factory frontend — working guidance

This folder is the active **Blocks-backed frontend and Node development backend**. Embedded Blocks IAM, Data Gateway, GitHub and private Storage are integrated. The SQLite adapter and local engine remain available only for explicit local development and tests; they must not silently replace cloud services. Do not change `engine/` as part of frontend integration work.

Start with `docs/END-TO-END-INTEGRATION-REVIEW-2026-10-29.md` and `README.md` for current behavior and gaps. `CONTEXT.md` retains the historical local baseline; `docs/BLOCKS-INTEGRATION.md` preserves the cloud-change chronology.

## Run
Node 24. From the repository root: `npm ci` once (installs exactly the committed root `package-lock.json` without
rewriting it; packages resolve from the root `node_modules`; never install inside `frontend/`), then:
```
npm --prefix frontend run cert     # configure/trust local HTTPS once
npm --prefix frontend run dev      # https://dbsaun.slsblx.com:5310
npm --prefix frontend run typecheck
```
Details: `README.md`. Reset/seed commands are destructive local-data operations, not Blocks setup or verification steps. The active cloud app requires real IAM credentials; any-password sign-in belongs only to the legacy local adapter.

## The product rules (read before changing any screen)
- `docs/design/STEP-STANDARD.md` — every journey step works like a software company, role to role: one role, one
  deliverable, one action for the client, one sign-off, on the shared `src/components/step/StepFrame.tsx`.
- `docs/design/FLOW-SPEC-setup.md` + `docs/design/project-setup-diagram.png` — the owner's project-setup diagram and
  how it maps onto the journey (the diagram is a guide, not the exact flow).
- Users are non-technical: plain words, few visible fields, one primary action per screen, secondary things folded into
  "Details". Never show "greenfield/brownfield/sanitization", and nothing in the UI may say prototype, mock, demo,
  sample, test data, fake or simulated. Agents prepare drafts; people review, comment, approve.
- Preserve the journey and progress UI. In Blocks mode, missing real engine work must remain explicitly unavailable/waiting; never start the local simulator to make it appear integrated.
- Autofill was removed by the owner on 08.11.2026; forms have no one-click fill and none is to be added back.

## Where things are
| Area | Path |
|---|---|
| Journey steps (ids → labels) | `src/domain/journey.ts`, journey bar `src/components/project/ProjectNav.tsx` |
| Shared step layout | `src/components/step/` |
| New project dialog | `src/components/guided/` |
| Project setup + setup windows + business agent | `src/components/business/`, `src/components/setup/` |
| Understanding / Goals & requirements / Scope & success | `src/components/{sanitization,requirements,scope}/` |
| Build / Release | `src/components/{build,board,delivery}/` |
| Business rules (ops) | `functions/**` (copy of the root's; changed freely here) |
| Local host (SQLite store, sign-in, files, data reads) | `server/local/` |
| Local engine (the agents' work) | `server/local/engine/` (`kinds/` = one writer per job kind) |
| Sample data | `seed/` (`seed/README.md` lists accounts and projects) |
| Tests | `test/*/vitest.config.ts`, `seed/vitest.config.ts`, `npx vitest run test/guided` |

## Working rules
- Keep `npx tsc --noEmit -p frontend` at 0 errors and every test suite green; never weaken a test.
- A new field requires UI/input/record changes and a matching Blocks schema. Reconcile cloud definitions with CLI dry-run and explicit approval; the legacy local store's schemaless behavior is not the production contract. Update fixtures only where appropriate.
- Don't commit the local store (`data/` is ignored). Don't commit or push unless the project owner says so.
