// Data tables on the person's own Blocks OS project (BLOCKS-OS-DESIGN.md): what the template's scripts/data-sync.mjs
// does with the Blocks CLI (`data schema push`, `data sync`, `data rules deploy`, `data schema indexes create`), done
// over the Data service's HTTP API with the project's grant (server/blocks/blocksOs/client.ts). The Blocks CLI 0.11
// cannot target this platform. Request bodies follow blocks-data (Api/Controllers/DataGateway: SchemaController,
// DataAccessController, SchemaIndexController, SchemaConfigurationController) and the CLI's own calls
// (blocks-cli src/commands/data/schema/push.ts, data/rules/deploy.ts):
//
//   1. each schema file: GET /schemas?ProjectKey&SchemaName -> POST /schemas/define (new) or PUT /schemas/define
//      {…file, itemId} (existing): a new table lands at the User access level (never Public);
//   2. rules, for every table whose id is known (also after a failure, fail closed): POST /data-access/security/change
//      {schemaId, operation 0..3, policyType 0, fieldNames [], accessLevel 3 (Custom)} and the four ServiceOnly*
//      policies (POST /data-access/policy/create, or /policy/update for one that exists by name), allowed only when the
//      caller has the API's service role;
//   3. POST /schema-configurations/reload (the gateway serves the old configuration until it reloads);
//   4. a unique index on UKey (GET/POST /schemas/indexes), as the template makes, max 15 user indexes per schema;
//   5. the check: every new table has policies for all four operations (GET /data-access/policy/get?schemaName).
import fs from "node:fs";
import path from "node:path";
import type { BlocksOsClient } from "../../../blocks/blocksOs/client.ts";
import { JobFailure } from "../run.ts";

type Row = Record<string, unknown>;
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const OPS: ReadonlyArray<readonly [number, string]> = [[0, "ServiceOnlyRead"], [1, "ServiceOnlyWrite"], [2, "ServiceOnlyEdit"], [3, "ServiceOnlyDelete"]];
const ACCESS_CUSTOM = 3;
const POLICY_RLS = 0;
const MAX_INDEXES = 15;
const OP_NAMES: Record<string, number> = { read: 0, write: 1, insert: 1, edit: 2, update: 2, delete: 3 };
/** PolicyOperation as a number (the service may answer READ / WRITE / EDIT / DELETE) (pure). */
const opOf = (v: unknown): number => (typeof v === "number" ? v : /^\d+$/.test(text(v)) ? Number(text(v)) : (OP_NAMES[text(v).toLowerCase()] ?? -1));

/** The template's policy for one operation (scripts/data-sync.mjs step 4), as policy/create takes it (pure). */
export function servicePolicy(schemaName: string, schemaId: string, operation: number, policyName: string, role: string): Row {
  return {
    schemaName, schemaId, policyName, policyDescription: "Only the API service identity may access this table.",
    policyType: POLICY_RLS, operation, fieldNames: [], priority: 0, isAllowPolicy: true,
    ruleGroup: { logicalOperator: 0, nestedGroups: [], rules: [{ leftSource: 0, leftOperand: "Roles", operator: 6, rightSource: 2, rightOperand: "", rightOperands: [], staticValue: role, description: `caller has ${role}` }] },
  };
}

/** The API's service role as the repo's data-sync script names it (`const SERVICE_ROLE = … "role";`), or "" (pure). */
export function serviceRoleIn(source: string | null | undefined): string {
  return /^const SERVICE_ROLE = (?:process\.env\.MF_BLOCKS_BROKER_URL && process\.env\.MF_BLOCKS_DATA_SERVICE_ROLE \|\| )?"([A-Za-z0-9_-]{1,128})";\r?$/m.exec(source ?? "")?.[1] ?? "";
}

const ok = (r: { status: number; json: unknown }): boolean => r.status >= 200 && r.status < 300 && rec(r.json).isSuccess !== false;
const short = (r: { status: number; json: unknown }): string => {
  const j = rec(r.json);
  const errs = rec(j.errors);
  const why = text(j.message) || text(j.Message) || Object.keys(errs).slice(0, 3).join(",") || text(j.error);
  return `HTTP ${r.status}${why ? ` ${why.slice(0, 120)}` : ""}`;
};

/** A schema list page: { data: { items, totalCount } } (one more data level tolerated) (pure). */
function items(json: unknown): Row[] {
  const d = rec(rec(json).data);
  const body = Array.isArray(rec(d.data).items) ? rec(d.data) : Array.isArray(d.items) ? d : rec(json);
  return Array.isArray(body.items) ? (body.items as unknown[]).map(rec) : [];
}

