// The engine's Blocks OS client (server/blocks/blocksOs/client.ts), the per-project switch (productTenant.ts), the
// keep-alive (runtime.ts) and the provisioner's skip: a fake gateway row and a fake fetch, no network, no CLI.
import { afterEach, describe, expect, it } from "vitest";
import { BlocksOsGrantExpired, GRANT_EXPIRED_MESSAGE, createBlocksOsClient, domainOfProject, ensureBlocksOsProject, resetBlocksOsClients } from "../../server/blocks/blocksOs/client.ts";
import { isBlocksOsProject, productTenantOf } from "../../server/blocks/blocksOs/productTenant.ts";
import { installBlocksOs, keepAliveProjects, startBlocksOsKeepAlive, uninstallBlocksOs } from "../../server/blocks/blocksOs/runtime.ts";
import { blocksProjectId } from "../../server/blocks/projectIdentity.ts";
import { createProvisioner } from "../../server/blocks/provisioning.ts";
import { ENV, PROJECT, TENANT, fakeBlocks, fakeGateway, grantOf, jwt, projectRow } from "./blocksOsFakes.ts";

afterEach(() => {
  resetBlocksOsClients();
  uninstallBlocksOs();
});

const LEGACY = `D${"a".repeat(32)}`;

describe("productTenantOf: per project", () => {
  it("uses the linked Blocks OS project only when the host enables the path", () => {
    const row = { ...projectRow(), BlocksProjectRef: LEGACY, BlocksProvisioningStatus: "ready" };
    expect(productTenantOf(row, ENV)).toMatchObject({ mode: "blocksOs", tenantId: TENANT, ready: true });
    expect(isBlocksOsProject(row, ENV)).toBe(true);
    expect(productTenantOf(row, { ...ENV, MF_BLOCKS_OS: "" })).toMatchObject({ mode: "legacy", tenantId: LEGACY, ready: true });
    expect(isBlocksOsProject(row, {})).toBe(false);
  });

  it("keeps a legacy project on the legacy path on a Blocks OS host", () => {
    const row = { ItemId: "p", BlocksProjectRef: LEGACY, BlocksProvisioningStatus: "pending" };
    expect(productTenantOf(row, ENV)).toMatchObject({ mode: "legacy", ready: false, waiting: "pending" });
    expect(() => blocksProjectId(row, ENV)).toThrow(/still being set up/);
  });

  it("blocksProjectId answers the Blocks OS tenant without any provisioning, and asks for a sign-in without a grant", () => {
    expect(blocksProjectId({ ...projectRow(), BlocksProvisioningStatus: "" }, ENV)).toBe(TENANT);
    expect(() => blocksProjectId({ ...projectRow(), BlocksOsGrantStatus: "expired" }, ENV)).toThrow(GRANT_EXPIRED_MESSAGE);
    expect(() => blocksProjectId({ ...projectRow(), BlocksOsProjectRef: "nope" }, ENV)).toThrow(/not linked/);
  });
});

