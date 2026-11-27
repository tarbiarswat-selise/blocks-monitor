# MADP Factory — the step standard (owner, 26.10.2026)

Owner: every step and section must be streamlined, easy, straightforward, effective — practical like a real software
company working role to role, so a NON-TECHNICAL client gets a STANDARDIZED delivery. Fewer steps, fewer visible
fields, agents do the work behind the scenes. Every step looks and behaves the same.

## Every step = one role, one deliverable, one action for you, one sign-off
| # | Step | Who works on it (role) | What they deliver (standard deliverable) | Your part | Sign-off → next |
|---|---|---|---|---|---|
| 1 | Project setup | Business agent (business analyst) | **Project brief** + organised material | answer the start questions, share material (no Must-haves or Approver setup) | **Start project analysis** |
| 2 | Understanding your project | Product manager | **What we understood** + answered questions | answer the questions (one at a time) | **Continue** |
| 3 | Goals & requirements | Product manager | **Requirements document**: goal, Must/Should/Could requirements with acceptance criteria, key workflows, not included, constraints | review, comment, ask for changes | **Approve requirements** |
| 4 | Scope & success | Product manager + solution architect | **Scope & delivery plan**: features, screens, milestones, success & performance targets | review screens, settle targets | **Lock the scope** (approver's sign-off, Gate 1) |
| 5 | Build | Development team (engineers + QA) | **Working previews** per milestone + test reports | try the preview, give feedback | **Accept the milestone** |
| 6 | Release | Release manager | **Release** to test/staging/production + release notes | approve the release, request changes | **Approve release** |

## The shared step frame (frontend/src/components/step/StepFrame.tsx) — every step uses it
1. Header row: step title · one-line status · ONE primary button (the sign-off or the next action).
2. A "who / delivers / your part" line: e.g. "Product manager · prepares your Requirements document · You: review and approve".
3. One row of checklist chips (✓/○ + short value), each opening its small window.
4. Optional agent line ("Your product manager is drafting… ▓▓▒░") with the shimmer bar while work runs behind the scenes.
5. The main area = the deliverable itself, readable like a document (plain words, few fields; edit in place or in windows).
6. One collapsed "Details" area for everything secondary (history, technical notes, discussions, raw lists).
Same layout before and after the sign-off (after: read-only, ticks kept, "Signed off by … on …", link to the next step).
Each deliverable can be downloaded/shared as a clean document (where a print/PDF exists, use it).

## Rules
- Plain words only; no technical jargon in the main area; at most 5–6 chips per step.
- Never show work-in-progress internals as fields to fill; show the result and ask for review.
- Agents prepare drafts; people review, comment, approve.
