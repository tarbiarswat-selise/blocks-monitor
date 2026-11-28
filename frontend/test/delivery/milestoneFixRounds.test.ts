// A milestone's build whose own checks fail after its deploy (Lunch Poll, milestone 2, 28.11.2026: the design check
// found 1 of 9 screens below the bar, the job ended "not finished after the deploy (accept-failed)" and nothing
// happened by itself) goes through the same loop as a change (src/domain/changeChecks.ts MILESTONE_FIX): fix rounds of
// that milestone, bounded by the project's policy (autoFixRounds, the same default as for changes), never a revert;
// the build page says "Fixing what the checks found in milestone 2 — round 1 of 2"; once a round's checks pass the
// milestone is ready to try as usual; once the rounds are used, the page asks the person (today's line).
//   npx vitest run --config test/delivery/vitest.config.ts test/delivery/milestoneFixRounds.test.ts
import { describe, expect, it } from "vitest";
import type { EngineJob } from "@/blocks/engine/types";
import {
  DEFAULT_AUTO_FIX_ROUNDS, afterChecksDecision, baseJobOf, checksPolicyOf, fixRoundInput, fixRoundOf, isMilestoneFixRound, milestoneChecksPolicy, redBuildsOf,
  roundsOf, type ChecksJob,
} from "@/domain/changeChecks";
import { deliveryTargetOf, newestDelivered, openAttention } from "@/domain/afterDeploy";
import { buildStep, milestoneFixingOf, type StepMilestone } from "@/components/build/buildStep";
import { openAfterDeploy } from "@/components/build/afterDeployUi";

