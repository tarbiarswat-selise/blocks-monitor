/** The dashboard's "SELISE Blocks projects" card: the five newest Blocks OS projects of the signed-in person, each
 *  opening the linked Factory project where it stands, or its Blocks project page (/project/:id) when none is linked.
 *  Shown under the Factory dashboard, only with a sign-in. */
import { Link } from "react-router-dom";
import { ArrowUpRight, Boxes, ExternalLink } from "lucide-react";
import { Card } from "@/ui/kit";
import { stepPath } from "@/domain/phases";
import { useT } from "@/i18n";
import { useBlocksProjects, useFactoryByBlocksRef } from "@/components/blocksProject/useBlocksProjects";

const SHOWN = 5;

export function BlocksDashboard() {
  const t = useT();
  const { enabled, items, isLoading, isError } = useBlocksProjects();
  const factory = useFactoryByBlocksRef();
  if (!enabled || isError || (!isLoading && items.length === 0)) return null;

  return (
    <Card className="mt-5" title={t("shell.dashboard.blocksProjects", "SELISE Blocks projects")} icon={<Boxes size={18} strokeWidth={1.75} />}>
      {isLoading ? <div aria-hidden className="h-24 animate-pulse rounded-block bg-surface2" /> : (
        <div className="space-y-2">
          {items.slice(0, SHOWN).map((p) => {
            const linked = factory.get(p.tenantGroupId);
            const to = linked ? stepPath(linked.id, linked.step) : `/project/${encodeURIComponent(p.tenantGroupId)}`;
            return (
              <div key={p.tenantGroupId} className="flex items-center justify-between gap-3 rounded-block bg-surface2 p-3.5">
                <div className="min-w-0">
                  <span className="block truncate text-[14px] font-medium">{p.name || t("shell.projects.blocksUntitled", "Untitled")}</span>
                  {p.domain && (
                    <a href={p.domain} target="_blank" rel="noopener noreferrer" className="mt-0.5 flex items-center gap-1 text-[12px] text-ink3 hover:text-accent">
                      <ExternalLink size={11} /> {p.domain.replace(/^https?:\/\//, "")}
                    </a>
                  )}
                </div>
                <Link to={to} aria-label={t("shell.dashboard.blocksOpen", "Open {name}", { name: p.name })}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface text-ink2 transition hover:bg-accent hover:text-white">
                  <ArrowUpRight size={16} strokeWidth={1.75} />
                </Link>
              </div>
            );
          })}
          {items.length > SHOWN && (
            <Link to="/projects" className="mt-1 block text-[13px] font-medium text-accent hover:underline">
              {t("shell.dashboard.blocksAll", "All {count} SELISE Blocks projects", { count: items.length })}
            </Link>
          )}
        </div>
      )}
    </Card>
  );
}
