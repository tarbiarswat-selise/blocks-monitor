/** The signed-in person's SELISE Blocks projects (GET /api/blocks-project/list), newest first, each with the Factory
 *  project linked to it (Project.BlocksOsProjectRef) from the normal project list. Read for every signed-in person (the session cookie signs the call). */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/blocks/session";
import { useProjectList, type ProjectRecord } from "@/blocks/projects";
import { blocksApiHeaders } from "./blocksLink";

export interface BlocksProjectItem {
  tenantGroupId: string;
  tenantId: string;
  name: string;
  environment: string;
  domain: string;
  resources: Array<{ name: string; link: string }>;
  createdDate: string;
}

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The list's answer ([{ tenantGroupId, projects: [...], resources? }] or a paged envelope) as flat items. */
export function blocksProjectsFrom(data: unknown): BlocksProjectItem[] {
  const env = data as { data?: { items?: unknown }; items?: unknown } | null;
  const groups = (Array.isArray(data) ? data : Array.isArray(env?.data?.items) ? env!.data!.items : Array.isArray(env?.items) ? env!.items : []) as Raw[];
  const out: BlocksProjectItem[] = [];
  for (const g of groups) {
    const tgId = str(g.tenantGroupId) || str(g.TenantGroupId);
    const projects = (Array.isArray(g.projects) ? g.projects : [g]) as Raw[];
    const groupResources = (Array.isArray(g.resources) ? g.resources : Array.isArray(g.Resources) ? g.Resources : []) as Raw[];
    for (const p of projects) {
      const apps = (Array.isArray(p.applications) ? p.applications : []) as Raw[];
      const own = (Array.isArray(p.Resources) ? p.Resources : Array.isArray(p.resources) ? p.resources : []) as Raw[];
      const id = tgId || str(p.tenantGroupId) || str(p.TenantGroupId) || str(p.ItemId) || str(p.itemId);
      if (!id) continue;
      out.push({
        tenantGroupId: id,
        tenantId: str(p.tenantId) || `D${id}`,
        name: str(p.name) || str(p.Name) || str(p.ProjectName),
        environment: str(p.environment) || "dev",
        domain: str(apps[0]?.domain) || str(p.domain) || str(p.Domain),
        resources: [...groupResources, ...own].map((r) => ({ name: str(r.name) || str(r.Name), link: str(r.link) || str(r.Link) })).filter((r) => r.link),
        createdDate: str(p.createdDate) || str(p.CreatedDate),
      });
    }
  }
  // one card per Blocks project (its environments share the group), newest first
  const seen = new Set<string>();
  return out.filter((p) => (seen.has(p.tenantGroupId) ? false : (seen.add(p.tenantGroupId), true)))
    .sort((a, b) => (Date.parse(b.createdDate) || 0) - (Date.parse(a.createdDate) || 0));
}

export const BLOCKS_PROJECTS_KEY = ["blocks-projects"] as const;

export function useBlocksProjects(): { enabled: boolean; items: BlocksProjectItem[]; isLoading: boolean; isError: boolean; refetch: () => void } {
  const enabled = useSession((s) => s.status === "signed-in");
  const q = useQuery({
    queryKey: BLOCKS_PROJECTS_KEY,
    enabled,
    queryFn: async () => {
      const res = await fetch("/api/blocks-project/list?page=0&pageSize=100", { credentials: "include", headers: blocksApiHeaders() });
      if (!res.ok) throw new Error(String(res.status));
      return blocksProjectsFrom(await res.json());
    },
  });
  return { enabled, items: q.data ?? [], isLoading: enabled && q.isLoading, isError: q.isError, refetch: () => { void q.refetch(); } };
}

/** The Factory project linked to each Blocks project (by tenant group id). */
export function useFactoryByBlocksRef(): Map<string, ProjectRecord> {
  const list = useProjectList().data;
  return useMemo(() => {
    const m = new Map<string, ProjectRecord>();
    for (const p of list ?? []) {
      const ref = p.blocksOsProjectRef?.trim();
      if (ref && !m.has(ref)) m.set(ref, p);
    }
    return m;
  }, [list]);
}
