/** On every project page (/p/:id/*): how the project's SELISE Blocks project is doing, in plain words.
 *  - being set up: a quiet note, the person keeps working;
 *  - not set up (the creation failed, or an older project has none yet): the Factory project is safe, "Try again";
 *  - set up: one link to the Blocks project page (/project/:tenantGroupId). */
import { Link } from "react-router-dom";
import { ArrowUpRight, Boxes } from "lucide-react";
import { useProject } from "@/blocks/projects/reads";
import { usesBlocksCloud } from "@/blocks/config";
import { Banner, Button } from "@/ui/kit";
import { useT } from "@/i18n";
import { linkBlocksProject, useBlocksLinks } from "./blocksLink";

export function BlocksLinkNotice({ projectId }: { projectId: string }) {
  const t = useT();
  const project = useProject(projectId).data ?? null;
  const state = useBlocksLinks((s) => s.byProject[projectId]);
  if (!project) return null;
  const ref = project.blocksOsProjectRef?.trim() || (state?.status === "linked" ? state.project.tenantGroupId : "");

  if (ref) {
    return (
      <div className="mb-4 flex justify-end">
        <Link to={`/project/${encodeURIComponent(ref)}`}
          className="inline-flex items-center gap-1.5 rounded-full bg-surface2 px-3 py-1 text-[12px] font-medium text-ink2 transition hover:bg-accent hover:text-white">
          <Boxes size={13} strokeWidth={1.75} />
          {t("project.blocksLink.open", "Open the SELISE Blocks project")}
          <ArrowUpRight size={12} strokeWidth={1.75} />
        </Link>
      </div>
    );
  }

  if (state?.status === "linking") {
    return (
      <Banner className="mb-4" tone="accent"
        title={t("project.blocksLink.linkingTitle", "Setting up your SELISE Blocks project…")}
        text={t("project.blocksLink.linkingText", "This takes a moment. You can keep working on your project.")} />
    );
  }

  // without SELISE Blocks (the local platform) an older project without a Blocks project keeps its page as it was
  if (state?.status !== "failed" && !usesBlocksCloud()) return null;

  return (
    <Banner className="mb-4" tone="warning"
      title={state?.status === "failed"
        ? t("project.blocksLink.failedTitle", "We could not set up the SELISE Blocks project")
        : t("project.blocksLink.missingTitle", "This project has no SELISE Blocks project yet")}
      text={t("project.blocksLink.failedText", "Your project is saved and nothing is lost. Try again now or later from this page.")}
      action={<Button size="sm" variant="secondary" onClick={() => { void linkBlocksProject(project); }}>
        {state?.status === "failed" ? t("project.blocksLink.retry", "Try again") : t("project.blocksLink.setUp", "Set it up")}
      </Button>} />
  );
}
