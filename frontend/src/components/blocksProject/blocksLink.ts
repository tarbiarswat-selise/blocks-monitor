/** The link between a Factory project and its SELISE Blocks project.
 *  Every creation path (guided start, the office / cinematic start, the /new form) calls `linkBlocksProject` once the
 *  Factory project exists. The server creates the Blocks project and stores the link on the Factory project
 *  (Project.BlocksOsProjectRef); the browser only shows how it went. A failed Blocks creation never touches the Factory
 *  project: the project page offers "Try again". */
import { create } from "zustand";
import { queryClient } from "@/blocks/queryClient";

export interface BlocksProjectCreated {
  tenantGroupId: string;
  tenantId: string;
  name: string;
  domain?: string;
}

export type BlocksLinkState =
  | { status: "linking" }
  | { status: "linked"; project: BlocksProjectCreated }
  | { status: "failed" };

/** The link state per Factory project id, for this browser tab (the stored link itself lives on the project). */
export const useBlocksLinks = create<{ byProject: Record<string, BlocksLinkState> }>(() => ({ byProject: {} }));

function setLinkState(projectId: string, state: BlocksLinkState): void {
  useBlocksLinks.setState((s) => ({ byProject: { ...s.byProject, [projectId]: state } }));
}

/** Headers for the Factory's own Blocks project endpoints (the session cookie signs the call; sent with credentials). */
export function blocksApiHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (json) headers["content-type"] = "application/json";
  return headers;
}

/** POST /api/blocks-project/create for one Factory project; answers the new Blocks project or throws. */
export async function createBlocksProject(name: string, madpProjectId: string): Promise<BlocksProjectCreated> {
  const res = await fetch("/api/blocks-project/create", {
    method: "POST",
    credentials: "include",
    headers: blocksApiHeaders(true),
    body: JSON.stringify({ name, madpProjectId, acceptBlocksTerms: true }),
  });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: Partial<BlocksProjectCreated> } | null;
  const data = body?.data;
  if (!res.ok || !body?.ok || !data?.tenantGroupId) throw new Error("blocks_project_create_failed");
  return { tenantGroupId: data.tenantGroupId, tenantId: data.tenantId ?? "", name: data.name ?? name, domain: data.domain };
}

/** Every cached Project row is read again, so the stored link (BlocksOsProjectRef) shows everywhere. */
function refreshProjects(): void {
  void queryClient.invalidateQueries({ predicate: (q) => (q.queryKey[0] === "ws" && q.queryKey[2] === "Project") || q.queryKey[0] === "blocks-projects" });
}

const inFlight = new Map<string, Promise<BlocksProjectCreated | null>>();

/** The one creation hook for every way a Factory project starts. Never throws and never blocks the caller: the answer
 *  is the Blocks project, or null when it already had one or the creation failed (the state says which). */
export function linkBlocksProject(project: { id: string; name: string; blocksOsProjectRef?: string | null }): Promise<BlocksProjectCreated | null> {
  if (!project.id || project.blocksOsProjectRef?.trim()) return Promise.resolve(null);
  const running = inFlight.get(project.id);
  if (running) return running;
  const current = useBlocksLinks.getState().byProject[project.id];
  if (current?.status === "linked") return Promise.resolve(current.project);
  setLinkState(project.id, { status: "linking" });
  const p = createBlocksProject(project.name.trim() || "Project", project.id).then(
    (created) => { setLinkState(project.id, { status: "linked", project: created }); refreshProjects(); return created; },
    () => { setLinkState(project.id, { status: "failed" }); return null; },
  );
  inFlight.set(project.id, p);
  const clear = () => { inFlight.delete(project.id); };
  p.then(clear, clear);
  return p;
}
