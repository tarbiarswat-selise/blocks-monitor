import { describe, expect, it } from "vitest";
import { callbackAction, createGrantTickets, engineRedirectOf, grantReturnPath, grantReturnUrl, idpHostOf } from "../../server/blocks/engineGrantSignIn.ts";

const APP = "https://dev-factory.blocksdevelopers.com:4001";
const ENGINE = "https://dev-monitor.blocksdevelopers.com:4001/login/callback";
const grant = { madpProjectId: "p1", tenantId: "D1", userId: "u1" };

describe("engine grant sign-in on the engine client's host", () => {
  it("reads the engine redirect: a separate host, or the app's own callback by default", () => {
    const sep = engineRedirectOf(APP, ENGINE);
    expect(sep).toEqual({ redirectUri: ENGINE, origin: "https://dev-monitor.blocksdevelopers.com:4001", host: "dev-monitor.blocksdevelopers.com:4001", separate: true });
    const same = engineRedirectOf(APP, undefined);
    expect(same.redirectUri).toBe(`${APP}/login/callback`);
    expect(same.separate).toBe(false);
  });

  it("falls back to the app's callback for a redirect that is not https …/login/callback", () => {
    const warns: string[] = [];
    for (const bad of ["http://dev-monitor.blocksdevelopers.com:4001/login/callback", "https://x.example/other", "https://x.example/login/callback?a=1", "nope"]) {
      const r = engineRedirectOf(APP, bad, (l) => warns.push(l));
      expect(r.separate).toBe(false);
      expect(r.redirectUri).toBe(`${APP}/login/callback`);
    }
    expect(warns).toHaveLength(4);
  });

  it("tickets are one-time, expire and refuse malformed ids", () => {
    let t = 0;
    const tickets = createGrantTickets({ ttlMs: 1000, now: () => t });
    const id = tickets.issue({ ...grant, viaTicket: true });
    expect(id).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(tickets.take(id)).toEqual({ ...grant, viaTicket: true });
    expect(tickets.take(id)).toBeNull();
    const late = tickets.issue(grant);
    t = 1001;
    expect(tickets.take(late)).toBeNull();
    expect(tickets.take("../x")).toBeNull();
    expect(tickets.take("")).toBeNull();
  });

  it("tells the app host, the engine host and any other host apart", () => {
    const sep = engineRedirectOf(APP, ENGINE);
    expect(idpHostOf("dev-factory.blocksdevelopers.com:4001", "dev-factory.blocksdevelopers.com:4001", sep)).toBe("app");
    expect(idpHostOf("dev-monitor.blocksdevelopers.com:4001", "dev-factory.blocksdevelopers.com:4001", sep)).toBe("engine");
    expect(idpHostOf("evil.example", "dev-factory.blocksdevelopers.com:4001", sep)).toBe("other");
    // without a separate engine host the monitor name is just another host
    expect(idpHostOf("dev-monitor.blocksdevelopers.com:4001", "dev-factory.blocksdevelopers.com:4001", engineRedirectOf(APP, undefined))).toBe("other");
  });

  it("a callback on the engine host only makes a grant and never opens a session", () => {
    expect(callbackAction("engine", {})).toBe("refuse");
    expect(callbackAction("engine", { grant: { ...grant, viaTicket: true } })).toBe("grant");
    expect(callbackAction("engine", { grant })).toBe("refuse");
    expect(callbackAction("app", { grant: { ...grant, viaTicket: true } })).toBe("refuse");
    expect(callbackAction("other", { grant: { ...grant, viaTicket: true } })).toBe("refuse");
    expect(callbackAction("other", {})).toBe("refuse");
  });

  it("keeps the same-host path: app-host grant states and sign-ins", () => {
    expect(callbackAction("app", { grant })).toBe("grant");
    expect(callbackAction("app", {})).toBe("session");
  });

  it("returns only to a safe path on the app origin", () => {
    expect(grantReturnPath("/p/p1/build?x=1", "p1")).toBe("/p/p1/build?x=1");
    for (const bad of [undefined, 7, "//evil.example/x", "https://evil.example/", "/\\evil", "/%2F%2Fevil", "/login/callback", "/api/idp/callback", "relative"]) {
      expect(grantReturnPath(bad, "p1")).toBe("/p/p1/build");
    }
    expect(grantReturnUrl(APP, { ...grant, returnTo: "//evil.example" })).toBe(`${APP}/p/p1/build`);
    expect(grantReturnUrl(APP, { ...grant, returnTo: "/p/p1/build" })).toBe(`${APP}/p/p1/build`);
  });
});

describe("browser: where a grant callback may send the person", async () => {
  const { grantReturnUrl: browserReturn } = await import("../../src/blocks/iamRedirect.ts");
  const origins = new Set([APP]);
  it("accepts https on the app origin with a safe path only", () => {
    expect(browserReturn(`${APP}/p/p1/build`, origins)).toBe(`${APP}/p/p1/build`);
    expect(browserReturn("https://evil.example/p/p1/build", origins)).toBeNull();
    expect(browserReturn("http://dev-factory.blocksdevelopers.com:4001/p/p1/build", origins)).toBeNull();
    expect(browserReturn(`${APP}/login/callback`, origins)).toBeNull();
    expect(browserReturn(42, origins)).toBeNull();
  });
});
