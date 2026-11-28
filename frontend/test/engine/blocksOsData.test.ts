// Data tables on a Blocks OS project (official/blocksOsData.ts, and dataTables.ts choosing it per project): the Data
// service's HTTP API through the project's grant, in the template's order, fail closed; never the Blocks CLI. A fake
// fetch plays IAM and the Data service; the after-deploy step runs on a real temp git repo.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBlocksOsClient, resetBlocksOsClients } from "../../server/blocks/blocksOs/client.ts";
import { installBlocksOs, uninstallBlocksOs } from "../../server/blocks/blocksOs/runtime.ts";
import { serviceRoleIn, syncSchemaFolderOverHttp, syncTablesOverHttp } from "../../server/local/engine/official/blocksOsData.ts";
import { EXPOSED_LINE, syncDataTables, updatedLine } from "../../server/local/engine/official/dataTables.ts";
import type { OfficialApp } from "../../server/local/engine/official/app.ts";
import { ENV, PROJECT, TENANT, fakeBlocks, fakeGateway, projectRow } from "./blocksOsFakes.ts";

const made: string[] = [];
afterEach(() => {
  resetBlocksOsClients();
  uninstallBlocksOs();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const field = (name: string, type = "String") => ({ name, type, isArray: false, isPIIData: false, isUniqueData: name === "UKey", description: "" });
const table = (name: string, fields: string[]) => ({ schemaName: name, collectionName: `blx_${name}s`, schemaType: 1, fields: fields.map((f) => field(f)) });
const EMPLOYEE = table("Employee", ["UKey", "Name"]);
const PLAN = table("Plan", ["UKey", "Code"]);

async function client(o: Parameters<typeof fakeBlocks>[0] = {}) {
  const b = fakeBlocks(o);
  const c = await createBlocksOsClient({ env: ENV, gateway: fakeGateway(projectRow()), projectId: PROJECT, fetch: b.fetch });
  return { b, c };
}

describe("syncTablesOverHttp", () => {
  it("defines, locks every table to the service role, reloads and makes the UKey index", async () => {
    const { b, c } = await client();
    const out = await syncTablesOverHttp(c, [EMPLOYEE, PLAN], "shop-service", { log: () => undefined, newTables: ["Employee", "Plan"] });
    expect(out).toEqual({ created: ["Employee", "Plan"], locked: ["Employee", "Plan"], open: [], failure: "" });
    expect(b.state.defines.map((d) => [d.method, d.schemaName, d.projectKey])).toEqual([["POST", "Employee", TENANT], ["POST", "Plan", TENANT]]);
    expect(b.state.security).toHaveLength(8);
    expect(b.state.security[0]).toEqual({ schemaId: "sch-1", operation: 0, policyType: 0, fieldNames: [], accessLevel: 3, projectKey: TENANT });
    expect(b.state.policies).toHaveLength(8);
    expect(b.state.policies[0]).toMatchObject({ schemaName: "Employee", schemaId: "sch-1", policyName: "ServiceOnlyRead", isAllowPolicy: true, ruleGroup: { rules: [{ leftOperand: "Roles", staticValue: "shop-service" }] } });
    expect(b.state.reloads).toBe(1);
    expect(b.state.indexes).toEqual([
      { schemaDefinitionItemId: "sch-1", name: "UKey_unique", fields: [{ fieldName: "UKey", direction: "ASC" }], isUnique: true },
      { schemaDefinitionItemId: "sch-2", name: "UKey_unique", fields: [{ fieldName: "UKey", direction: "ASC" }], isUnique: true },
    ]);
    // the reload comes after the rules, never the CLI's /data/v4 paths
    const paths = b.calls.map((x) => new URL(x.url).pathname);
    expect(paths.indexOf("/api/schema-configurations/reload")).toBeGreaterThan(paths.lastIndexOf("/api/data-access/policy/create"));
    expect(paths.some((p) => p.includes("/data/v4"))).toBe(false);
  });

  it("updates an existing table with PUT and its itemId, and existing policies by name", async () => {
    const { b, c } = await client();
    await syncTablesOverHttp(c, [EMPLOYEE], "shop-service", { log: () => undefined });
    await syncTablesOverHttp(c, [{ ...EMPLOYEE, fields: [...EMPLOYEE.fields, field("StartDate", "DateTime")] }], "shop-service", { log: () => undefined });
    expect(b.state.defines[1]).toMatchObject({ method: "PUT", itemId: "sch-1", schemaName: "Employee" });
    expect(b.calls.filter((x) => x.url.endsWith("/policy/update"))).toHaveLength(4);
    expect(b.state.indexes).toHaveLength(1); // the UKey index is there already
  });

  it("fails closed: a stopped push still locks the tables it made, and a table it cannot confirm is open", async () => {
    const { b, c } = await client({ failDefine: "Plan" });
    const out = await syncTablesOverHttp(c, [EMPLOYEE, PLAN], "shop-service", { log: () => undefined, newTables: ["Employee", "Plan"] });
    expect(out.failure).toMatch(/define Plan/);
    expect(out.locked).toEqual(["Employee"]);
    expect(out.open).toEqual([]);
    expect(b.state.security.every((s) => s.schemaId === "sch-1")).toBe(true);
    expect(b.state.indexes).toEqual([]);

    const unlocked = await client({ noPolicies: true });
    const res = await syncTablesOverHttp(unlocked.c, [EMPLOYEE], "shop-service", { log: () => undefined, newTables: ["Employee"] });
    expect(res.open).toEqual(["Employee"]);
  });

  it("reads the service role from the template's script", () => {
    expect(serviceRoleIn('const SERVICE_ROLE = process.env.MF_BLOCKS_BROKER_URL && process.env.MF_BLOCKS_DATA_SERVICE_ROLE || "shop-service";')).toBe("shop-service");
    expect(serviceRoleIn('const SERVICE_ROLE = "{{SERVICE_ROLE}}";')).toBe("");
  });

  it("the set-up step syncs the repo's schema folder and refuses a repo without a role", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "bos-setup-"));
    made.push(repo);
    fs.mkdirSync(path.join(repo, "blocks", "data", "schemas"), { recursive: true });
    fs.writeFileSync(path.join(repo, "blocks", "data", "schemas", "Employee.json"), JSON.stringify(EMPLOYEE));
    const { b, c } = await client();
    await expect(syncSchemaFolderOverHttp(c, repo, { log: () => undefined, env: {} })).rejects.toMatchObject({ code: "madp.data_sync" });
    expect(b.state.defines).toHaveLength(0);
    const out = await syncSchemaFolderOverHttp(c, repo, { log: () => undefined, env: { MF_BLOCKS_OS_SERVICE_ROLE: "shop-service" } });
    expect(out.locked).toEqual(["Employee"]);
  });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=dev", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull } }).trim();
}