describe("the Blocks OS client", () => {
  it("uses a token with time left as it is: Bearer + the root key, path under /api", async () => {
    const gw = fakeGateway(projectRow());
    const b = fakeBlocks();
    const c = await createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: b.fetch });
    expect(c.tenantId).toBe(TENANT);
    await c.call("os", "GET", "/Project/Get");
    await c.call("data", "POST", "/api/schema-configurations/reload");
    expect(b.calls.map((x) => x.url)).toEqual(["https://os.test/api/Project/Get", "https://data.test/api/schema-configurations/reload"]);
    expect(b.calls[0]!.headers).toMatchObject({ Authorization: `Bearer ${jwt(TENANT, 0)}`, "x-blocks-key": "root-key-test" });
    expect(gw.updates).toEqual([]);
  });

  it("refreshes under 2 minutes left and writes the rotated refresh token back, encrypted", async () => {
    const gw = fakeGateway(projectRow(grantOf({ expiresInMs: 60_000 })));
    const b = fakeBlocks();
    const c = await createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: b.fetch });
    await c.call("data", "GET", "/schemas");
    const token = b.calls[0]!;
    expect(token.url).toBe(`https://iam.test/api/oidc/token?tenant_id=${TENANT}`);
    expect(token.headers).toMatchObject({ "Content-Type": "application/x-www-form-urlencoded", "x-blocks-key": "root-key-test" });
    expect(Object.fromEntries(new URLSearchParams(token.body))).toEqual({ grant_type: "refresh_token", refresh_token: "rt-0", client_id: "client-test" });
    expect(b.calls[1]!.headers.Authorization).toBe(`Bearer ${jwt(TENANT, 1)}`);
    expect(gw.grant()).toMatchObject({ refreshToken: "rt-1", accessToken: jwt(TENANT, 1), tenantId: TENANT });
    expect(String(gw.rows.get(PROJECT)!.BlocksOsGrantCiphertext)).not.toContain("rt-1");
    expect(gw.rows.get(PROJECT)!.BlocksOsGrantStatus).toBe("active");
  });

  it("serialises refreshes per project: parallel calls spend the rotating refresh token once", async () => {
    const gw = fakeGateway(projectRow(grantOf({ expiresInMs: 0 })));
    const b = fakeBlocks();
    const [c1, c2] = await Promise.all([1, 2].map(() => createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: b.fetch })));
    await Promise.all([c1!.call("data", "GET", "/a"), c2!.call("data", "GET", "/b"), c1!.call("data", "GET", "/c")]);
    expect(b.calls.filter((x) => x.url.includes("/oidc/token"))).toHaveLength(1);
    await c2!.refresh();
    const tokens = b.calls.filter((x) => x.url.includes("/oidc/token"));
    expect(tokens).toHaveLength(2);
    expect(new URLSearchParams(tokens[1]!.body).get("refresh_token")).toBe("rt-1");
  });

  it("a refusal marks the grant expired and fails plainly", async () => {
    const gw = fakeGateway(projectRow(grantOf({ expiresInMs: 0 })));
    const c = await createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: fakeBlocks({ iam: "refuse" }).fetch });
    const err = await c.call("data", "GET", "/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlocksOsGrantExpired);
    expect((err as Error).message).toBe("Sign in again so the team can keep building.");
    expect(gw.rows.get(PROJECT)!.BlocksOsGrantStatus).toBe("expired");
  });

  it("a token for another tenant is never used; IAM being down is not an expiry", async () => {
    const gw = fakeGateway(projectRow(grantOf({ expiresInMs: 0 })));
    const other = await createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: fakeBlocks({ iam: "other-tenant" }).fetch });
    await expect(other.token()).rejects.toBeInstanceOf(BlocksOsGrantExpired);
    resetBlocksOsClients();
    const gw2 = fakeGateway(projectRow(grantOf({ expiresInMs: 0 })));
    const down = await createBlocksOsClient({ env: ENV, gateway: gw2, projectId: PROJECT, fetch: fakeBlocks({ iam: "down" }).fetch });
    await expect(down.token()).rejects.toMatchObject({ code: "blocks_os.iam_unavailable" });
    expect(gw2.rows.get(PROJECT)!.BlocksOsGrantStatus).toBe("active");
  });

  it("keeps a rotated grant it could not save and saves it on the next use", async () => {
    const gw = fakeGateway(projectRow(grantOf({ expiresInMs: 0 })));
    gw.failUpdates = 3;
    const c = await createBlocksOsClient({ env: ENV, gateway: gw, projectId: PROJECT, fetch: fakeBlocks().fetch });
    expect(await c.token()).toBe(jwt(TENANT, 1));
    expect(gw.updates).toHaveLength(0);
    expect(await c.token()).toBe(jwt(TENANT, 1));
    expect(gw.grant()).toMatchObject({ refreshToken: "rt-1" });
  }, 10_000);

  it("refuses without a grant or a link", async () => {
    const none = fakeGateway(projectRow(grantOf(), { BlocksOsGrantStatus: "" }));
    const c = await createBlocksOsClient({ env: ENV, gateway: none, projectId: PROJECT, fetch: fakeBlocks().fetch });
    await expect(c.token()).rejects.toBeInstanceOf(BlocksOsGrantExpired);
    await expect(createBlocksOsClient({ env: ENV, gateway: fakeGateway(projectRow(grantOf(), { BlocksOsProjectRef: "" })), projectId: PROJECT })).rejects.toMatchObject({ code: "blocks_os.not_linked" });
    await expect(createBlocksOsClient({ env: { ...ENV, MF_BLOCKS_OS_GRANT_KEY: "short" }, gateway: none, projectId: PROJECT })).rejects.toMatchObject({ code: "blocks_os.not_configured" });
  });

  it("reads and saves the dev address once (never creates a project)", async () => {
    const gw = fakeGateway(projectRow());
    const b = fakeBlocks();
    expect(await ensureBlocksOsProject({ env: ENV, gateway: gw, projectId: PROJECT, fetch: b.fetch })).toEqual({ tenantId: TENANT, domain: "https://shop-dev.blocks.test" });
    expect(gw.rows.get(PROJECT)!.BlocksOsProjectDomain).toBe("https://shop-dev.blocks.test");
    await ensureBlocksOsProject({ env: ENV, gateway: gw, projectId: PROJECT, fetch: b.fetch });
    expect(b.calls.map((x) => `${x.method} ${new URL(x.url).pathname}`)).toEqual(["GET /api/Project/Get"]);
    expect(domainOfProject({ data: { TenantId: `D${"2".repeat(32)}`, Applications: [{ Domain: "x" }] } }, TENANT)).toBe("");
  });
});

