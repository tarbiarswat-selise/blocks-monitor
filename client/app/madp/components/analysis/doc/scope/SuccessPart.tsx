/** "Success metrics" in the analysis document: the scope's success & performance targets shown straight away as metrics
 *  (metric, target, how it is checked, where it stands), no clicks to reveal them. A target marked "Not sure yet" shows
 *  its question for the business analyst and his answer. "Edit targets" opens the Scope & success page's own window
 *  (SuccessWindow) and saves through the same op (scope.success.save); a newly unsure value goes to the business analyst
 *  as it does there. Answering his questions one by one stays on the Scope & success section. */
import { successDetailWords, successShortName } from "@/madp/components/requirements/domainLabels";
import { useState } from "react";
import { Gauge, PencilLine } from "lucide-react";
import { useSuccessAsk, useSuccessSave } from "@/madp/blocks/scope/mutations";
import { scopeErrorMessage } from "@/madp/blocks/scope/messages";
import {
  SUCCESS_KEYS, emptyKeys, emptyTargets, isBlank, openQuestionKeys, targetState,
  type SuccessKey, type SuccessTargets, type TargetState,
} from "@/madp/domain/successTargets";
import { SuccessWindow } from "@/madp/components/scope/blocks/SuccessSection";
import { ScopeFeedbackButton } from "@/madp/components/scope/blocks/ScopeFeedback";
import { FeedbackItem } from "@/madp/components/feedback/FeedbackItem";
import { Button, Chip } from "@/madp/ui/kit";
import type { ChipTone } from "@/madp/data/types";
import { partOpen, type AnalysisCtx } from "../../model";
import { PartCard, PartError, PartPlaceholder, PartSkeleton, useScopeDoc, versionChip } from "./shared";
import { t, useT } from "@/madp/i18n";

const NO_TARGETS = emptyTargets();

/** How the team checks each kind of target (the same for every project; the target itself is the project's). */
const HOW_CHECKED: Record<SuccessKey, string> = {
  get outcome() { return t("analysis.workspace.success.howOutcome", "Compared with your numbers after launch"); },
  get users() { return t("analysis.workspace.success.howUsers", "Tested with this many people at the same time before release"); },
  get responseTime() { return t("analysis.workspace.success.howResponseTime", "Timed on the main pages and searches before release"); },
  get dataVolume() { return t("analysis.workspace.success.howDataVolume", "Tested with this much data before release"); },
  get availability() { return t("analysis.workspace.success.howAvailability", "Planned around for releases and maintenance"); },
};

/** where one target stands, in the Scope & success page's words */
const STATE: Record<TargetState, { tone: ChipTone; text: string }> = {
  set: { tone: "success", get text() { return t("analysis.workspace.success.stateSet", "Agreed"); } },
  missing: { tone: "neutral", get text() { return t("analysis.workspace.success.stateMissing", "Not set"); } },
  open: { tone: "warning", get text() { return t("analysis.workspace.success.stateOpen", "Question for the business analyst"); } },
  proposed: { tone: "ai", get text() { return t("analysis.workspace.success.stateProposed", "Answer to review"); } },
  accepted: { tone: "neutral", get text() { return t("analysis.workspace.success.stateAccepted", "No fixed value yet"); } },
};

export function SuccessPart(props: AnalysisCtx) {
  const t = useT();
  const open = partOpen("success", props.step);
  if (!open) {
    return (
      <PartCard part="success" action={<Chip tone="neutral">{t("analysis.workspace.scopeDoc.later", "Later")}</Chip>}>
        <PartPlaceholder text={t("analysis.workspace.success.before", "Your business analyst proposes how success is measured here once the requirements are approved: the outcome that proves the project paid off, expected users, how fast it should feel and how much data it holds. You agree the targets before the scope is locked.")} icon={<Gauge size={16} strokeWidth={1.75} />} />
      </PartCard>
    );
  }
  return <Success projectId={props.projectId} />;
}

