/** "Screens and look & feel" in the analysis document: the design lives in one place. First the look & feel (the
 *  design direction and the interactive product design, reviewed and approved here: the requirements step's own
 *  LookAndFeel / MakeDesignPanel, opened once the requirements are being written, editable while they are), then the
 *  scope's screens (the Scope & success page's ScreensSection, with its Preview and "Mark reviewed"), once the scope has
 *  them. Nothing is drawn that the design jobs did not return. */
import { useState } from "react";
import { CheckSquare, Eye, Palette } from "lucide-react";
import { useRequirementsContext } from "@/madp/blocks/requirements/context";
import { useRequirements } from "@/madp/blocks/requirements/hooks";
import { useEngineJobs } from "@/madp/blocks/engine/jobs";
import { useDesignScreens } from "@/madp/blocks/scope/hooks";
import { useScreensReview } from "@/madp/blocks/scope/mutations";
import { scopeErrorMessage } from "@/madp/blocks/scope/messages";
import { isLandingJob } from "@/madp/domain/landingPage";
import { LookAndFeel } from "@/madp/components/requirements/LookAndFeel";
import { ScreensSection } from "@/madp/components/scope/blocks/ScreensSection";
import { Button, Chip } from "@/madp/ui/kit";
import { partOpen, type AnalysisCtx } from "../../model";
import { PartCard, PartPlaceholder, PartSkeleton, plural, useScopeDoc } from "./shared";
import { useT } from "@/madp/i18n";

const ACTIVE = new Set(["queued", "claimed", "running"]);
const REQUIREMENTS_JOBS = ["requirements.draft"] as const;
const EMPTY: never[] = [];
const noop = () => {};

export function ScreensPart(props: AnalysisCtx) {
  const t = useT();
  // the look & feel is made while the requirements are written (approving it is part of approving them)
  const designOpen = partOpen("features", props.step);
  if (!designOpen) {
    return (
      <PartCard part="screens" action={<Chip tone="neutral">{t("analysis.workspace.scopeDoc.later", "Later")}</Chip>}>
        <PartPlaceholder text={t("analysis.workspace.screens.before", "Your designer sets the look & feel here once the requirements are being written: the design direction and an interactive design of the product for you to review and approve. The screens of the agreed scope follow with the scope.")} icon={<Palette size={16} strokeWidth={1.75} />} />
      </PartCard>
    );
  }
  return (
    <PartCard part="screens">
      <div className="flex flex-col gap-6">
        <LookAndFeelBlock projectId={props.projectId} />
        {partOpen("screens", props.step) && <ScopeScreens projectId={props.projectId} />}
      </div>
    </PartCard>
  );
}

/** The requirements step's Look & feel, with the same rule for when it may be changed and when it waits. */
function LookAndFeelBlock({ projectId }: { projectId: string }) {
  const ctx = useRequirementsContext(projectId);
  const reqs = useRequirements(projectId);
  const jobs = useEngineJobs(projectId, REQUIREMENTS_JOBS).data;
  if (reqs.isLoading || !ctx.ready) return <PartSkeleton rows={2} />;
  const requirements = reqs.data ?? EMPTY;
  const job = (jobs ?? []).find((j) => !isLandingJob(j) && ACTIVE.has(j.status)) ?? null;
  const drafting = job ? (/"purpose"\s*:\s*"suggestions"/.test(job.inputJson ?? "") ? "review" : "draft") : null;
  return (
    <LookAndFeel projectId={projectId} editable={ctx.open && ctx.canEditDesign}
      waiting={drafting === "draft" || requirements.length === 0} onChange={noop} />
  );
}

/** The scope's screens (design.generate results), shown once there are any: the look & feel above covers the time before. */
function ScopeScreens({ projectId }: { projectId: string }) {
  const t = useT();
  const doc = useScopeDoc(projectId);
  const screens = useDesignScreens(doc.ctx).data?.items ?? EMPTY;
  const review = useScreensReview(doc.ctx);
  const [preview, setPreview] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (doc.loading || screens.length === 0) return null;

  const version = doc.version;
  const draft = doc.page.phase === "draft";
  const reviewedAt = version?.screensReviewedAt ?? null;
  const reviewedBy = version?.screensReviewedBy ? doc.ctx.memberName(version.screensReviewedBy) : null;
  const when = reviewedAt ? new Date(reviewedAt) : null;
  const date = when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
  const count = plural(screens.length, t("analysis.workspace.screens.screenOne", "screen"), t("analysis.workspace.screens.screenMany", "screens"));
  const line = reviewedAt
    ? `${count} · ${t("analysis.workspace.screens.reviewed", "reviewed")}${reviewedBy ? ` ${t("analysis.workspace.screens.byName", "by {name}", { name: reviewedBy })}` : ""}${date ? ` ${t("analysis.workspace.screens.onDate", "on {date}", { date })}` : ""}`
    : `${count} ${t("analysis.workspace.screens.toLookThrough", "to look through")}`;
  const mark = (reviewed: boolean) => {
    if (!version) return;
    setError(null);
    review.mutate({ projectId, scopeVersionId: version.id, reviewed }, { onError: (e: unknown) => setError(scopeErrorMessage(e)) });
  };

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-5">
      <div className="flex flex-wrap items-center gap-2 rounded-block bg-surface2 px-4 py-2.5 text-[13px] text-ink2">
        <span className="min-w-0 flex-1">{line}</span>
        <Button size="sm" variant="ghost" icon={<Eye size={14} strokeWidth={1.75} aria-hidden />} onClick={() => setPreview(0)}>{t("analysis.workspace.screens.preview", "Preview")}</Button>
        {draft && doc.page.canEditFeatures && version && (reviewedAt
          ? <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => mark(false)}>{t("analysis.workspace.screens.notReviewed", "Not reviewed yet")}</Button>
          : <Button size="sm" variant="secondary" icon={<CheckSquare size={14} aria-hidden />} disabled={review.isPending} onClick={() => mark(true)}>
            {review.isPending ? t("analysis.workspace.saving", "Saving…") : t("analysis.workspace.screens.markReviewed", "Mark reviewed")}
          </Button>)}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <ScreensSection ctx={doc.ctx} locked={!draft} preview={preview} onPreviewChange={setPreview} />
    </div>
  );
}
