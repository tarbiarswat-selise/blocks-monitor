/** The Projects page's "SELISE Blocks projects" section: every Blocks OS project of the signed-in person, newest first,
 *  with its address, its repositories and the Factory project linked to it. Opening one goes to the Factory project
 *  (where it stands) when there is one, else to the Blocks project page (/project/:id). Shown only with a sign-in. */
import { Link } from "react-router-dom";
import { ArrowUpRight, Boxes, ExternalLink, FolderGit2 } from "lucide-react";
import { Button, Card, EmptyState } from "@/ui/kit";
import { stepPath } from "@/domain/phases";
import { useT } from "@/i18n";
import { useBlocksProjects, useFactoryByBlocksRef } from "@/components/blocksProject/useBlocksProjects";

export function BlocksProjectsView() {
  const t = useT();
  const { enabled, items, isLoading, isError, refetch } = useBlocksProjects();
  const factory = useFactoryByBlocksRef();
  if (!enabled) return null;

  return (
    <section className="mt-8" aria-labelledby="blocks-projects-heading">
      <h2 id="blocks-projects-heading" className="mb-3 flex items-center gap-2 text-[17px] font-medium tracking-tight">
        <Boxes size={18} strokeWidth={1.75} className="text-accent" />
        {t("shell.projects.blocksHeading", "SELISE Blocks projects")}
      </h2>

      {isLoading && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => <div key={i} aria-hidden className="h-40 animate-pulse rounded-card bg-surface2" />)}
        </div>
      )}

      {isError && (
        <Card>
          <EmptyState title={t("shell.projects.blocksLoadFailed", "Your SELISE Blocks projects could not be loaded.")}
            action={<Button variant="secondary" onClick={refetch}>{t("shell.projects.blocksRetry", "Try again")}</Button>} />
        </Card>
      )}

      {!isLoading && !isError && items.length === 0 && (
        <Card>
          <EmptyState icon={<Boxes size={40} strokeWidth={1.5} className="opacity-50" />}
            title={t("shell.projects.blocksEmptyTitle", "No SELISE Blocks projects yet")}
            text={t("shell.projects.blocksEmptyText", "Every project you start here gets its own SELISE Blocks project.")} />
        </Card>
      )}

      {!isLoading && items.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((p) => {
            const linked = factory.get(p.tenantGroupId);
            return (
              <Card key={p.tenantGroupId} className="flex flex-col gap-3 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-[15px] font-medium">{p.name || t("shell.projects.blocksUntitled", "Untitled")}</h3>
                    {p.domain && (
                      <a href={p.domain} target="_blank" rel="noopener noreferrer" className="mt-1 flex items-center gap-1 text-[12px] text-ink3 hover:text-accent">
                        <ExternalLink size={12} /> {p.domain.replace(/^https?:\/\//, "")}
                      </a>
                    )}
                  </div>
                  <span className="shrink-0 rounded-full bg-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-accent">{p.environment}</span>
                </div>

                {p.resources.length > 0 ? (
                  <div className="space-y-1">
                    {p.resources.map((r) => (
                      <a key={r.link} href={r.link} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 text-[13px] text-ink2 hover:text-accent">
                        <FolderGit2 size={14} /> {r.name || t("shell.projects.blocksRepository", "Repository")}
                      </a>
                    ))}
                  </div>
                ) : <p className="text-[12px] text-ink3">{t("shell.projects.blocksNoRepos", "No repositories connected")}</p>}

                <p className="text-[12px] text-ink3">
                  {linked ? t("shell.projects.blocksLinkedTo", "Factory project: {name}", { name: linked.name }) : t("shell.projects.blocksNotLinked", "Not linked to a Factory project yet")}
                </p>

                <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-2">
                  <Link to={`/project/${encodeURIComponent(p.tenantGroupId)}`} className="inline-flex items-center gap-1 rounded-full bg-surface2 px-3 py-1 text-[12px] font-medium text-ink2 hover:text-accent">
                    {t("shell.projects.blocksDetails", "Blocks details")}
                  </Link>
                  {linked && (
                    <Link to={stepPath(linked.id, linked.step)} className="inline-flex items-center gap-1 rounded-full bg-accent px-3 py-1 text-[12px] font-medium text-white hover:bg-accent-hover">
                      {t("shell.projects.blocksOpen", "Open project")} <ArrowUpRight size={12} />
                    </Link>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}
