import { describe, expect, it } from "vitest";
import { parseDesignTokens } from "../../src/domain/designTokens";
import { GRID_H, GRID_W, compareGrids, designChecks, fidelityBar, fidelityRules, parseDesignMap, tokensCss, tokensFromDesignMaster, withDesignChecks, type DesignOutcome } from "../../server/local/engine/official/designFidelity";
import { NO_CHECKS } from "../../server/local/engine/official/acceptance";
import { pngSize } from "../../server/local/engine/official/designCheck";
import { polishAgain } from "../../server/local/engine/kinds/scope/designReview";
import { designBlock, type DesignHandoff } from "../../server/local/engine/official/handoff";

const MASTER = `# Design master
## Tokens
| Token | Value |
|---|---|
| Primary | #5B3FD1 |
| Surface | #FFFFFF |
| Canvas background | #F6F4EF |
| Text | #1C1B22 |
- Font family: Plus Jakarta Sans for headings and body
- Display title: 32px / 600
- Body text: 15px
- Caption: 12px
- Spacing scale: 4px, 8px, 16px, 24px, 32px
- Radius: controls 10px, cards 16px
- Card shadow: 0 1px 2px rgba(16, 24, 40, 0.06)
`;

/** A grid filled by f(x, y) -> [r, g, b]. */
const grid = (f: (x: number, y: number) => [number, number, number]): number[] => {
  const out: number[] = [];
  for (let y = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++) out.push(...f(x, y), 255);
  return out;
};

describe("design tokens from the approved design", () => {
  it("reads colours, family, type scale, spacing, radii and shadows from design-master.md, valid for the handoff", () => {
    const t = tokensFromDesignMaster(MASTER)!;
    expect(Object.values(t.colors)).toEqual(["#5b3fd1", "#ffffff", "#f6f4ef", "#1c1b22"]);
    expect(t.colors.primary).toBe("#5b3fd1");
    expect(t.fontFamily.body).toBe("Plus Jakarta Sans");
    expect(Object.values(t.fontSize)).toEqual(["32px", "15px", "12px"]);
    expect(Object.values(t.spacing)).toEqual(["4px", "8px", "16px", "24px", "32px"]);
    expect(Object.values(t.borderRadius)).toEqual(["10px", "16px"]);
    expect(Object.values(t.boxShadow ?? {})).toEqual(["0 1px 2px rgba(16, 24, 40, 0.06)"]);
    expect(parseDesignTokens(t)).toEqual(t);
    const css = tokensCss(t);
    expect(css).toContain("--color-primary: #5b3fd1;");
    expect(css).toContain('--font-body: "Plus Jakarta Sans"');
    expect(css).toContain("--shadow-");
  });

  it("answers null for a master that names no palette", () => {
    expect(tokensFromDesignMaster("# Screens and tokens")).toBeNull();
  });

  it("accepts optional shadows and weights, and refuses executable-looking values", () => {
    const base = { version: 1, colors: { primary: "#123456" }, fontFamily: { body: "Inter" }, fontSize: { body: "1rem" }, spacing: { s: "8px" }, borderRadius: { s: "4px" } };
    expect(parseDesignTokens({ ...base, boxShadow: { card: "0 1px 2px rgba(0,0,0,0.1)" }, fontWeight: { strong: "600" } })).toMatchObject({ fontWeight: { strong: "600" } });
    expect(parseDesignTokens({ ...base, boxShadow: { card: "url(javascript:x)" } })).toBeNull();
    expect(parseDesignTokens({ ...base, fontWeight: { strong: "bold" } })).toBeNull();
  });
});

