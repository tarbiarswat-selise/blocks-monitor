import { afterEach, describe, expect, it, vi } from "vitest";
import { linkBlocksProject, useBlocksLinks } from "@/components/blocksProject/blocksLink";
import { blocksProjectsFrom } from "@/components/blocksProject/useBlocksProjects";

afterEach(() => { vi.unstubAllGlobals(); useBlocksLinks.setState({ byProject: {} }); });

describe("linkBlocksProject (the one creation hook)", () => {
  it("creates the Blocks project once per Factory project and records the link", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { tenantGroupId: "tg1", tenantId: "Dtg1", name: "Shop" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const [a, b] = await Promise.all([linkBlocksProject({ id: "p1", name: "Shop" }), linkBlocksProject({ id: "p1", name: "Shop" })]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toEqual({ name: "Shop", madpProjectId: "p1", acceptBlocksTerms: true });
    expect(a?.tenantGroupId).toBe("tg1");
    expect(b).toBe(a);
    expect(useBlocksLinks.getState().byProject.p1?.status).toBe("linked");
  });

  it("never throws: a failed creation keeps the Factory project and offers a retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 502 })));
    await expect(linkBlocksProject({ id: "p2", name: "Shop" })).resolves.toBeNull();
    expect(useBlocksLinks.getState().byProject.p2?.status).toBe("failed");
  });

  it("skips a project that already has a Blocks project", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(linkBlocksProject({ id: "p3", name: "Shop", blocksOsProjectRef: "tg9" })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("blocksProjectsFrom", () => {
  it("flattens the groups, one item per Blocks project, newest first", () => {
    const items = blocksProjectsFrom([
      { tenantGroupId: "old", projects: [{ name: "Old", tenantId: "Dold", createdDate: "2026-01-01T00:00:00Z" }] },
      { tenantGroupId: "new", projects: [{ name: "New", environment: "dev", createdDate: "2026-11-01T00:00:00Z", applications: [{ domain: "https://new.example" }] }, { name: "New", environment: "stage" }] },
    ]);
    expect(items.map((p) => p.tenantGroupId)).toEqual(["new", "old"]);
    expect(items[0].domain).toBe("https://new.example");
  });
});
