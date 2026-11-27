// The account menu at the top right: the button shows my platform role under my name (Super admin), and the menu's head
// keeps the same role as a chip beside the name and e-mail. There is no workspace switcher: every person has one space.
// The keyboard moves within a column with Up / Down and between the columns with Left / Right.
//   npx vitest run --config test/workspace/vitest.config.ts test/workspace/accountMenu.test.tsx
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { setCulture } from "../../src/i18n";
import { accountRoleLine } from "../../src/components/roles/permissionText";
import { AccountHeader, AccountRoleLine, menuKeyTarget, type MenuSpot } from "../../src/ui/Shell";

describe("the account button", () => {
  it("shows my role under the name, whole in its title when it is cut short", () => {
    const html = renderToStaticMarkup(<AccountRoleLine role="Workspace admin" loading={false} />);
    expect(html).toContain(">Workspace admin<");
    expect(html).toContain('title="Workspace admin"');
    expect(html).toContain("truncate");
  });

  it("holds a placeholder while the workspaces load, and nothing without a workspace", () => {
    expect(renderToStaticMarkup(<AccountRoleLine role={null} loading />)).toContain("Loading your role");
    expect(renderToStaticMarkup(<AccountRoleLine role={null} loading={false} />)).toBe("");
  });
});

describe("the account's role line", () => {
  afterEach(() => setCulture("en"));
  const customRoles = [
    { key: "reviewer", name: "Reviewer", isBuiltIn: false },
    { key: "owner", name: "Not the built-in", isBuiltIn: true },
  ];
  const line = (o: { isSuperAdmin?: boolean; ready?: boolean; roleKey: string | null }) =>
    accountRoleLine({ isSuperAdmin: false, ready: true, customRoles, ...o });

  it("names a built-in workspace role as the team and roles screens do", () => {
    expect(line({ roleKey: "owner" })).toBe("Workspace admin");
    expect(line({ roleKey: "member" })).toBe("Member");
    expect(line({ roleKey: "viewer" })).toBe("Viewer");
  });

  it("names a custom role by its own name, and plainly while its definition is not there", () => {
    expect(line({ roleKey: "reviewer" })).toBe("Reviewer");
    expect(line({ roleKey: "gone" })).toBe("Custom role");
    expect(accountRoleLine({ isSuperAdmin: false, ready: true, roleKey: "reviewer", customRoles: [{ key: "reviewer", name: "  ", isBuiltIn: false }] })).toBe("Custom role");
  });

  it("says Super admin for a platform super admin, whatever the workspace role and before the workspaces load", () => {
    expect(line({ isSuperAdmin: true, roleKey: "member" })).toBe("Super admin");
    expect(line({ isSuperAdmin: true, roleKey: null })).toBe("Super admin");
    expect(line({ isSuperAdmin: true, ready: false, roleKey: null })).toBe("Super admin");
  });

  it("is empty until the workspaces have loaded, and without an open workspace", () => {
    expect(line({ ready: false, roleKey: "owner" })).toBeNull();
    expect(line({ roleKey: null })).toBeNull();
  });

  it("speaks German (Switzerland); a custom role keeps its own name", () => {
    setCulture("de-CH");
    expect(line({ roleKey: "owner" })).toBe("Workspace-Admin");
    expect(line({ roleKey: "member" })).toBe("Mitglied");
    expect(line({ roleKey: "viewer" })).toBe("Betrachter");
    expect(line({ roleKey: "gone" })).toBe("Eigene Rolle");
    expect(line({ roleKey: "reviewer" })).toBe("Reviewer");
    expect(line({ isSuperAdmin: true, roleKey: "owner" })).toBe("Super-Admin");
    expect(renderToStaticMarkup(<AccountRoleLine role={null} loading />)).toContain("Ihre Rolle wird geladen");
  });
});

describe("the account menu's head", () => {
  it("names the person with their e-mail and keeps the role as a chip", () => {
    const html = renderToStaticMarkup(<AccountHeader name="Ada Lovelace" initials="AL" email="ada@example.com" role="Super admin" />);
    expect(html).toContain(">Ada Lovelace<");
    expect(html).toContain(">ada@example.com<");
    expect(html).toContain(">Super admin<");
    expect(html).toContain("rounded-full");
  });

  it("has no chip before the role is known", () => {
    const html = renderToStaticMarkup(<AccountHeader name="Ada Lovelace" initials="AL" email={null} role={null} />);
    expect(html).not.toContain("Super admin");
    expect(html).not.toContain("@");
  });
});

describe("the account menu's keyboard", () => {
  // left column: Settings, Change password, Export, Theme, Sign out (0-4); right column: three workspaces, the second
  // open, then Create workspace (5-8)
  const two: MenuSpot[] = [
    ...Array.from({ length: 5 }, () => ({ column: 0 })),
    { column: 1 }, { column: 1, checked: true }, { column: 1 }, { column: 1 },
  ];

  it("Up and Down stay in the focused row's column and wrap at its ends; Home and End jump within it", () => {
    expect(menuKeyTarget("ArrowDown", two, 1)).toBe(2);
    expect(menuKeyTarget("ArrowDown", two, 4)).toBe(0);
    expect(menuKeyTarget("ArrowUp", two, 0)).toBe(4);
    expect(menuKeyTarget("ArrowDown", two, 8)).toBe(5);
    expect(menuKeyTarget("ArrowUp", two, 5)).toBe(8);
    expect(menuKeyTarget("Home", two, 7)).toBe(5);
    expect(menuKeyTarget("End", two, 1)).toBe(4);
  });

  it("Right goes to the open workspace, Left back to the row last focused on the left (else its first)", () => {
    expect(menuKeyTarget("ArrowRight", two, 2)).toBe(6);
    expect(menuKeyTarget("ArrowLeft", two, 7)).toBe(0);
    expect(menuKeyTarget("ArrowLeft", two, 7, new Map([[0, 3]]))).toBe(3);
    expect(menuKeyTarget("ArrowRight", two, 0, new Map([[1, 8]]))).toBe(8);
    // nowhere further to go
    expect(menuKeyTarget("ArrowRight", two, 6)).toBe(-1);
    expect(menuKeyTarget("ArrowLeft", two, 1)).toBe(-1);
  });

  it("a one-column menu keeps Up / Down over every row and leaves Left / Right alone", () => {
    const one: MenuSpot[] = Array.from({ length: 4 }, () => ({ column: -1 }));
    expect(menuKeyTarget("ArrowDown", one, -1)).toBe(0);
    expect(menuKeyTarget("ArrowUp", one, -1)).toBe(3);
    expect(menuKeyTarget("ArrowDown", one, 3)).toBe(0);
    expect(menuKeyTarget("ArrowLeft", one, 1)).toBe(-1);
    expect(menuKeyTarget("ArrowRight", one, 1)).toBe(-1);
    expect(menuKeyTarget("Enter", one, 1)).toBe(-1);
  });
});