describe("the lane's fidelity rule", () => {
  it("demands the tokens replace template defaults, faithful screens and the screen map", () => {
    const d: DesignHandoff = { provider: "figma-design", revision: "r1", approvedAt: null, entry: "handoff.json", screens: [{ name: "Home", nodeId: "1:2", requirementKeys: [], file: "screen-1.png" }], tokens: true, prototype: false, files: {} };
    const md = designBlock(d);
    expect(md).toContain(".madp/design/design-tokens.css");
    expect(md).toContain("REPLACE the template's defaults");
    expect(md).toContain("docs/design/screen-map.json");
    expect(md).not.toContain("never replace it wholesale");
    expect(fidelityRules({ tokens: false, screens: 2 }).join("\n")).toContain("there is no token file");
  });

  it("reads the lane's screen map and keeps only app paths", () => {
    const map = parseDesignMap(JSON.stringify({ version: 1, screens: [
      { file: "screen-1.png", name: "Home", route: "/", signIn: false },
      { file: "screen-2.png", route: "https://evil.example/x", signIn: false },
      { file: "../x.png", route: "/x" },
      { file: "screen-3.png", route: null, reason: "hosted login" },
    ] }))!;
    expect(map.map((m) => [m.file, m.route])).toEqual([["screen-1.png", "/"], ["screen-2.png", null], ["screen-3.png", null]]);
    expect(map[2]!.reason).toBe("hosted login");
    expect(parseDesignMap("not json")).toBeNull();
    expect(parseDesignMap(null)).toBeNull();
  });
});

describe("comparing a deployed screen with its approved design", () => {
  // the design: a white form on the left, a dark purple panel on the right (Ludo Star's sign-in)
  const design = grid((x) => (x < GRID_W / 2 ? [252, 251, 248] : [88, 52, 160]));
  it("scores the same screen at the top and a template look well below the bar", () => {
    expect(compareGrids(design, design).score).toBeGreaterThan(0.95);
    // nearly the same: small shifts in shade
    const close = grid((x) => (x < GRID_W / 2 + 1 ? [248, 248, 246] : [92, 56, 166]));
    expect(compareGrids(design, close).score).toBeGreaterThan(fidelityBar({}));
    // the template: a light page, a white card in the middle, a thin coloured top bar
    const template = grid((x, y) => (y < 2 ? [255, 255, 255] : x > 8 && x < 32 && y > 6 && y < 26 ? [255, 255, 255] : [246, 244, 239]));
    expect(compareGrids(design, template).score).toBeLessThan(fidelityBar({}));
  });

  it("takes the bar from the environment only within sane limits", () => {
    expect(fidelityBar({ MF_ENGINE_DESIGN_FIDELITY_BAR: "0.7" })).toBe(0.7);
    expect(fidelityBar({ MF_ENGINE_DESIGN_FIDELITY_BAR: "2" })).toBe(fidelityBar({}));
  });

  it("reads a PNG's size from its header", () => {
    const png = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(png, 0);
    png.writeUInt32BE(1440, 16);
    png.writeUInt32BE(900, 20);
    expect(pngSize(png)).toEqual({ width: 1440, height: 900 });
    expect(pngSize(Buffer.from("nope"))).toBeNull();
  });
});

describe("the design check as the change's checks", () => {
  const out: DesignOutcome = { repo: "app", bar: 0.62, screens: [
    { file: "screen-1.png", name: "Sign in", route: "/", status: "below", similarity: { colour: 0.3, layout: 0.4, score: 0.35 }, note: "" },
    { file: "screen-2.png", name: "Home", route: "/home", status: "ok", similarity: { colour: 0.9, layout: 0.9, score: 0.9 }, note: "" },
    { file: "screen-3.png", name: "Profile", route: "/me", status: "skipped", note: "needs a signed-in user" },
  ] };

  it("turns a screen below the bar into a failed check a fix round takes, naming the design PNG, never a live test file", () => {
    const checks = designChecks(out);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ repo: "app", file: "", verdict: "failed" });
    expect(checks[0]!.reason).toContain(".madp/design/screen-1.png");
    const a = withDesignChecks(NO_CHECKS, out);
    expect(a.status).toBe("failed");
    expect(a.failed).toBe(1);
    expect(a.files).toBe(2);
    expect(a.line).toContain("1 of 2 screens are below the approved design");
    expect(a.line).toContain("1 not checked");
  });

  it("passes when every checked screen is at the bar, and leaves a product without a design as it was", () => {
    const ok = withDesignChecks(NO_CHECKS, { ...out, screens: out.screens.filter((s) => s.status !== "below") });
    expect(ok.status).toBe("ok");
    expect(ok.failed).toBe(0);
    expect(withDesignChecks(NO_CHECKS, null)).toBe(NO_CHECKS);
  });

  it("fails a build with no screen map, and never passes a check that could not run", () => {
    expect(withDesignChecks(NO_CHECKS, { repo: "app", bar: 0.62, screens: [], problem: { verdict: "failed", reason: "no map" } }).status).toBe("failed");
    const nj = withDesignChecks(NO_CHECKS, { repo: "app", bar: 0.62, screens: [], problem: { verdict: "not-judged", reason: "no browser" } });
    expect(nj.status).toBe("not-judged");
    expect(nj.unjudged).toBe("setup");
  });

  it("keeps the change's own failed checks failed", () => {
    const failed = { ...NO_CHECKS, status: "failed" as const, failed: 2, files: 3, line: "2 of 3 failed." };
    const a = withDesignChecks(failed, { ...out, screens: [out.screens[1]!] });
    expect(a.status).toBe("failed");
    expect(a.failed).toBe(2);
  });
});

