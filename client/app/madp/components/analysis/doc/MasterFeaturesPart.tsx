/** "Master features": what the product must do — the project's requirements grouped by priority (Must / Should /
 *  Could), the former Goals & requirements list unchanged (MustTab): edit, priority, order, remove with undo and the
 *  comment on each item, while the requirements are open and the person may edit them. Before the business analyst has
 *  written any, a calm line says when they come. */
import { ListChecks } from "lucide-react";
import { useRequirementsContext } from "@/madp/blocks/requirements/context";
import { useRequirements } from "@/madp/blocks/requirements/hooks";
import { MustTab } from "@/madp/components/requirements/MustTab";
import { partOpen, type AnalysisCtx } from "../model";
import { PartCard, PartPlaceholder } from "./PartCard";
import { useT } from "@/madp/i18n";

const noop = () => undefined;

export function MasterFeaturesPart({ projectId, step }: AnalysisCtx) {
  const t = useT();
  const open = partOpen("features", step);
  const ctx = useRequirementsContext(projectId);
  const reqs = useRequirements(projectId);
  const canReq = Boolean(ctx.canEditRequirements);
  const readOnlyReason = !ctx.open ? "closed" as const : canReq ? null : "permission" as const;
  // none written yet: the placeholder (the list's own empty state points at a suggestions tab this page doesn't have)
  const empty = !reqs.isLoading && !reqs.isError && (reqs.data ?? []).length === 0;

  return (
    <PartCard part="features" icon={<ListChecks size={18} strokeWidth={1.75} />}>
      {!open || empty ? (
        <PartPlaceholder what={t("analysis.workspace.features.what", "Your business analyst lists the master features here: what the product must do, each with its priority (must, should or could) and how we'll know it works.")}
          when={t("analysis.workspace.whenQuestions", "Written after you answer the open questions.")} />
      ) : (
        <MustTab projectId={projectId} editable={ctx.open && canReq} readOnlyReason={readOnlyReason} onOpenTab={noop} bare />
      )}
    </PartCard>
  );
}
