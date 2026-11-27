/** "Objective": the requirements objective (the same record, version chip, save call and acceptance-criteria editor as
 *  the former Goals & requirements page), with how we'll know it worked under it. Editable while the requirements are
 *  open and the person may edit them; read only otherwise. */
import { useEffect, useState } from "react";
import { Target } from "lucide-react";
import { Button, Textarea } from "@/madp/ui/kit";
import { useRequirementsContext } from "@/madp/blocks/requirements/context";
import { useItemVersionsMeta, useObjective } from "@/madp/blocks/requirements/hooks";
import { useSaveObjective } from "@/madp/blocks/requirements/mutations";
import { OBJECTIVE_ITEM_KEY, REQUIREMENT_LIMITS, checkObjectiveText, currentVersionOf } from "@/madp/domain/requirements";
import { CriteriaEditor } from "@/madp/components/requirements/CriteriaEditor";
import { VersionChip } from "@/madp/components/requirements/VersionHistory";
import { requirementsErrorMessage } from "@/madp/components/requirements/messages";
import { partOpen, type AnalysisCtx } from "../model";
import { PartCard, PartLoading, PartPlaceholder } from "./PartCard";
import { useT } from "@/madp/i18n";

const MAX = REQUIREMENT_LIMITS.objectiveMax;

export function ObjectivePart({ projectId, step }: AnalysisCtx) {
  const t = useT();
  const WHEN = t("analysis.workspace.whenQuestions", "Written after you answer the open questions.");
  const open = partOpen("objective", step);
  const ctx = useRequirementsContext(projectId);
  const objective = useObjective(projectId);
  const meta = useItemVersionsMeta(projectId);
  const save = useSaveObjective(projectId);
  const editable = ctx.open && Boolean(ctx.canEditRequirements);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (!editable && editing) setEditing(false); }, [editable, editing]);

  const icon = <Target size={18} strokeWidth={1.75} />;
  if (!open) {
    return (
      <PartCard part="objective" icon={icon}>
        <PartPlaceholder what={t("analysis.workspace.objective.what", "Your business analyst writes the objective here: what this project should achieve, in a sentence or two, and how we'll know it worked.")} when={WHEN} />
      </PartCard>
    );
  }
  if (objective.isLoading) return <PartCard part="objective" icon={icon}><PartLoading /></PartCard>;

  const rec = objective.data ?? null;
  const text = rec?.text.trim() ?? "";
  const start = () => { setDraft(rec?.text ?? ""); setError(null); setSaved(false); setEditing(true); };
  const onSave = () => {
    const check = checkObjectiveText(draft);
    if (!check.ok) { setError(check.reason === "required" ? t("analysis.workspace.objective.required", "Write the objective first.") : t("analysis.workspace.objective.tooLong", "Keep the objective under {max} characters.", { max: MAX })); return; }
    const base = meta.data ? currentVersionOf(meta.data.latest, OBJECTIVE_ITEM_KEY) : 0;
    setSaving(true); setError(null); setSaved(false);
    save.mutateAsync({ text: check.value, baseVersion: base })
      .then(() => { setEditing(false); setSaved(true); })
      .catch((e: unknown) => setError(requirementsErrorMessage(e)))
      .finally(() => setSaving(false));
  };

  return (
    <PartCard part="objective" icon={icon}
      action={editable && text && !editing ? <Button size="sm" variant="ghost" onClick={start}>{t("analysis.workspace.edit", "Edit")}</Button> : undefined}>
      {editing ? (
        <div>
          <Textarea value={draft} maxLength={MAX} disabled={saving} aria-label={t("analysis.workspace.objective.label", "Objective")} rows={5} onChange={(e) => setDraft(e.target.value)} />
          <div className="mt-1 text-right text-[12px] text-ink3">{draft.length} / {MAX}</div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={saving || !draft.trim()} onClick={onSave}>{saving ? t("analysis.workspace.saving", "Saving…") : t("analysis.workspace.save", "Save")}</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setEditing(false); setError(null); }}>{t("analysis.workspace.cancel", "Cancel")}</Button>
          </div>
        </div>
      ) : text ? (
        <div className="flex flex-col gap-2">
          <p className="max-w-[78ch] whitespace-pre-wrap break-words text-[16px] leading-relaxed text-ink">{text}</p>
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            <VersionChip projectId={projectId} itemKey={OBJECTIVE_ITEM_KEY} editable={editable} label={t("analysis.workspace.objective.versionLabel", "the objective")} />
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <PartPlaceholder what={editable ? t("analysis.workspace.objective.noneEditable", "No objective yet. Your business analyst writes it from your answers, or you can write it now.") : t("analysis.workspace.objective.none", "No objective yet. Your business analyst writes it from your answers.")} when={WHEN} />
          {editable && <div><Button size="sm" variant="primary" onClick={start}>{t("analysis.workspace.objective.write", "Write the objective")}</Button></div>}
        </div>
      )}
      <p role="status" aria-live="polite" className="mt-2 text-[13px] empty:hidden">
        {saving ? <span className="text-ink2">{t("analysis.workspace.saving", "Saving…")}</span> : error ? <span className="text-danger">{t("analysis.workspace.notSaved", "Not saved: {error}", { error })}</span> : saved ? <span className="text-success">{t("analysis.workspace.saved", "Saved")}</span> : null}
      </p>
      {(text || (rec?.criteria.length ?? 0) > 0) && (
        <div className="mt-5 border-t border-line pt-4">
          <h4 className="mb-2 text-[13px] font-medium text-ink2">{t("analysis.workspace.objective.howWeKnow", "How we'll know it worked")}</h4>
          <CriteriaEditor projectId={projectId} parent={{ type: "objective" }} criteria={rec?.criteria ?? []} editable={editable} label={t("analysis.workspace.objective.criteriaLabel", "the objective criteria")} />
        </div>
      )}
    </PartCard>
  );
}
