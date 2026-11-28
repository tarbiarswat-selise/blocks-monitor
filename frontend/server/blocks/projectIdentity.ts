import { JobFailure } from "../local/engine/run.ts";
import { BlocksOsGrantExpired } from "./blocksOs/client.ts";
import { productTenantOf } from "./blocksOs/productTenant.ts";
export { isBlocksOsProject, productTenantOf } from "./blocksOs/productTenant.ts";

/** Gateway ItemId remains a database key. Only this mapped OS identity may be used as a project selector, SDK
 * projectKey or generated app tenant: the person's own Blocks OS project (BlocksOsProjectRef) when the host runs the
 * Blocks OS path and the project is linked, else the provisioned one (BlocksProjectRef) (productTenantOf). */
export function blocksProjectId(project: Record<string, unknown>, env: Record<string, string | undefined> = process.env): string {
  const t = productTenantOf(project, env);
  if (t.mode === "blocksOs") {
    if (!t.tenantId) throw new JobFailure("The product's Blocks project is not linked to this project yet. Link it on the project's Blocks page, then start it again.", "blocks_os.not_linked");
    if (!t.ready) throw new BlocksOsGrantExpired(String(project.ItemId ?? ""));
    return t.tenantId;
  }
  const provisioning = project.BlocksProvisioningStatus;
  if (provisioning !== "ready") {
    // pending / creating: the engine host is making it (a few minutes); anything else needs the engine team
    throw new JobFailure(provisioning === "pending" || provisioning === "creating"
      ? "The product's Blocks project is still being set up; a new project takes a few minutes. Start this again in a few minutes."
      : "The product's Blocks project could not be set up, so nothing was built or released. Ask the engine team to set it up, then start it again.", "blocks.project_not_ready");
  }
  if (!t.tenantId) throw new JobFailure("The product's Blocks project is not recorded on this project, so nothing was built or released. Ask the engine team to record it, then start it again.", "blocks.project_missing");
  return t.tenantId;
}

export function productIdentity(project: Record<string, unknown>, factoryRecordId: string, hostEnv: Record<string, string | undefined> = process.env) {
  const projectId = blocksProjectId(project, hostEnv);
  const environments: Record<string, string> = { dev: projectId };
  for (const [env, field, prefix] of [["stg", "BlocksStageProjectRef", "S"], ["prod", "BlocksProductionProjectRef", "P"]]) {
    const id = project[field];
    if (typeof id === "string" && new RegExp(`^${prefix}[0-9a-f]{32}$`, "i").test(id)) environments[env] = id;
  }
  return { projectId, factoryRecordId, environments };
}
