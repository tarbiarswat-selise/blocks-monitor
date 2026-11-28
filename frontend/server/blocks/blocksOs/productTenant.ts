// Which Blocks project the engine builds a Factory project's product on, decided PER PROJECT (the same engine host serves
// the hosted Factory's legacy projects too):
//   - "blocksOs": the host has MF_BLOCKS_OS=true and the project is linked to the person's own Blocks OS project
//     (Project.BlocksOsProjectRef). The engine never creates a Blocks project for it and never uses the Blocks CLI
//     account: it works through the grant (client.ts). Ready = linked + BlocksOsGrantStatus "active".
//   - "legacy": everything else: BlocksProjectRef, made by the engine host's provisioner (provisioning.ts) with the CLI.
// Every engine read of BlocksProjectRef / BlocksProvisioningStatus goes through here (projectIdentity.ts, legacy.ts,
// build/prompt.ts, engine-context/snapshot.ts, provisioning.ts).
type Row = Record<string, unknown>;
type Env = Record<string, string | undefined>;

const TENANT = /^D[0-9a-f]{32}$/i;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export type ProductTenantMode = "blocksOs" | "legacy";

export interface ProductTenant {
  mode: ProductTenantMode;
  /** The product's Blocks dev tenant ("" when none is recorded). */
  tenantId: string;
  /** Its dev web address ("" when not known yet). */
  domain: string;
  /** The engine may build on it now. */
  ready: boolean;
  /** Why not (blocksOs: "not-linked" | "grant"; legacy: the BlocksProvisioningStatus, or "missing"). */
  waiting: string;
}

/** The host enables the Blocks OS path (MF_BLOCKS_OS=true). */
export const blocksOsEnabled = (env: Env = process.env): boolean => text(env.MF_BLOCKS_OS).toLowerCase() === "true";

/** The project runs on the person's own Blocks OS project (never the CLI provisioner, never the CLI account). */
export const isBlocksOsProject = (row: Row | null | undefined, env: Env = process.env): boolean =>
  Boolean(row) && blocksOsEnabled(env) && text(row!.BlocksOsProjectRef) !== "";

export function productTenantOf(row: Row, env: Env = process.env): ProductTenant {
  if (isBlocksOsProject(row, env)) {
    const tenantId = text(row.BlocksOsProjectRef);
    const valid = TENANT.test(tenantId);
    const active = text(row.BlocksOsGrantStatus) === "active";
    return {
      mode: "blocksOs",
      tenantId: valid ? tenantId : "",
      domain: text(row.BlocksOsProjectDomain).replace(/\/+$/, ""),
      ready: valid && active,
      waiting: !valid ? "not-linked" : active ? "" : "grant",
    };
  }
  const tenantId = text(row.BlocksProjectRef);
  const status = text(row.BlocksProvisioningStatus);
  const valid = TENANT.test(tenantId);
  return {
    mode: "legacy",
    tenantId: valid ? tenantId : "",
    domain: text(row.BlocksProjectDomain).replace(/\/+$/, ""),
    ready: status === "ready" && valid,
    waiting: status === "ready" ? (valid ? "" : "missing") : status || "missing",
  };
}
