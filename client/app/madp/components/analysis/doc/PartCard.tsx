/** The frame every part of the analysis document shares (the right column of Business Analysis): one card headed by
 *  the part's name, and the calm line a part shows before the business analyst has written it. */
import type { ReactNode } from "react";
import { Card } from "@/madp/ui/kit";
import { DOC_PART_LABEL, type DocPart } from "../model";
import { useT } from "@/madp/i18n";

export function PartCard({ part, icon, action, children }: { part: DocPart; icon?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div data-doc-part={part} className="min-w-0 scroll-mt-[calc(var(--project-nav-h,var(--topbar-h,0px))+24px)]">
      <Card title={DOC_PART_LABEL[part]} icon={icon} action={action}>{children}</Card>
    </div>
  );
}

/** "What the business analyst writes here" and "when". */
export function PartPlaceholder({ what, when }: { what: string; when?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-block bg-surface2 px-4 py-3.5">
      <p className="text-[14px] leading-snug text-ink2">{what}</p>
      {when && <p className="text-[13px] leading-snug text-ink3">{when}</p>}
    </div>
  );
}

/** A short loading shape inside a part (the card never jumps). */
export function PartLoading() {
  const t = useT();
  return <div aria-busy="true" aria-label={t("analysis.workspace.loading", "Loading")} className="hatched h-24 rounded-block bg-surface2/60" />;
}
