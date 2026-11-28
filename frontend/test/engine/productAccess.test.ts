// Who may use a product follows its requirements (official/productAccess.ts accessModeOf): a public product (a game, a
// public tool) has no sign-in at all; only explicit needs (sign-in, accounts, roles, personal data per user) give it
// the Blocks login. The public scaffold (official/publicApp.ts), the planner's sign-in task (scope/board.ts) and the
// lane brief (official/build.ts describeWork, build/prompt.ts productBrief) follow it. Fakes only.
//   npx vitest run --config test/engine/vitest.config.ts test/engine/productAccess.test.ts
import { describe, expect, it } from "vitest";
import { accessModeOf, accountNeedIn, PUBLIC_RULE } from "../../server/local/engine/official/productAccess.ts";
import { LOGIN_FILES, PUBLIC_ROUTES, publicAppChanges } from "../../server/local/engine/official/publicApp.ts";
import { withoutSignInTasks, type Task } from "../../server/local/engine/kinds/scope/board.ts";
import { describeWork } from "../../server/local/engine/official/build.ts";

type Row = Record<string, unknown>;
const project = (rows: Record<string, Row[]> = {}, own: Row = {}) => ({
  project: { ItemId: "p1", Name: "Ludo Star", CurrentScopeVersion: 1, ...own } as Row,
  rows: (schema: string) => (rows[schema] ?? []).map((r) => ({ ProjectId: "p1", ...r })),
});

describe("accessModeOf", () => {
  it("a game whose requirements need no account is public", () => {
    const p = project({
      Requirement: [{ Title: "Up to four players roll the dice on one screen", Text: "Anyone can play in the browser." }],
      Feature: [{ Key: "f1", Title: "Board and dice", Description: "Classic ludo rules", ScopeVersion: 1 }],
      Story: [{ FeatureRef: "feature:f1", Title: "Roll the dice", AcceptanceCriteria: ["A six gives another roll"], ScopeVersion: 1 }],
      // the analysis proposes sign-in for every project: a proposal is no evidence
      TechDecision: [{ Title: "Sign-in and roles", Choice: "IAM sign-in with roles per workspace", Status: "proposed" }],
      // the analyst's question mentions sign-in; only the answer counts
      Clarification: [{ Question: "How do players sign in, and who sets up their access?", Answer: "They don't, guests just play.", Status: "answered" }],
    }, { Brief: "A public ludo game for guests." });
    expect(accessModeOf(p)).toMatchObject({ mode: "public" });
  });

  it("a project with nothing about access keeps sign-in (the safe default)", () => {
    expect(accessModeOf(project()).mode).toBe("accounts");
  });

  it("an explicit public statement wins over older account stories, also as later feedback", () => {
    const p = project({
      Feature: [{ Key: "a", Title: "Accounts", Description: "Create an account and sign in", ScopeVersion: 1 }],
      Ticket: [{ Type: "fix", Title: "Ludo Star is a public game: no accounts, no sign-in and no sign-up anywhere" }],
    });
    expect(accessModeOf(p)).toMatchObject({ mode: "public" });
  });

  it("negated mentions count for public", () => {
    for (const s of ["No sign-in needed", "Players play without an account", "Login is not required", "no login, no sign-up", "Guests do not need to log in", "A login-free game", "without signing in"]) {
      expect(accountNeedIn(s), s).toBe("");
    }
  });

  it("explicit needs give accounts, with the record that decided it", () => {
    const cases: Array<[Record<string, Row[]>, string]> = [
      [{ Requirement: [{ Title: "Players sign in to keep their high score" }] }, "requirement"],
      [{ Feature: [{ Key: "f", Title: "Accounts", Description: "Each player has a user account", ScopeVersion: 1 }] }, "feature"],
      [{ Feature: [{ Key: "f", Title: "Admin", ScopeVersion: 1 }], Story: [{ FeatureRef: "feature:f", Title: "Manage", AcceptanceCriteria: ["Roles and permissions per team"], ScopeVersion: 1 }] }, "story"],
      [{ TechDecision: [{ Title: "Sign-in", Choice: "Single sign-on with the company directory", Status: "accepted" }] }, "decision"],
      [{ Clarification: [{ Question: "How do staff get in?", Answer: "With their own login and a password", Status: "answered" }] }, "the answer"],
      [{ Requirement: [{ Title: "Customers see their own orders" }] }, "requirement"],
      [{ Requirement: [{ Title: "Guests play without an account; registered players keep a profile page" }] }, "requirement"],
    ];
    for (const [rows, where] of cases) {
      const d = accessModeOf(project(rows));
      expect(d.mode, JSON.stringify(rows)).toBe("accounts");
      expect(d.reason).toContain(where);
    }
  });

  it("dropped requirements, dropped features and other scope versions are not read", () => {
    const p = project({
      Requirement: [{ Title: "Users log in", Status: "dropped" }],
      Feature: [{ Key: "a", Title: "Login", Status: "dropped", ScopeVersion: 1 }, { Key: "b", Title: "Sign-in", ScopeVersion: 2 }],
    }, { Brief: "A public quiz game, anyone can play." });
    expect(accessModeOf(p).mode).toBe("public");
  });

  it("an existing product keeps its sign-in", () => {
    expect(accessModeOf(project({}, { RepoMode: "existing" })).mode).toBe("accounts");
  });
});