function Success({ projectId }: { projectId: string }) {
  const t = useT();
  const doc = useScopeDoc(projectId);
  const save = useSuccessSave(doc.ctx);
  const ask = useSuccessAsk(doc.ctx);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = doc.version;
  const targets = version?.successTargets ?? NO_TARGETS;
  const editable = doc.page.canEditFeatures && version !== null;
  const blank = isBlank(targets);

  const askPm = (mode: "propose" | "answer", keys: SuccessKey[]) => {
    if (!version) return;
    ask.mutate({ projectId, scopeVersionId: version.id, mode, ...(keys.length ? { keys } : {}) },
      { onError: (e: unknown) => setError(scopeErrorMessage(e)) });
  };
  const write = (next: SuccessTargets, then: () => void) => {
    if (!version) return;
    setError(null);
    save.mutate({ projectId, scopeVersionId: version.id, targets: next }, {
      onSuccess: then,
      onError: (e: unknown) => setError(scopeErrorMessage(e)),
    });
  };

  const action = <>
    {version && versionChip(doc)}
    {editable && <Button size="sm" variant="ghost" icon={<PencilLine size={14} aria-hidden />} onClick={() => setEditing(true)}>{blank ? t("analysis.workspace.success.setTargets", "Set targets") : t("analysis.workspace.success.editTargets", "Edit targets")}</Button>}
  </>;

  let body;
  if (doc.error) body = <PartError text={doc.error} onRetry={doc.retry} />;
  else if (doc.loading) body = <PartSkeleton rows={4} />;
  else if (!version || blank) body = <PartPlaceholder working={doc.drafting} text={doc.drafting
    ? t("analysis.workspace.success.drafting", "Your business analyst is drafting the scope, success targets included. They appear here when the draft is ready.")
    : t("analysis.workspace.success.none", "No targets yet. Your business analyst proposes them from the project's goal and users while drafting the scope.")} />;
  else {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink2">{successDetailWords(targets)}</p>
        <div className="overflow-hidden rounded-block ring-1 ring-line">
          <div aria-hidden className="hidden grid-cols-[10rem_1fr_minmax(10rem,15rem)_auto] gap-4 bg-surface2/60 px-4 py-2 text-[11.5px] font-medium uppercase tracking-[0.06em] text-ink3 md:grid">
            <span>{t("analysis.workspace.success.colMetric", "Metric")}</span><span>{t("analysis.workspace.success.colTarget", "Target")}</span><span>{t("analysis.workspace.success.colHow", "How it is checked")}</span><span className="w-[7rem]">{t("analysis.workspace.success.colState", "State")}</span>
          </div>
          <dl className="divide-y divide-line">
            {SUCCESS_KEYS.map((k) => {
              const tg = targets[k];
              const st = targetState(tg);
              const q = tg.question;
              return (
                <FeedbackItem key={k} type="success" id={k}
                  className="grid gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[10rem_1fr_minmax(10rem,15rem)_auto] md:items-start">
                  <dt className="text-[13px] font-medium text-ink3 md:pt-px">
                    {successShortName(k)}{k === "availability" && <span className="ml-1 font-normal">· {t("analysis.workspace.success.optional", "optional")}</span>}
                  </dt>
                  <dd className="min-w-0 text-[14px] text-ink">
                    {st === "set" ? tg.value
                      : st === "missing" ? <span className="text-ink3">{k === "availability" ? t("analysis.workspace.success.notGiven", "Not given") : t("analysis.workspace.success.notSetYet", "Not set yet")}</span>
                      : <span className="text-ink2">{q?.text ?? t("analysis.workspace.success.notSureYet", "Not sure yet")}</span>}
                    {st === "set" && tg.suggested && <span className="ml-2 text-[12px] text-[rgb(var(--c-ai-text))]">{t("analysis.workspace.success.proposedByBa", "proposed by your business analyst")}</span>}
                    {st !== "set" && q?.answer && (
                      <span className="mt-1 block rounded-block bg-ai-soft px-2.5 py-1.5 text-[13px] text-[rgb(var(--c-ai-text))]">
                        {t("analysis.workspace.success.baAnswer", "Business analyst: {answer}", { answer: q.answer })}
                      </span>
                    )}
                  </dd>
                  <dd className="text-[12.5px] text-ink2 md:pt-px"><span className="text-ink3 md:hidden">{t("analysis.workspace.success.colHow", "How it is checked")}: </span>{HOW_CHECKED[k]}</dd>
                  <dd className="flex items-center gap-1.5 md:w-[7rem] md:justify-end">
                    {st === "missing" && k === "availability" ? null : <Chip tone={STATE[st].tone}>{STATE[st].text}</Chip>}
                    <ScopeFeedbackButton target={{ type: "success", id: k }} className="-my-1"
                      label={`${successShortName(k)}${st === "set" ? `: ${tg.value.trim()}` : ""}`} />
                  </dd>
                </FeedbackItem>
              );
            })}
          </dl>
        </div>
      </div>
    );
  }

  return (
    <PartCard part="success" action={action}>
      {body}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
      {editable && version && (
        <SuccessWindow open={editing} onClose={() => setEditing(false)} targets={targets} projectName={doc.ctx.project?.name ?? ""} focusKey={null}
          saving={save.isPending} error={error}
          onSave={(next) => write(next, () => {
            setEditing(false);
            // a newly ticked "Not sure yet" goes to the business analyst straight away, as on the Scope & success page
            const open = openQuestionKeys(next);
            if (open.some((k) => targetState(targets[k]) !== "open")) askPm("answer", open);
          })}
          onSaveAndPropose={(next) => write(next, () => { setEditing(false); askPm("propose", emptyKeys(next)); })} />
      )}
    </PartCard>
  );
}
