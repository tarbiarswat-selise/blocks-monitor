/** "What we understood": the project in a few plain lines, in ONE place (the former Project understanding and
 *  Understanding your project pages each had their own copy). In short (for an existing product: what it does today
 *  and what should change), the objective, and who it is for. The answers come from the same records those pages read:
 *  the project record, the setup answers, the brief and the business agent's findings; any of them fills a gap.
 *  A start question left unanswered says so, with the way to add it in Project setup. */
import { Link } from "react-router-dom";
import { Lightbulb, PencilLine } from "lucide-react";
import { useProject } from "@/madp/blocks/projects/reads";
import { useCan } from "@/madp/blocks/projects/context";
import { stepPath } from "@/madp/domain/phases";
import { detailsFromRow } from "@/madp/domain/setupDetails";
import { useSetupAgent } from "@/madp/components/setup/agent/data";
import { useSetup } from "@/madp/components/sanitization/UnderstoodSection";
import { cn } from "@/madp/lib/cn";
import { partOpen, type AnalysisCtx } from "../model";
import { useAnalysisBrief } from "./briefQuery";
import { PartCard, PartLoading, PartPlaceholder } from "./PartCard";
import { t, useT } from "@/madp/i18n";

interface Line { key: string; label: string; text: string; missing?: boolean }

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/** "A, B and C" (and "+ 2 more"). */
function listLine(items: readonly string[], max = 3): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  const joined = shown.length > 1 ? t("analysis.workspace.understood.listAnd", "{first} and {last}", { first: shown.slice(0, -1).join(", "), last: shown[shown.length - 1]! }) : shown[0] ?? "";
  return rest > 0 ? t("analysis.workspace.understood.listMore", "{list} (and {count} more)", { list: joined, count: rest }) : joined;
}

export function UnderstoodPart({ projectId, workspaceId, step, type }: AnalysisCtx) {
  const t = useT();
  const open = partOpen("understood", step);
  const project = useProject(projectId).data ?? null;
  const briefQ = useAnalysisBrief(projectId, open);
  const setup = useSetup(workspaceId ?? "", projectId);
  const agent = useSetupAgent(projectId, { live: false });
  const canEdit = useCan("business.edit");
  const setupHref = stepPath(projectId, "business");
  const icon = <Lightbulb size={18} strokeWidth={1.75} />;

  if (!open) {
    return (
      <PartCard part="understood" icon={icon}>
        <PartPlaceholder what={t("analysis.workspace.understood.what", "Your business analyst sums up your project here: what it is, its objective and who it is for.")}
          when={t("analysis.workspace.whenSetup", "Written once the project analysis starts in Project setup.")} />
      </PartCard>
    );
  }

  const brief = briefQ.data ?? null;
  const row = setup.row;
  if (!brief && !row && !project) {
    return <PartCard part="understood" icon={icon}><PartLoading /></PartCard>;
  }

  const existing = type === "brownfield";
  const found = (kind: "goal" | "users") => agent.suggestions.find((x) => x.kind === kind && x.status !== "ignored")?.text?.trim() ?? "";
  const first = (...xs: (string | null | undefined)[]) => xs.map((x) => (x ?? "").trim()).find(Boolean) ?? "";
  const about = first(setup.brief, brief?.project.desiredOutcome);
  const objective = first(project?.goal, row?.Goal, brief?.project.problem, found("goal"));
  const users = first(project?.targetUsers, row?.TargetUsers, brief?.targetUsers.map((u) => u.description.trim()).filter(Boolean).join(" "), found("users"));
  const d = detailsFromRow((row ?? {}) as Record<string, unknown>);
  const changes = existing ? [...d.changeTags, d.intendedChanges.trim()].map((c) => c.replace(/[.;]+$/, "").trim()).filter(Boolean) : [];

  const lines: Line[] = [];
  const notAnswered = t("analysis.workspace.understood.notAnswered", "Not answered yet");
  const objectiveLabel = t("analysis.workspace.understood.objective", "Objective");
  const forLabel = t("analysis.workspace.understood.for", "For");
  if (about) lines.push({ key: "about", label: existing ? t("analysis.workspace.understood.doesToday", "What it does today") : t("analysis.workspace.understood.inShort", "In short"), text: clip(about, 360) });
  if (changes.length) lines.push({ key: "changes", label: t("analysis.workspace.understood.shouldChange", "What should change"), text: clip(listLine(changes), 260) });
  lines.push(objective ? { key: "objective", label: objectiveLabel, text: clip(objective, 300) } : { key: "objective", label: objectiveLabel, text: notAnswered, missing: true });
  lines.push(users ? { key: "users", label: forLabel, text: clip(users, 240) } : { key: "users", label: forLabel, text: notAnswered, missing: true });
  const missing = lines.some((l) => l.missing);

  return (
    <PartCard part="understood" icon={icon}
      action={canEdit ? (
        <Link to={setupHref} className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-ink2 outline-none transition hover:bg-surface2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/50">
          <PencilLine size={14} aria-hidden />{missing ? t("analysis.workspace.understood.addMissing", "Add the missing answers") : t("analysis.workspace.understood.changeInSetup", "Something's off? Change it in Project setup")}
        </Link>
      ) : undefined}>
      <dl className="flex flex-col gap-3">
        {lines.map((l) => (
          <div key={l.key} className="grid min-w-0 gap-0.5 sm:grid-cols-[160px_minmax(0,1fr)] sm:gap-4">
            <dt className="text-[13px] font-medium text-ink3">{l.label}</dt>
            <dd className={cn("min-w-0 whitespace-pre-line break-words text-[15px] leading-snug", l.missing ? "italic text-ink3" : "text-ink")}>
              {l.text}
              {l.missing && canEdit && (
                <Link to={setupHref} className="ml-2 not-italic font-medium text-[rgb(var(--c-accent-text))] hover:underline">{t("analysis.workspace.understood.addIt", "Add it")}</Link>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </PartCard>
  );
}
