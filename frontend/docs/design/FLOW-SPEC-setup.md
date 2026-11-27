# MADP Factory — guided project start, v1 spec (26.10.2026)

Inputs: the owner's PROJECT SETUP diagram (docs/design/project-setup-diagram.png)
and the owner's corrections (memory: the diagram is technical and not a correct flow; the current app flow is closer;
cover the diagram's information; users are non-technical; very interactive; success & performance under scope; no
ticket-board step; review before moving on). All work happens in `frontend/` (local app, port 5310) only.

> **DELIVERY ORDER (owner, 26.10): step by step, never everything at once.** Round 1 = guided-start screens 1–4 only
> (what are you building → about your project → goal & users → where the code/product is), the progress bar, the
> full-screen experience with Phillip, Autofill, and the hand-off into today's Project setup page. Everything else in
> this spec (screens 5–8, B, C, D, label renames beyond what round 1 needs) waits for the owner's go, round by round.

## Journey (labels for non-technical people; ids/routes unchanged)
| Step id | Old label | New label | What happens |
|---|---|---|---|
| business | Business | **Project setup** | the guided start (below) + the project's material (documents tree, notes, files) |
| sanitization | Product sanitization | **Understanding your project** (brownfield: "Understanding your product") | the product manager (Rajiv) analyses: open questions, decisions, first requirements |
| requirements | Requirements & objective | **Goals & requirements** | objective, requirements with priorities, workflows, exclusions, constraints; comments/feedback as today |
| scope | Scope confirmation | **Scope & success** | features/stories/milestones as today + new **Success & performance** section; review & lock |
| board/build | Build | Build | unchanged |
| release | Release | Release | unchanged |
Never show the words greenfield / brownfield / sanitization in the UI; use "new product" / "existing product".

## A. Guided start (replaces today's /new form as the main way to start)
Full-screen focused experience (app chrome hidden like /new/cinematic), one question per screen, big friendly choices,
keyboard friendly (Enter = continue), smooth transitions. A host asks the questions: **Phillip, business agent**
(same character as the 3D office; a portrait/avatar consistent with the 3D characters). Every screen has Autofill.
Entry points: Home's "What are you going to build today?" box (its text pre-fills the description), the Projects page
"New project" button, the empty state. The 3D cinematic start (/new/cinematic) stays reachable as is.

**Progress bar** (top, full width): a gradient bar filled up to the current step; inside the filled part a light
shimmer keeps sweeping forward ("pushing" toward the next step) while the person is on that step; on continue it
eases forward to the next step; "Step 3 of 8" text. Respect prefers-reduced-motion. Reuse the same bar component
in the project page's journey stepper (filled to the current journey step with the same shimmer).

Screens (both paths share 1–3 and 7–9):
1. **What are you going to build today?** → "Something new" (= greenfield) · "Improve something we already have"
   (= brownfield) · "Rebuild an existing product on a new platform — coming soon" (disabled, = greyfield).
2. **Tell me about your project** → name, short description (pre-filled from Home's text).
3. **What should it achieve?** → business goal (one or two sentences, helper chips like "save time", "sell online",
   "replace spreadsheets"), and **Who will use it?** → target users (chips + free text).
4. (new product) **Where should we keep the code?** → "Create a new repository for me" (recommended; owner from the
   connected GitHub account, name suggested from the project name, private/internal) · "Use a repository I already
   have" (GitHub picker, placeholder connect as today) · starting branch under "More options" (default main) ·
   optional "We already have a SELISE Blocks project" (project name/key, optional).
4. (existing product) **Where is your product today?** → GitHub repository + branch (picker as today), **Where can we
   see it running?** application URL (optional), **Is there a safe test version we can use?** yes/no + URL + how to
   get access (no passwords: "who gives access"), **How is it started?** run instructions (optional, plain text).
5. (existing product) **What would you like to change?** intended changes (free text + chips) and existing docs upload.
   (new product) **Share what you already have** → upload BRD/PRD/briefs/notes (drag & drop) or skip.
6. **What must it do?** → must-haves / key features & workflows (add items quickly, each with priority Must/Should/
   Could), **What should we leave out?** exclusions, **Anything we must respect?** constraints (deadline, budget,
   compliance, languages…). All optional except at least a description or one must-have or one document.
7. **Who approves the result?** → approval owner (pick a workspace member; default the creator).
8. **Review** → summary cards per section with "Edit" (jumps back, keeps everything); completeness check: missing
   required items are listed and each links to its screen; connection status of the repository.
   Buttons: **Save as draft** (creates/updates the project at Project setup, nothing starts) · **Start project
   analysis** (creates/updates and hands over to step 2; disabled with reasons while incomplete).
Draft: the guided start can be resumed from the project's Project setup page ("Continue setup"). Answers become
project fields + Business material: a "Project brief" note (basics, goal, users, must-haves, exclusions, constraints,
intended changes) in a "Setup" folder, uploaded documents in that folder too, so the existing analysis reads them.

Required to start analysis: type, name, description, business goal, target users, approval owner; existing product:
repository + branch; new product: repository choice (create or existing). Everything else optional.

## B. Project setup page (the business step)
Shows the setup summary (cards, editable, "Continue setup" if a draft) above today's documents tree/notes/files and
repository card. The hand-over action is named **Start project analysis** and runs the same review/completeness check.

## C. Goals & requirements (requirements step)
Keep today's flow (engine-generated objective & requirements, comments/feedback/second opinion). Add from the diagram:
priority per requirement (Must/Should/Could), **Workflows** (key user journeys), **Not included** (exclusions) and
**Constraints** lists, pre-filled from the setup answers and editable; the engine's draft uses them.

## D. Scope & success (scope step)
Today's features/stories/milestones/second opinion/lock + a **Success & performance** section before lock:
success outcome ("How will we know it worked?"), expected users (number/range), response time target, data volume,
availability/peak times (optional) — each value can be marked **"Not sure yet — ask the product manager"**; unsure items
become open questions for Rajiv (product manager) that must be answered or accepted before the scope can be locked.
Collect-later items from the diagram appear as a small "Needed later" checklist where they belong (UX/Figma link at
the design screens, development/test setup before Build, staging before Release) — informational only in v1.

## E. Removed
"Connect the ticket board" — not a step; MADP uses its own board.

## Data (local app is schemaless; keep the ops/records consistent)
Project: Goal, TargetUsers, ApprovalOwnerUserId, AppUrl, TestEnv (JSON: available, url, accessHow), RunInstructions,
IntendedChanges, BlocksProjectRef, SetupStatus ("draft"|"complete"), SetupAnswers (JSON, for resuming).
Requirements: Priority; RequirementsExtras (workflows, exclusions, constraints) per project/version.
Scope: SuccessTargets (JSON: outcome, users, responseTime, dataVolume, availability, each {value, unsure}).
Seed: give every seeded project plausible values; local engine uses them (analysis/requirements/scope text, PM
questions for unsure success targets). Autofill covers every new screen (choice cards included).

> **Owner change (26.10):** no 3D/characters for now; the guided start is an in-app modal-based stepper opened from "New project" and the left rail "+" (not a full-screen route). 3D comes after the flow is confirmed.
