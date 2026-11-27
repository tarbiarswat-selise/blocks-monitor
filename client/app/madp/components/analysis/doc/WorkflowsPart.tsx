/** "Workflows, constraints & not included": one card with the key workflows, the constraints and what is not included —
 *  the former Goals & requirements lists unchanged (WorkflowsTab): add, edit, order, remove with undo and the comment on
 *  each item, while the requirements are open and the person may edit them. Look & feel is not here (it belongs to the
 *  screens part). */
import { Route } from "lucide-react";
import { useRequirementsContext } from "@/madp/blocks/requirements/context";
import { WorkflowsTab } from "@/madp/components/requirements/WorkflowsTab";
import { partOpen, type AnalysisCtx } from "../model";
import { PartCard, PartPlaceholder } from "./PartCard";
import { useT } from "@/madp/i18n";

const noop = () => undefined;

/** The three lists, one under the other with a rule between them; "Not included" is drawn last (workflows,
 *  constraints, not included), the order of the part's name. */
const LISTS = "flex min-w-0 flex-col gap-5 [&>*:not(:first-child)]:border-t [&>*:not(:first-child)]:border-line [&>*:not(:first-child)]:pt-5 [&>#doc-exclusion]:order-last";

export function WorkflowsPart({ projectId, step }: AnalysisCtx) {
  const t = useT();
  const open = partOpen("workflows", step);
  const ctx = useRequirementsContext(projectId);
  const canReq = Boolean(ctx.canEditRequirements);
  const readOnlyReason = !ctx.open ? "closed" as const : canReq ? null : "permission" as const;

  return (
    <PartCard part="workflows" icon={<Route size={18} strokeWidth={1.75} />}>
      {!open ? (
        <PartPlaceholder what={t("analysis.workspace.workflows.what", "Your business analyst writes down the key workflows (who does what, step by step), the constraints to respect (deadline, budget, rules, languages, systems) and what this version leaves out.")}
          when={t("analysis.workspace.whenQuestions", "Written after you answer the open questions.")} />
      ) : (
        <div className={LISTS}>
          <WorkflowsTab projectId={projectId} editable={ctx.open && canReq} readOnlyReason={readOnlyReason} onOpenTab={noop} />
        </div>
      )}
    </PartCard>
  );
}