describe("more polish rounds while many screens are below the bar", () => {
  it("polishes within the rounds, then on only while it helps and many screens are below", () => {
    expect(polishAgain({ round: 2, max: 2, below: 1, total: 18, belowBefore: 2 })).toBe(true);
    // Ludo Star: 8 of 18 below after 2 rounds, fewer than before: a third round
    expect(polishAgain({ round: 3, max: 2, below: 8, total: 18, belowBefore: 11 })).toBe(true);
    expect(polishAgain({ round: 3, max: 2, below: 8, total: 18, belowBefore: 8 })).toBe(false);
    expect(polishAgain({ round: 3, max: 2, below: 2, total: 18, belowBefore: 5 })).toBe(false);
    expect(polishAgain({ round: 5, max: 2, below: 9, total: 18, belowBefore: 12 })).toBe(false);
  });
});

describe("screens a person reaches by acting (screen-map steps)", () => {
  it("keeps usable steps on a screen's entry", () => {
    const map = parseDesignMap(JSON.stringify({ version: 1, screens: [{ file: "screen-8.png", name: "Add a place", route: "/", signIn: false, reason: "", steps: [
      { do: "click", role: "button", name: "Add a place" },
      { do: "fill", label: "Place name", value: "Nonna Rosa" },
      { do: "press", key: "Enter" },
      { do: "wait", ms: 300 },
    ] }] }));
    expect(map?.[0]?.route).toBe("/");
    expect(map?.[0]?.steps).toEqual([
      { do: "click", role: "button", name: "Add a place" },
      { do: "fill", label: "Place name", value: "Nonna Rosa" },
      { do: "press", key: "Enter" },
      { do: "wait", ms: 300 },
    ]);
  });
  it("a screen without steps has none", () => {
    expect(parseDesignMap(JSON.stringify({ screens: [{ file: "screen-1.png", route: "/" }] }))?.[0]?.steps).toBeUndefined();
  });
  it.each([
    [{ do: "eval", text: "x" }],
    [{ do: "click" }],
    [{ do: "click", role: "script", name: "x" }],
    [{ do: "fill", label: "Name" }],
    [{ do: "press", key: "Enter; rm" }],
    [{ do: "wait", ms: 60_000 }],
    Array.from({ length: 11 }, () => ({ do: "wait", ms: 10 })),
  ])("an unusable step leaves the screen unmapped, with the reason (%#)", (...steps) => {
    const m = parseDesignMap(JSON.stringify({ screens: [{ file: "screen-2.png", route: "/", steps }] }))?.[0];
    expect(m?.route).toBeNull();
    expect(m?.reason).toMatch(/steps .* not usable/);
  });
  it("the lane's rule explains the steps", () => {
    expect(fidelityRules({ tokens: true, screens: 3 }).join("\n")).toMatch(/"steps"/);
  });
});