/** The new schema's id in a define answer ({ data: { itemId } } or { itemId }) (pure, as the CLI's createdSchemaId). */
export function createdSchemaId(json: unknown): string {
  const root = rec(json);
  const data = Object.keys(rec(root.data)).length ? rec(root.data) : root;
  return text(data.itemId) || text(data.id);
}

export interface HttpSyncOutcome {
  /** Tables the push created now. */
  created: string[];
  /** Tables whose four policies are confirmed on Blocks. */
  locked: string[];
  /** New tables that may be open: created (or maybe created) and not confirmed locked. */
  open: string[];
  /** Why it stopped ("" when everything went through). */
  failure: string;
}

/** Applies the schema files (their JSON documents) and locks every table to `role` (see the top of this file). */
export async function syncTablesOverHttp(client: BlocksOsClient, docs: Row[], role: string, o: { log: (line: string) => void; newTables?: string[]; check?: () => void }): Promise<HttpSyncOutcome> {
  const projectKey = client.tenantId;
  const created: string[] = [];
  const idByName = new Map<string, string>();
  let failure = "";
  const check = o.check ?? (() => undefined);

  const findId = async (schemaName: string): Promise<string> => {
    const q = new URLSearchParams({ PageNo: "1", PageSize: "5", ProjectKey: projectKey, SchemaName: schemaName });
    const res = await client.call("data", "GET", `/schemas?${q}`);
    if (!ok(res)) throw new Error(`schema list ${schemaName}: ${short(res)}`);
    return text(items(res.json).find((i) => text(i.schemaName) === schemaName)?.id);
  };

  // 1. the schemas
  for (const doc of docs) {
    check();
    const schemaName = text(doc.schemaName);
    if (!schemaName) continue;
    try {
      const existing = await findId(schemaName);
      const portable: Row = { ...doc };
      delete portable.itemId;
      delete portable.id;
      const res = await client.call("data", existing ? "PUT" : "POST", "/schemas/define", existing ? { ...portable, itemId: existing, projectKey } : { ...portable, projectKey });
      if (!ok(res)) throw new Error(`define ${schemaName}: ${short(res)}`);
      let id = existing || createdSchemaId(res.json);
      if (!existing) {
        created.push(schemaName);
        if (!id) id = await findId(schemaName);
      }
      if (id) idByName.set(schemaName, id);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      // a define that may have landed: its id is looked up for the rules below
      try {
        const id = await findId(schemaName);
        if (id) {
          idByName.set(schemaName, id);
          if (o.newTables?.includes(schemaName) && !created.includes(schemaName)) created.push(schemaName);
        }
      } catch { /* unknown: it counts as maybe created below */ }
      break;
    }
  }
  const missing = docs.map((d) => text(d.schemaName)).filter((n) => n && !idByName.has(n));
  if (missing.length && !failure) failure = `schema(s) ${missing.join(", ")} not found after the push`;

  // 2. the rules of every table whose id is known (also after a failure: fail closed)
  for (const [schemaName, schemaId] of idByName) {
    check();
    try {
      for (const [operation] of OPS) {
        const res = await client.call("data", "POST", "/data-access/security/change", { schemaId, operation, policyType: POLICY_RLS, fieldNames: [], accessLevel: ACCESS_CUSTOM, projectKey });
        if (!ok(res)) throw new Error(`security ${schemaName}: ${short(res)}`);
      }
      const have = await client.call("data", "GET", `/data-access/policy/get?${new URLSearchParams({ schemaName })}`);
      const existing = new Map((Array.isArray(rec(have.json).data) ? (rec(have.json).data as unknown[]).map(rec) : []).map((p) => [text(p.policyName), text(p.itemId)]));
      for (const [operation, policyName] of OPS) {
        const p = servicePolicy(schemaName, schemaId, operation, policyName, role);
        const itemId = existing.get(policyName);
        const res = itemId
          ? await client.call("data", "POST", "/data-access/policy/update", { itemId, policyName, policyDescription: p.policyDescription, fieldNames: p.fieldNames, priority: p.priority, isAllowPolicy: p.isAllowPolicy, ruleGroup: p.ruleGroup, projectKey })
          : await client.call("data", "POST", "/data-access/policy/create", { ...p, projectKey });
        if (!ok(res)) throw new Error(`policy ${schemaName}/${policyName}: ${short(res)}`);
      }
    } catch (e) {
      failure ||= e instanceof Error ? e.message : String(e);
    }
  }

  // 3. reload (a failed reload never undoes the writes: it is reported, the next build reloads again)
  const reload = await client.call("data", "POST", "/schema-configurations/reload").catch((e: unknown) => ({ status: 0, json: { message: String(e) } }));
  if (!ok(reload)) failure ||= `reload: ${short(reload)}`;

  // 4. unique UKey indexes (only when everything above went through, as the template)
  if (!failure) {
    for (const doc of docs) {
      const schemaName = text(doc.schemaName);
      const id = idByName.get(schemaName);
      const fields = Array.isArray(doc.fields) ? (doc.fields as unknown[]).map(rec) : [];
      if (!id || !fields.some((f) => text(f.name) === "UKey")) continue;
      try {
        const list = await client.call("data", "GET", `/schemas/indexes?${new URLSearchParams({ schemaDefinitionItemId: id })}`);
        const d = rec(rec(list.json).data);
        const indexes = (Array.isArray(d.indexes) ? d.indexes : Array.isArray(rec(list.json).data) ? (rec(list.json).data as unknown[]) : []).map(rec);
        const has = indexes.some((i) => i.isUnique === true && Array.isArray(i.fields) && i.fields.length === 1 && text(rec(i.fields[0]).fieldName) === "UKey");
        if (has) continue;
        if (indexes.length >= MAX_INDEXES) { o.log(`${schemaName}: already ${MAX_INDEXES} user indexes, no UKey index`); continue; }
        const res = await client.call("data", "POST", "/schemas/indexes", { schemaDefinitionItemId: id, name: "UKey_unique", fields: [{ fieldName: "UKey", direction: "ASC" }], isUnique: true });
        if (!ok(res)) o.log(`${schemaName}: UKey index not made (${short(res)})`);
      } catch (e) {
        o.log(`${schemaName}: UKey index not made (${e instanceof Error ? e.message.slice(0, 120) : "error"})`);
      }
    }
  }

  // 5. the check on Blocks itself: every new (or maybe new) table has its four policies
  const doubt = new Set([...created, ...(failure ? (o.newTables ?? []) : [])]);
  const locked: string[] = [];
  const open: string[] = [];
  for (const schemaName of doubt) {
    if (!idByName.has(schemaName) && !created.includes(schemaName)) {
      // never pushed (the push stopped before it): it exists only if Blocks has it
      const id = await findId(schemaName).catch(() => "?");
      if (!id) continue;
      if (id === "?") { open.push(schemaName); continue; }
    }
    try {
      const res = await client.call("data", "GET", `/data-access/policy/get?${new URLSearchParams({ schemaName })}`);
      const ops = new Set((Array.isArray(rec(res.json).data) ? (rec(res.json).data as unknown[]).map(rec) : []).map((p) => opOf(p.operation)));
      if (ok(res) && OPS.every(([op]) => ops.has(op))) locked.push(schemaName);
      else open.push(schemaName);
    } catch {
      open.push(schemaName);
    }
  }
  return { created, locked, open, failure };
}