const T0 = Date.parse("2026-11-28T08:00:00.000Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

const job = (id: string, status: EngineJob["status"], input: Record<string, unknown>, createdMin: number, o: Partial<EngineJob> = {}): EngineJob => ({
  id, workspaceId: "w", projectId: "p", kind: "build.run", status, inputJson: JSON.stringify({ projectId: "p", milestoneId: "m2", ...input }),
  outputRefs: [], progress: 40, message: null, errorCode: null, attempts: 1, claimedBy: null, claimedAt: at(createdMin + 1),
  finishedAt: status === "succeeded" || status === "failed" ? at(createdMin + 20) : null, createdBy: null, createdAt: at(createdMin), updatedAt: null, ...o,
});
const view = (j: EngineJob): ChecksJob => ({ id: j.id, kind: j.kind, status: j.status, inputJson: j.inputJson });
const round = (id: string, n: number, after: string, status: EngineJob["status"], min: number, o: Partial<EngineJob> = {}) =>
  job(id, status, fixRoundInput("p", { changeRequestId: "", milestoneId: "m2", afterJobId: after, baseJobId: "b", round: n, auto: true, version: "" }), min, o);

/** Milestone 2's build: on development, its checks failed (the design check: 1 of 9 screens below the bar). */
const RED = "after-deploy:accept-failed=1/9";
const BASE = job("b", "succeeded", {}, 0, { errorCode: RED });

describe("a milestone's fix round: the same input and rounds as a change's", () => {
  it("is a build.run with fixChecks that names its milestone; counted by its base build", () => {
    const input = fixRoundInput("p", { changeRequestId: "", milestoneId: "m2", afterJobId: "b", baseJobId: "b", round: 1, auto: true, version: "" });
    expect(input).toEqual({ projectId: "p", milestoneId: "m2", fixChecks: true, afterJobId: "b", baseJobId: "b", round: 1, auto: true });
    const r1 = round("r1", 1, "b", "succeeded", 30);
    expect(fixRoundOf(r1)).toEqual({ changeRequestId: "", milestoneId: "m2", afterJobId: "b", baseJobId: "b", round: 1, auto: true, version: "" });
    expect(isMilestoneFixRound(r1)).toBe(true);
    expect(deliveryTargetOf(r1)).toBe("m2");
    expect(baseJobOf(r1, [BASE, r1])).toBe("b");
    expect(roundsOf([BASE, r1].map(view), "b").map((j) => j.id)).toEqual(["r1"]);
    expect(redBuildsOf([BASE, r1].map(view), "b").map((j) => j.id)).toEqual(["b", "r1"]);
    // a milestone's ordinary build or feedback round is none; neither is a build.run without its milestone
    expect(fixRoundOf(BASE)).toBeNull();
    expect(fixRoundOf(job("f", "succeeded", { feedback: true }, 0))).toBeNull();
    expect(fixRoundOf({ kind: "build.run", inputJson: JSON.stringify({ fixChecks: true, afterJobId: "b" }) })).toBeNull();
    // a change's round is unchanged
    expect(fixRoundInput("p", { changeRequestId: "c1", afterJobId: "j", baseJobId: "j", round: 1, auto: true, version: "2.0.1" }))
      .toEqual({ projectId: "p", changeRequestId: "c1", fixChecks: true, afterJobId: "j", baseJobId: "j", round: 1, auto: true, version: "2.0.1" });
  });

  it("the project's rounds (the same default as a change's), then a person decides; never a revert", () => {
    const policy = milestoneChecksPolicy(checksPolicyOf(null));
    expect(policy).toEqual({ autoFixRounds: DEFAULT_AUTO_FIX_ROUNDS, autoRevert: false });
    const me = (j: EngineJob) => view({ ...j, status: "running" });
    // the build's checks failed: round 1
    expect(afterChecksDecision([view(BASE)], me(BASE), 1, policy)).toEqual({ action: "fix", next: { round: 1, baseJobId: "b", afterJobId: "b" } });
    // round 1's checks failed again: round 2 of the same base build
    const r1 = round("r1", 1, "b", "running", 30);
    expect(afterChecksDecision([BASE, r1].map(view), me(r1), 1, policy)).toEqual({ action: "fix", next: { round: 2, baseJobId: "b", afterJobId: "r1" } });
    // round 2 failed: the rounds are used, a person decides (a change would be put back here; a milestone never)
    const r2 = round("r2", 2, "r1", "running", 60);
    expect(afterChecksDecision([BASE, { ...r1, status: "succeeded" as const }, r2].map(view), me(r2), 1, policy)).toEqual({ action: "wait", why: "rounds-used" });
    // a project that fixes nothing by itself, and test data that could not be prepared: a person decides at once
    expect(afterChecksDecision([view(BASE)], me(BASE), 1, milestoneChecksPolicy(checksPolicyOf({ autoFixRounds: 0, autoRevert: true })))).toEqual({ action: "wait", why: "policy-off" });
    expect(afterChecksDecision([view(BASE)], me(BASE), 0, policy)).toEqual({ action: "wait", why: "no-failing-tests" });
    // a feedback round is a build of its own: its rounds start again at 1
    const fb = job("fb", "running", { feedback: true }, 120);
    expect(afterChecksDecision([BASE, r1, r2, fb].map(view), view(fb), 1, policy)).toEqual({ action: "fix", next: { round: 1, baseJobId: "fb", afterJobId: "fb" } });
  });

  it("a round whose checks pass closes the build's open checks (the milestone's newest delivered build)", () => {
    const green = round("r1", 1, "b", "succeeded", 30);
    const jobs = [BASE, green];
    expect(openAttention(BASE, newestDelivered(jobs))?.broken).toBe(true);
    expect(newestDelivered(jobs, (j) => deliveryTargetOf(j) === "m2")?.id).toBe("r1");
    expect(openAfterDeploy(jobs, { kind: "build.run", id: "m2" })).toBeNull();
    // still red after the rounds: the page's line asks the person, as today
    const red = round("r1", 1, "b", "succeeded", 30, { errorCode: RED });
    const open = openAfterDeploy([BASE, red], { kind: "build.run", id: "m2" })!;
    expect(open.job.id).toBe("r1");
    expect(open.attention.broken).toBe(true);
    expect(open.attention.line).toContain("send what does not work to the development team as feedback on the milestone");
  });
});

// ------------------------------------------------------------------ the build page

const M1: StepMilestone = { id: "m1", number: 1, name: "Create a poll", sortOrder: 1, status: "done", acceptedAt: at(-600) };
const tickets = [{ milestoneId: "m2", column: "done" }, { milestoneId: "m2", column: "done" }];

/** The Build step as BlocksBuildView builds it (the milestone in focus, its open steps after the deploy). */
function page(m2Status: string, jobs: EngineJob[], o: { preview?: boolean; fixRounds?: number } = {}) {
  const m2: StepMilestone = { id: "m2", number: 2, name: "Vote", sortOrder: 2, status: m2Status, acceptedAt: null };
  return buildStep({
    milestones: [M1, m2], tickets, jobs,
    previewOf: (id) => (id === "m2" && o.preview ? { url: "https://m2-lunch.example.test", version: "0.2.0", status: "ready", createdAt: at(90) } : null),
    gate: { milestone: null, enabled: false, reason: null }, tests: () => null, canAccept: true,
    feedback: () => ({ open: 0, total: 0 }), previewOpened: () => true,
    unfinished: (id) => openAfterDeploy(jobs, { kind: "build.run", id })?.attention ?? null,
    ...(o.fixRounds !== undefined ? { fixRounds: o.fixRounds } : {}),
  });
}

describe("the build page while the engine fixes what a milestone's checks found", () => {
  it("queued and running: 'Fixing what the checks found in milestone 2 — round 1 of 2', in plain words", () => {
    const queued = page("building", [BASE, round("r1", 1, "b", "queued", 25)]);
    expect(queued.fixing).toEqual({ round: 1, of: 2, queued: true });
    expect(queued.status).toBe("Fixing what the checks found in milestone 2 — round 1 of 2");
    expect(queued.tone).toBe("progress");
    expect(queued.agent?.text).toBe("The development team is picking up fix round 1 of 2 of milestone 2");
    expect(queued.primary.kind).toBe("watch");

    const running = page("building", [BASE, round("r1", 1, "b", "running", 25, { progress: 55 })]);
    expect(running.status).toBe("Fixing what the checks found in milestone 2 — round 1 of 2");
    expect(running.agent).toEqual({ text: "The development team is fixing what the checks found in milestone 2 (round 1 of 2)", progress: 55 });

    // round 2, and a project that allows one round only (never "round 2 of 1")
    expect(page("building", [BASE, round("r1", 1, "b", "succeeded", 25, { errorCode: RED }), round("r2", 2, "r1", "running", 50)]).status)
      .toBe("Fixing what the checks found in milestone 2 — round 2 of 2");
    expect(page("building", [BASE, round("r1", 1, "b", "running", 25)], { fixRounds: 1 }).status).toBe("Fixing what the checks found in milestone 2 — round 1 of 1");
    expect(milestoneFixingOf({ kind: "build.run", status: "running", inputJson: round("r2", 2, "r1", "running", 0).inputJson }, 1)).toEqual({ round: 2, of: 2, queued: false });
  });

  it("a round on a milestone already ready to try (a feedback round's checks failed): the same words", () => {
    const fb = job("fb", "succeeded", { feedback: true }, 100, { errorCode: RED });
    const step = page("preview-ready", [BASE, fb, { ...round("r1", 1, "fb", "running", 130), inputJson: JSON.stringify({ projectId: "p", milestoneId: "m2", fixChecks: true, afterJobId: "fb", baseJobId: "fb", round: 1, auto: true }) }], { preview: true });
    expect(step.phase).toBe("building");
    expect(step.status).toBe("Fixing what the checks found in milestone 2 — round 1 of 2");
  });

  it("after a round whose checks pass, the milestone is ready to try as usual", () => {
    const step = page("preview-ready", [BASE, round("r1", 1, "b", "succeeded", 25)], { preview: true });
    expect(step.fixing).toBeNull();
    expect(step.phase).toBe("review");
    expect(step.status).toBe("Milestone 2 is ready to try");
    expect(step.primary.kind).toBe("accept");
  });

  it("the rounds used and its checks still failing: the person is asked, as today", () => {
    const jobs = [BASE, round("r1", 1, "b", "succeeded", 25, { errorCode: RED }), round("r2", 2, "r1", "succeeded", 50, { errorCode: RED })];
    const step = page("preview-ready", jobs, { preview: true });
    expect(step.fixing).toBeNull();
    expect(step.status).toBe("Milestone 2 is ready to try, but not usable yet");
    expect(openAfterDeploy(jobs, { kind: "build.run", id: "m2" })!.attention.line).toMatch(/send what does not work to the development team as feedback on the milestone; after the fix, "Finish the steps after the deploy" runs the checks again\.$/);
  });

  it("an ordinary build of the milestone is never called a fix round", () => {
    const step = page("building", [job("b", "running", {}, 0)]);
    expect(step.fixing).toBeNull();
    expect(step.status).toMatch(/^Building milestone 2/);
  });
});
