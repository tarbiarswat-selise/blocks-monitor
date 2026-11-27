// The workspace.rename op (server side, no longer offered in the UI: every person has one space they never see): a saved
// name reaching the cached workspace lists.
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const fn = vi.hoisted(() => ({ callFunction: vi.fn() }));
vi.mock("../../src/blocks/fn", async (orig) => ({ ...(await orig<typeof import("../../src/blocks/fn")>()), callFunction: fn.callFunction }));

const { FunctionError } = await import("../../src/blocks/fn");
const { resetWorkspaceStore } = await import("../../src/blocks/workspaces/store");
const { applyWorkspaceName, meKeys } = await import("../../src/blocks/workspaces/queries");
const { renameWorkspace } = await import("../../src/blocks/workspaces/ops");
const { queryClient } = await import("../../src/blocks/queryClient");
const { useSession } = await import("../../src/blocks/session");

const WS = "ws-1";
const UID = "user-1";

afterEach(() => {
  resetWorkspaceStore(false);
  queryClient.clear();
  fn.callFunction.mockReset();
  useSession.setState({ profile: null } as never);
});

describe("a saved name everywhere at once", () => {
  const rows = (name: string) => [
    { ItemId: WS, WorkspaceId: WS, Name: name, Status: "active" },
    { ItemId: "ws-2", WorkspaceId: "ws-2", Name: "Other workspace", Status: "active" },
  ];

  it("applyWorkspaceName rewrites every cached workspace list of the person and notifies its observers", () => {
    const client = new QueryClient();
    const mine = [...meKeys.workspaces(UID), [WS, "ws-2"]];
    const all = [...meKeys.workspaces(UID), "all"];
    const otherPerson = [...meKeys.workspaces("someone-else"), [WS]];
    client.setQueryData(mine, rows("Northwind Lab"));
    client.setQueryData(all, rows("Northwind Lab"));
    client.setQueryData(otherPerson, rows("Northwind Lab"));
    const seen: string[] = [];
    const observer = new QueryObserver<{ ItemId: string; Name: string }[]>(client, { queryKey: mine, enabled: false });
    const stop = observer.subscribe((r) => seen.push(r.data?.[0]?.Name ?? ""));

    applyWorkspaceName(client, UID, WS, "Northwind App Center");
    stop();

    expect(client.getQueryData<{ Name: string }[]>(mine)?.map((r) => r.Name)).toEqual(["Northwind App Center", "Other workspace"]);
    expect(client.getQueryData<{ Name: string }[]>(all)?.map((r) => r.Name)).toEqual(["Northwind App Center", "Other workspace"]);
    expect(client.getQueryData<{ Name: string }[]>(otherPerson)?.[0].Name).toBe("Northwind Lab");
    expect(seen).toEqual(["Northwind App Center"]);
  });

  it("renameWorkspace sends the name the admin saw and writes the answer into the cache before the refetch", async () => {
    useSession.setState({ profile: { userId: UID } } as never);
    const key = [...meKeys.workspaces(UID), [WS, "ws-2"]];
    queryClient.setQueryData(key, rows("Northwind Lab"));
    fn.callFunction.mockResolvedValue({ data: { workspace: { id: WS, name: "Northwind App Center", updatedAt: "2026-11-05T10:00:00.000Z" }, changed: true } });

    const r = await renameWorkspace({ workspaceId: WS, name: "Northwind App Center", expectedName: "Northwind Lab" });

    expect(r).toMatchObject({ ok: true, value: { changed: true } });
    expect(fn.callFunction).toHaveBeenCalledWith("workspace", "workspace.rename",
      { workspaceId: WS, name: "Northwind App Center", expectedName: "Northwind Lab" }, expect.objectContaining({ requestId: expect.any(String) }));
    expect(queryClient.getQueryData<{ Name: string }[]>(key)?.[0].Name).toBe("Northwind App Center");
  });

  it("a conflict keeps the cache as it is and says someone else renamed it", async () => {
    useSession.setState({ profile: { userId: UID } } as never);
    const key = [...meKeys.workspaces(UID), [WS]];
    queryClient.setQueryData(key, rows("Renamed elsewhere").slice(0, 1));
    fn.callFunction.mockRejectedValue(new FunctionError("conflict", "conflict", "request-1", "tenancy.workspaceRenamed"));

    const r = await renameWorkspace({ workspaceId: WS, name: "Northwind App Center", expectedName: "Northwind Lab" });

    expect(r).toMatchObject({ ok: false, code: "conflict", error: expect.stringContaining("Someone else renamed this workspace") });
    expect(queryClient.getQueryData<{ Name: string }[]>(key)?.[0].Name).toBe("Renamed elsewhere");
  });
});