/** The setup's first data step (app.ts dataSync) on a Blocks OS project: the repo's blocks/data/schemas/*.json on disk,
 *  locked to the role its scripts/data-sync.mjs names (or MF_BLOCKS_OS_SERVICE_ROLE). Throws a plain JobFailure when
 *  it does not go through or a new table may be open. */
export async function syncSchemaFolderOverHttp(client: BlocksOsClient, repo: string, o: { log: (line: string) => void; check?: () => void; env?: Record<string, string | undefined> }): Promise<HttpSyncOutcome> {
  const dir = path.join(repo, "blocks", "data", "schemas");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
  const docs = files.map((f) => rec(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, ""))));
  const script = path.join(repo, "scripts", "data-sync.mjs");
  const role = serviceRoleIn(fs.existsSync(script) ? fs.readFileSync(script, "utf8") : "") || text((o.env ?? process.env).MF_BLOCKS_OS_SERVICE_ROLE);
  if (!role) throw new JobFailure("The product's data set-up does not name the API's service role. Ask the engine team to add it, then start it again.", "madp.data_sync");
  const res = await syncTablesOverHttp(client, docs, role, { log: o.log, newTables: docs.map((d) => text(d.schemaName)).filter(Boolean), ...(o.check ? { check: o.check } : {}) });
  if (res.open.length) o.log(`SECURITY: new data table(s) ${res.open.join(", ")} may be readable by anyone on the Blocks OS project until the data set-up runs again (${res.failure || "rules missing"})`);
  if (res.failure || res.open.length) throw new JobFailure("Setting up the product's data did not go through. Start it again; if it fails again, ask the engine team to look into it.", "madp.data_sync");
  return res;
}
