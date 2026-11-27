/** "What we read from your files": every file of the project with what was found in it — the former Project
 *  understanding page's files card, unchanged (FilesCard), with its "Read it" / "Try again" for a file that was not
 *  read (the same extraction call, one file after the other). Read only once the understanding is confirmed. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { useCan } from "@/madp/blocks/projects/context";
import { callProjectOp } from "@/madp/blocks/projects/mutations";
import { stepIndex } from "@/madp/domain/journey";
import { stepPath } from "@/madp/domain/phases";
import { FilesCard } from "@/madp/components/understanding/FilesCard";
import { fileState } from "@/madp/components/understanding/model";
import { retryAttachmentExtraction } from "@/madp/components/understanding/retryExtraction";
import { partOpen, type AnalysisCtx } from "../model";
import { briefKey, useAnalysisBrief } from "./briefQuery";
import { PartCard, PartLoading, PartPlaceholder } from "./PartCard";
import { useT } from "@/madp/i18n";

export function FilesReadPart({ projectId, step }: AnalysisCtx) {
  const t = useT();
  const open = partOpen("files", step);
  const briefQ = useAnalysisBrief(projectId, open);
  const brief = briefQ.data ?? null;
  const canEdit = useCan("business.edit");
  const qc = useQueryClient();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(0);
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);

  const readFiles = useCallback(async (fileIds: string[]) => {
    if (!brief || reading.current || fileIds.length === 0) return;
    const controller = new AbortController();
    reading.current = controller;
    let errors = 0;
    try {
      // one file after the other: a failed file never stops the rest
      for (const fileId of fileIds) {
        const file = brief.attachmentStatus.find((f) => f.fileId === fileId);
        if (!file) continue;
        setBusyIds(new Set([fileId]));
        try {
          await retryAttachmentExtraction(projectId, { fileId, name: file.name }, { callOp: callProjectOp }, controller.signal);
        } catch {
          if (controller.signal.aborted) return;
          errors += 1;
        }
        await qc.invalidateQueries({ queryKey: briefKey(projectId) });
      }
    } finally {
      if (reading.current === controller) {
        reading.current = null;
        setBusyIds(new Set());
        setFailed(errors);
      }
    }
  }, [brief, projectId, qc]);

  const icon = <FolderOpen size={18} strokeWidth={1.75} />;
  if (!open) {
    return (
      <PartCard part="files" icon={icon}>
        <PartPlaceholder what={t("analysis.workspace.files.what", "Your business analyst lists every file you shared here, with what was found in each.")}
          when={t("analysis.workspace.whenSetup", "Written once the project analysis starts in Project setup.")} />
      </PartCard>
    );
  }
  if (!brief) {
    return (
      <PartCard part="files" icon={icon}>
        {briefQ.isError
          ? <p role="alert" className="text-[14px] text-ink2">{t("analysis.workspace.files.loadFailed", "We couldn't load what we read from your files. Reload the page to try again.")}</p>
          : <PartLoading />}
      </PartCard>
    );
  }

  // read only once confirmed here, or once the project has moved past Understanding your project
  const signed = Boolean(brief.confirmedAt) || (!!step && stepIndex(step) > stepIndex("sanitization"));
  const toRead = brief.attachmentStatus.filter((f) => ["not_read", "failed"].includes(fileState(f.status))).map((f) => f.fileId);
  return (
    <div data-doc-part="files" className="flex min-w-0 flex-col gap-2">
      <FilesCard files={brief.attachmentStatus} busyIds={busyIds} canEdit={canEdit} readOnly={signed} setupHref={stepPath(projectId, "business")}
        onRead={(fileId) => void readFiles([fileId])} onReadAll={() => void readFiles(toRead)} />
      {failed > 0 && busyIds.size === 0 && (
        <p role="status" className="px-1 text-[13px] text-[rgb(var(--c-warning-text))]">
          {failed === 1 ? t("analysis.workspace.files.oneFailed", "One file couldn't be read.") : t("analysis.workspace.files.manyFailed", "{count} files couldn't be read.", { count: failed })} {t("analysis.workspace.files.seeReason", "See the reason next to it.")}
        </p>
      )}
    </div>
  );
}