describe("the keep-alive", () => {
  it("renews only linked Blocks OS projects with active jobs or a build under way", async () => {
    const other = { ItemId: "legacy-1", BlocksProjectRef: LEGACY };
    const idle = { ItemId: "idle-1", BlocksOsProjectRef: TENANT, BlocksOsGrantStatus: "active" };
    const building = { ItemId: "b-1", BlocksOsProjectRef: TENANT, BlocksOsGrantStatus: "active", BlocksOsDeployState: JSON.stringify({ status: "building" }) };
    const jobs = [{ ProjectId: PROJECT, Status: "running" }, { ProjectId: "legacy-1", Status: "queued" }, { ProjectId: "idle-1", Status: "failed" }];
    expect(keepAliveProjects(jobs, [projectRow(), other, idle, building], ENV).sort()).toEqual([PROJECT, "b-1"].sort());
    expect(keepAliveProjects(jobs, [projectRow()], {})).toEqual([]);

    const gw = fakeGateway(projectRow());
    const b = fakeBlocks();
    installBlocksOs({ env: ENV, gateway: gw, fetch: b.fetch });
    const lines: string[] = [];
    const k = startBlocksOsKeepAlive({ rows: (s) => (s === "EngineJob" ? jobs : [projectRow()]), log: (l) => lines.push(l), timer: false });
    expect(await k.tick()).toEqual({ renewed: [PROJECT], expired: [], failed: [] });
    expect(gw.grant()).toMatchObject({ refreshToken: "rt-1" });
    expect(lines.join("\n")).not.toMatch(/rt-|Bearer|root-key/);
  });
});

describe("the provisioner", () => {
  it("never makes a Blocks project for a Blocks OS project, and still does for a legacy one", async () => {
    const rows = new Map<string, Record<string, unknown>>([
      ["os", { ItemId: "00000000-0000-0000-0000-000000000001", Name: "Shop", Status: "active", BlocksProvisioningStatus: "pending", BlocksOsProjectRef: TENANT }],
      ["legacy", { ItemId: "00000000-0000-0000-0000-000000000002", Name: "Old", Status: "active", BlocksProvisioningStatus: "pending" }],
    ]);
    const byId = (id: string) => [...rows.values()].find((r) => r.ItemId === id) ?? null;
    const made: string[] = [];
    const p = createProvisioner({
      list: async () => [...rows.values()],
      get: async (id) => byId(id),
      change: async (row, patch) => { Object.assign(byId(String(row.ItemId))!, patch); return true; },
    }, {
      preview: async () => undefined,
      create: async (name) => { made.push(name); return { tenantId: LEGACY, domain: "https://old.test" } as never; },
      find: async () => null,
    }, Date.now, ENV);
    await p.scan();
    expect(made).toHaveLength(1);
    expect(made[0]).toContain("00000000-0000-0000-0000-000000000002");
    expect(rows.get("os")!.BlocksProvisioningStatus).toBe("pending");
  });
});