// the template's files as the scaffold renders them (the parts the change reads)
const TEMPLATE: Record<string, string> = {
  "src/app/routes.tsx": 'import { RedirectIfAuthenticated, RequireAuth } from "./guards";\n',
  "src/app/App.tsx": 'import { AuthProvider } from "./AuthProvider";\n',
  "src/features/home/HomePage.tsx": 'import { useAuth } from "@/app/AuthProvider";\n',
  "src/lib/api.ts": "/** What a 401 does: back to the scaffold's /login. The login page must accept only a\n *  same-origin path (\"/x\", never \"//x\" or a URL) as returnTo. Replace with setUnauthorizedHandler. */\nlet onUnauthorized = () => {\n  if (location.pathname.startsWith(\"/login\")) return;\n  location.assign(`/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`);\n};\nexport const x = 1;\n",
  ...Object.fromEntries(LOGIN_FILES.map((f) => [f, "login piece"])),
};

describe("publicAppChanges", () => {
  it("replaces the template's login router, app and start page, drops the 401 redirect and the login pieces", () => {
    const c = publicAppChanges((rel) => TEMPLATE[rel] ?? null);
    expect(Object.keys(c.write).sort()).toEqual(["src/app/App.tsx", "src/app/routes.tsx", "src/features/home/HomePage.tsx", "src/lib/api.ts"]);
    expect(c.write["src/app/routes.tsx"]).toBe(PUBLIC_ROUTES);
    for (const body of Object.values(c.write)) expect(body).not.toMatch(/RequireAuth|AuthProvider|useAuth|location\.assign\(`\/login/);
    expect(c.write["src/lib/api.ts"]).toContain("export const x = 1;");
    expect(c.remove.sort()).toEqual([...LOGIN_FILES].sort());
  });

  it("leaves an app that is public already, or whose router the writers changed, alone", () => {
    const done = publicAppChanges((rel) => (rel === "src/app/routes.tsx" ? PUBLIC_ROUTES : null));
    expect(done).toEqual({ write: {}, remove: [] });
    const changed = publicAppChanges((rel) => (rel === "src/app/routes.tsx" ? "custom router" : TEMPLATE[rel] ?? null));
    expect(changed.write["src/app/routes.tsx"]).toBeUndefined();
    expect(changed.remove).toEqual([]);
  });
});

describe("the planner and the lane brief", () => {
  const signIn: Task = { tag: "auth", kind: "access", title: "Sign-in and roles", hours: 4, description: "", acceptance: [] };
  const ci: Task = { tag: "ci", kind: "pipeline", title: "Build pipeline", hours: 3, description: "", acceptance: [] };

  it("a public product gets no sign-in task; one with accounts keeps it", () => {
    expect(withoutSignInTasks([[ci, signIn]], "public")).toEqual([[ci]]);
    expect(withoutSignInTasks([[ci, { ...signIn, tag: "x", kind: undefined, title: "Login for players" }]], "public")).toEqual([[ci]]);
    expect(withoutSignInTasks([[ci, signIn]], "accounts")).toEqual([[ci, signIn]]);
  });

  it("the lane brief of a public product forbids a login gate", () => {
    const ask = { product: "Ludo Star", label: "Milestone 1: Play", goal: "", tickets: [], built: [], later: [] };
    const terms = { codenames: [], private: [] } as unknown as Parameters<typeof describeWork>[1];
    expect(describeWork({ ...ask, access: "public" }, terms)).toContain(PUBLIC_RULE);
    expect(describeWork({ ...ask, access: "accounts" }, terms)).not.toContain("This product is public");
    expect(PUBLIC_RULE).toContain("This product is public: no sign-in, no sign-up, no accounts; never add a login gate.");
  });
});
