// Fakes for the Blocks OS path (server/blocks/blocksOs): the Factory Project row behind a gateway, the grant sealed with
// a test key, and a fake fetch that plays IAM's token endpoint and the Data service. No network.
import { encryptGrant, grantAad, decryptGrant } from "../../functions/_lib/blocksOsGrant.ts";

export const KEY = "ab".repeat(32);
export const TENANT = `D${"1".repeat(32)}`;
export const PROJECT = "11111111-2222-3333-4444-555555555555";
export const ENV = {
  MF_BLOCKS_OS: "true",
  MF_BLOCKS_OS_IAM_URL: "https://iam.test",
  MF_BLOCKS_OS_URL: "https://os.test/api",
  MF_BLOCKS_OS_RELEASE_URL: "https://release.test",
  MF_BLOCKS_OS_DATA_URL: "https://data.test",
  MF_BLOCKS_OS_ROOT_KEY: "root-key-test",
  MF_BLOCKS_OS_CLIENT_ID: "client-test",
  MF_BLOCKS_OS_GRANT_KEY: KEY,
};

type Row = Record<string, unknown>;

/** A JWT-shaped token (unsigned) with this tenant_id claim. */
export const jwt = (tenant: string, n: string | number): string =>
  `h.${Buffer.from(JSON.stringify({ tenant_id: tenant, n })).toString("base64url")}.s`;

export function grantOf(o: { refreshToken?: string; accessToken?: string; expiresInMs?: number; now?: number } = {}) {
  const now = o.now ?? Date.now();
  return {
    refreshToken: o.refreshToken ?? "rt-0",
    accessToken: o.accessToken ?? jwt(TENANT, 0),
    accessExpiresAtMs: now + (o.expiresInMs ?? 10 * 60_000),
    userId: "user-1",
    tenantId: TENANT,
    clientId: "client-test",
    at: new Date(now).toISOString(),
  };
}

export function fakeGateway(row: Row) {
  const rows = new Map<string, Row>([[String(row.ItemId), { ...row }]]);
  const updates: Row[] = [];
  return {
    rows,
    updates,
    failUpdates: 0,
    async get(_schema: string, id: string) {
      const r = rows.get(id);
      return r ? { ...r } : null;
    },
    async update(_schema: string, id: string, patch: Row) {
      if (this.failUpdates > 0) {
        this.failUpdates -= 1;
        throw new Error("gateway unavailable");
      }
      updates.push(patch);
      rows.set(id, { ...rows.get(id), ...patch });
    },
    grant() {
      return decryptGrant(KEY, grantAad(PROJECT, TENANT), String(rows.get(PROJECT)?.BlocksOsGrantCiphertext)) as Row;
    },
  };
}

export function projectRow(grant = grantOf(), extra: Row = {}): Row {
  return {
    ItemId: PROJECT,
    BlocksOsProjectRef: TENANT,
    BlocksOsProjectDomain: "",
    BlocksOsGrantStatus: "active",
    BlocksOsGrantCiphertext: encryptGrant(KEY, grantAad(PROJECT, TENANT), grant),
    ...extra,
  };
}

export interface Call { method: string; url: string; headers: Record<string, string>; body?: string }

/** IAM + Data + OS on one fake fetch. `iam`: how the token endpoint answers. The data side keeps schemas, security
 *  and policies in `state`. */
export function fakeBlocks(o: { iam?: "ok" | "refuse" | "down" | "other-tenant"; failDefine?: string; noPolicies?: boolean; domain?: string } = {}) {
  const calls: Call[] = [];
  let rotation = 0;
  const state = {
    schemas: [] as Array<{ id: string; schemaName: string; collectionName: string }>,
    security: [] as Row[],
    policies: [] as Row[],
    indexes: [] as Row[],
    reloads: 0,
    defines: [] as Row[],
  };
  const answer = (status: number, json: unknown) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(json) });
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ method: init.method, url, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}) });
    const u = new URL(url);
    if (u.host === "iam.test" && u.pathname === "/api/oidc/token") {
      if (o.iam === "down") return answer(503, { error: "unavailable" });
      if (o.iam === "refuse") return answer(400, { error: "invalid_grant" });
      rotation += 1;
      return answer(200, { access_token: jwt(o.iam === "other-tenant" ? `D${"9".repeat(32)}` : TENANT, rotation), refresh_token: `rt-${rotation}`, expires_in: 420 });
    }
    if (u.host === "os.test" && u.pathname === "/api/Project/Get") {
      return answer(200, { data: { TenantId: TENANT, Applications: [{ Domain: o.domain ?? "shop-dev.blocks.test" }] } });
    }
    if (u.host !== "data.test") return answer(404, {});
    const body = init.body ? (JSON.parse(init.body) as Row) : {};
    const p = u.pathname.replace(/^\/api/, "");
    if (p === "/schemas" && init.method === "GET") {
      const name = u.searchParams.get("SchemaName");
      return answer(200, { data: { items: state.schemas.filter((s) => s.schemaName === name), totalCount: 1 } });
    }
    if (p === "/schemas/define") {
      state.defines.push({ method: init.method, ...body });
      if (o.failDefine === body.schemaName) return answer(400, { isSuccess: false, errors: { Fields: "bad" } });
      if (init.method === "POST") {
        const id = `sch-${state.schemas.length + 1}`;
        state.schemas.push({ id, schemaName: String(body.schemaName), collectionName: String(body.collectionName) });
        return answer(200, { isSuccess: true, data: { itemId: id } });
      }
      return answer(200, { isSuccess: true });
    }
    if (p === "/data-access/security/change") {
      state.security.push(body);
      return answer(200, { isSuccess: true });
    }
    if (p === "/data-access/policy/get") {
      return answer(200, { isSuccess: true, data: state.policies.filter((x) => x.schemaName === u.searchParams.get("schemaName")) });
    }
    if (p === "/data-access/policy/create") {
      if (!o.noPolicies) state.policies.push({ ...body, itemId: `pol-${state.policies.length + 1}`, operation: ["READ", "WRITE", "EDIT", "DELETE"][Number(body.operation)] });
      return answer(200, { isSuccess: true });
    }
    if (p === "/data-access/policy/update") return answer(200, { isSuccess: true });
    if (p === "/schema-configurations/reload") {
      state.reloads += 1;
      return answer(200, { isSuccess: true });
    }
    if (p === "/schemas/indexes" && init.method === "GET") return answer(200, { isSuccess: true, data: { indexes: state.indexes.filter((i) => i.schemaDefinitionItemId === u.searchParams.get("schemaDefinitionItemId")) } });
    if (p === "/schemas/indexes" && init.method === "POST") {
      state.indexes.push(body);
      return answer(200, { isSuccess: true });
    }
    return answer(404, {});
  };
  return { fetch, calls, state };
}
