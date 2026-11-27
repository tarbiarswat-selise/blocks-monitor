/** The scope parts of the analysis document (Features & user stories, Screens and look & feel, Milestones, Success
 *  metrics): one read of the scope plan for all of them and the card every part sits in. Reads only through the scope
 *  hooks the Scope & success page uses (src/blocks/scope/hooks.ts); React Query shares them, so four parts make one set
 *  of reads. Front end only. */
import type { ReactNode } from "react";
import { FilePen, FileText } from "lucide-react";
import { useScopeContext, type ScopeContext } from "@/madp/blocks/scope/context";
import { useBuildJobs, useFeatures, useMilestones, useScopeJobs, useScopeVersion, useStories } from "@/madp/blocks/scope/hooks";
import { scopeErrorMessage } from "@/madp/blocks/scope/messages";
import type { FeatureRecord, MilestoneRecord, ScopeVersionRecord, StoryRecord } from "@/madp/blocks/scope/records";
import type { WorkspacePermission } from "@/madp/domain/rbac";
import { scopePageState, type ScopePageState } from "@/madp/components/scope/blocks/pageState";
import { useJobRefresh } from "@/madp/components/scope/blocks/useJobRefresh";
import { Chip } from "@/madp/ui/kit";
import { cn } from "@/madp/lib/cn";
import { DOC_PART_LABEL, type DocPart } from "../../model";
import { t, useT } from "@/madp/i18n";

const EMPTY: never[] = [];
const ACTIVE = new Set(["queued", "claimed", "running"]);
/** what the scope draft and the success job write: read again as soon as they are done (as the scope page does) */
const DRAFT_SCHEMAS = ["ScopeVersion", "Feature", "Story", "Milestone"] as const;
const SUCCESS_SCHEMAS = ["ScopeVersion"] as const;
const WATCHED: readonly WorkspacePermission[] = ["requirements.edit", "milestones.edit", "scope.lock", "comment"];

export interface ScopeDoc {
  ctx: ScopeContext;
  version: ScopeVersionRecord | null;
  features: readonly FeatureRecord[];
  stories: readonly StoryRecord[];
  milestones: readonly MilestoneRecord[];
  /** the first reads are on their way */
  loading: boolean;
  /** the plan could not be read: what to tell the person (null when it was read) */
  error: string | null;
  /** read the plan again */
  retry: () => void;
  /** the business analyst is drafting the plan from the requirements (scope.draft) */
  drafting: boolean;
  /** draft / locked / buildStarted / released and what the person may change (the scope page's own rule) */
  page: ScopePageState;
}

/** The scope plan as the Scope & success page reads it. */
export function useScopeDoc(projectId: string): ScopeDoc {
  const ctx = useScopeContext(projectId);
  const versionQ = useScopeVersion(ctx);
  const version = versionQ.data ?? null;
  const featuresQ = useFeatures(ctx, version);
  const storiesQ = useStories(ctx, version);
  const milestonesQ = useMilestones(ctx, version);
  const jobs = useScopeJobs(ctx);
  const buildJobs = useBuildJobs(ctx).jobs;
  useJobRefresh(ctx, jobs.draft, DRAFT_SCHEMAS);
  useJobRefresh(ctx, jobs.success, SUCCESS_SCHEMAS);
  const permissions = WATCHED.filter((p) => ctx.can(p));
  const page = scopePageState({ stage: ctx.project?.stage ?? "business", version, permissions, buildJobs });
  return {
    ctx,
    version,
    features: featuresQ.data?.items ?? EMPTY,
    stories: storiesQ.data?.items ?? EMPTY,
    milestones: milestonesQ.data?.items ?? EMPTY,
    loading: ctx.status === "loading" || versionQ.isLoading || featuresQ.isLoading || storiesQ.isLoading || milestonesQ.isLoading,
    error: ctx.status === "error" ? scopeErrorMessage(ctx.error) : versionQ.isError && !version ? scopeErrorMessage(versionQ.error) : null,
    retry: () => void versionQ.refetch(),
    drafting: Boolean(jobs.draft && ACTIVE.has(jobs.draft.status)),
    page,
  };
}

/** "Draft" / "Scope version 2 · locked": the plan's state, shown beside a part's heading. */
export function versionChip(doc: ScopeDoc): ReactNode {
  const v = doc.version;
  if (!v) return null;
  const many = v.number > 1;
  return doc.page.phase === "draft"
    ? <Chip tone="neutral">{many ? t("analysis.workspace.scopeDoc.versionDraft", "Version {n} · draft", { n: v.number }) : t("analysis.workspace.scopeDoc.draft", "Draft")}</Chip>
    : <Chip tone="success">{many ? t("analysis.workspace.scopeDoc.versionLocked", "Version {n} · locked", { n: v.number }) : t("analysis.workspace.scopeDoc.locked", "Locked")}</Chip>;
}

/** The card a part of the document sits in: its heading is the part's name in the document. */
export function PartCard({ part, action, children, className }: { part: DocPart; action?: ReactNode; children: ReactNode; className?: string }) {
  const headingId = `doc-part-${part}-title`;
  return (
    <section id={`doc-part-${part}`} data-doc-part={part} aria-labelledby={headingId} tabIndex={-1}
      className={cn("scroll-mt-[calc(var(--project-nav-h,var(--topbar-h,0px))+24px)] rounded-card bg-surface shadow-card outline-none dark:ring-1 dark:ring-line", className)}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 pt-5 md:px-6">
        <h2 id={headingId} className="min-w-0 text-[17px] font-medium tracking-tight text-ink">{DOC_PART_LABEL[part]}</h2>
        {action && <div className="ml-auto flex flex-wrap items-center gap-2">{action}</div>}
      </header>
      <div className="px-5 pb-5 pt-4 md:px-6">{children}</div>
    </section>
  );
}

/** The calm note a part shows before it has content: what the business analyst writes here, and when. */
export function PartPlaceholder({ text, working, icon }: { text: ReactNode; working?: boolean; icon?: ReactNode }) {
  return (
    <div role={working ? "status" : undefined}
      className={cn("flex items-start gap-3 rounded-block px-4 py-3.5 text-[14px]",
        working ? "bg-ai-soft text-[rgb(var(--c-ai-text))]" : "bg-surface2 text-ink2")}>
      <span aria-hidden className="mt-0.5 shrink-0">
        {working ? <FilePen size={16} className="animate-pulse" /> : icon ?? <FileText size={16} strokeWidth={1.75} />}
      </span>
      <p className="min-w-0 max-w-[68ch]">{text}</p>
    </div>
  );
}

/** The few rows a part shows while its first reads are on their way. */
export function PartSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="hatched h-10 rounded-block bg-surface2/60" />)}
    </div>
  );
}

/** The plan could not be read: says so plainly with a way to try again. */
export function PartError({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const t = useT();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-block bg-surface2 px-4 py-3 text-[14px] text-ink2">
      <span className="min-w-0 flex-1">{text}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}
          className="rounded-full px-3 py-1 text-[13px] font-medium text-[rgb(var(--c-accent-text))] outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-accent/50">
          {t("analysis.workspace.scopeDoc.retry", "Retry")}
        </button>
      )}
    </div>
  );
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
