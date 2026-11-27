/**
 * Active Blocks project: which Blocks OS project (tenant) the person has open on a Blocks project page (/project/:id/*).
 * Data reads made on those pages carry its tenant id (x-blocks-project-tenant) so the server reads that project's own
 * tenant data; nothing else uses it. Kept in sessionStorage so a reload stays on the project; cleared on sign-out.
 * Holds ids and a name only, never a token.
 */

const ACTIVE_PROJECT_KEY = "madp-active-blocks-project-v1";

export interface ActiveBlocksProject {
  tenantGroupId: string;
  tenantId: string;
  name: string;
  domain?: string;
}

export function setActiveProject(project: ActiveBlocksProject): void {
  try {
    globalThis.sessionStorage?.setItem(ACTIVE_PROJECT_KEY, JSON.stringify(project));
  } catch {
    /* a per-tab convenience only */
  }
}

export function getActiveProject(): ActiveBlocksProject | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(ACTIVE_PROJECT_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<ActiveBlocksProject> | null;
    return data && typeof data.tenantGroupId === "string" && data.tenantGroupId && typeof data.tenantId === "string"
      ? (data as ActiveBlocksProject)
      : null;
  } catch {
    return null;
  }
}

export function clearActiveProject(): void {
  try {
    globalThis.sessionStorage?.removeItem(ACTIVE_PROJECT_KEY);
  } catch {
    /* ignore */
  }
}

/** True on a Blocks project page (/project/:id or below). */
export function onBlocksProjectPage(pathname: string | undefined = globalThis.location?.pathname): boolean {
  return typeof pathname === "string" && /^\/project\/[^/]+(\/|$)/.test(pathname);
}

/** The tenant id for x-blocks-project-tenant: only on a Blocks project page, and only when a project is open there. */
export function getActiveProjectTenant(): string | null {
  if (!onBlocksProjectPage()) return null;
  return getActiveProject()?.tenantId || null;
}