describe("syncDataTables on a Blocks OS project", () => {
  it("uses the HTTP path with the project's grant, not the product's CLI script", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bos-data-"));
    made.push(root);
    const dir = path.join(root, "product");
    const api = path.join(dir, "shop-api");
    fs.mkdirSync(path.join(api, "blocks", "data", "schemas"), { recursive: true });
    fs.mkdirSync(path.join(api, "scripts"), { recursive: true });
    const marker = path.join(root, "script-ran");
    fs.writeFileSync(path.join(api, "scripts", "data-sync.mjs"), `import { writeFileSync } from "node:fs";\nconst SERVICE_ROLE = "shop-service";\nconst apply = process.argv.includes("--yes");\nwriteFileSync(${JSON.stringify(marker)}, "x");\n`);
    fs.writeFileSync(path.join(api, "package.json"), JSON.stringify({ name: "shop-api", scripts: { "data:sync": "node scripts/data-sync.mjs" } }));
    git(api, "init", "-q");
    git(api, "add", "-A");
    git(api, "commit", "-q", "-m", "init");
    fs.writeFileSync(path.join(api, "blocks", "data", "schemas", "Employee.json"), JSON.stringify(EMPLOYEE));
    git(api, "add", "-A");
    git(api, "commit", "-q", "-m", "feat(api): employees");
    const sha = git(api, "rev-parse", "HEAD").slice(0, 9);
    const registry = path.join(dir, "shop.yml");
    fs.writeFileSync(registry, ["project: shop", "default_env: dev", "environments:", "  dev:", "    branch: dev", `    tenant_id: ${TENANT}`, "repos:", "  app:", `    path: ${api}`, "    repo: example-org/shop", "    branch: dev", "    role: web", ""].join("\n"));
    const app: OfficialApp = { name: "shop", dir, registry, org: "example-org", repos: { app: api }, tenant: TENANT, url: "https://shop.example.test" };

    const b = fakeBlocks();
    installBlocksOs({ env: ENV, gateway: fakeGateway(projectRow()), fetch: b.fetch });
    const prev = process.env.MF_BLOCKS_OS;
    process.env.MF_BLOCKS_OS = "true";
    const lines: string[] = [];
    try {
      const run = { id: "job-1", projectId: PROJECT, p: { project: projectRow() }, signal: new AbortController().signal, log: (l: string) => void lines.push(l), iso: () => "2026-11-28T10:00:00.000Z", heartbeat: async () => undefined, check: () => undefined };
      const out = await syncDataTables(run as never, app, { commits: [sha] });
      expect(out).toMatchObject({ status: "updated", line: updatedLine(1, 0), tables: 1 });
      expect(out.line).not.toBe(EXPOSED_LINE);
    } finally {
      if (prev === undefined) delete process.env.MF_BLOCKS_OS;
      else process.env.MF_BLOCKS_OS = prev;
    }
    expect(fs.existsSync(marker)).toBe(false);
    expect(b.state.defines.map((d) => d.schemaName)).toEqual(["Employee"]);
    expect(b.state.policies).toHaveLength(4);
    expect(lines.join("\n")).toMatch(/applied on the Blocks OS project/);
  });
});
