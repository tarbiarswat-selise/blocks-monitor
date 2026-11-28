// Design fidelity: the built app must look like the client-approved screens, and that is checked after every deploy.
//
// Owner, 28.11.2026 (Ludo Star): the approved Figma screens looked good, the built app looked like the template (white
// cards, the template's purple header, browser-default form controls). Causes: the designer never wrote
// design-tokens.json, so the lanes got no tokens; the lane brief told the agents to map tokens "onto the existing
// theme, never replace it wholesale"; and nothing compared the deployed screens with the approved ones. So:
//
//   1. tokens: the designer's design-tokens.json, else what design-master.md says (tokensFromDesignMaster), handed to
//      the lane as .madp/design/design-tokens.json and design-tokens.css (tokensCss);
//   2. the lane brief's fidelity rule (FIDELITY_RULES): the tokens replace the template's defaults, every screen is
//      implemented as drawn, and the lane writes DESIGN_MAP_FILE (which route shows which approved screen);
//   3. after the deploy (designCheck.ts): every mapped screen is rendered at its design size and compared with the
//      approved PNG (compareGrids: colour histogram + luminance layout, on a small grid, simple and robust); a screen
//      below the bar is a failed check of the change (withDesignChecks), so the existing fix-round loop takes it, with
//      the design PNG named in the reason.
//
// Everything here is pure (tested in test/engine/designFidelity.test.ts).
import type { DesignTokens } from "../../../../src/domain/designTokens.ts";
import type { AcceptCheck } from "../../../../src/domain/afterDeploy";
import type { AcceptOutcome } from "./acceptance.ts";

/** The map the lane writes and commits in the web app's repository: which route shows which approved screen. */
export const DESIGN_MAP_FILE = "docs/design/screen-map.json";
/** The app's own token stylesheet the lane creates from the handoff (committed; the app's theme reads it). */
export const APP_TOKENS_FILE = "src/styles/design-tokens.css";
/** A screen scoring below this (0..1) against its approved PNG goes back to a fix round. */
export const FIDELITY_BAR = 0.62;
/** The comparison grid (both images are scaled to it before comparing). */
export const GRID_W = 48;
export const GRID_H = 30;

// ------------------------------------------------------------------ tokens from the design master

const slug = (s: string): string =>
  s.toLowerCase().replace(/[`*_#|>]/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
const keyOf = (label: string, fallback: string): string => {
  const words = slug(label).split("-").filter((w) => w && !/^(?:the|a|an|and|or|of|for|colou?rs?|tokens?|hex|value|is|use|used|css|var)$/.test(w));
  const k = words.slice(-3).join("-");
  return /^[a-z][a-z0-9-]{0,39}$/.test(k) ? k : fallback;
};
const put = (group: Record<string, string>, label: string, fallback: string, value: string, max = 40): void => {
  if (Object.keys(group).length >= max || Object.values(group).includes(value) && !label) return;
  let k = keyOf(label, fallback);
  for (let n = 2; Object.hasOwn(group, k); n++) k = `${keyOf(label, fallback)}-${n}`.slice(0, 40);
  if (!["constructor", "prototype", "__proto__"].includes(k)) group[k] = value;
};

const HEX = /#([0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const PX = /\b(\d{1,3}(?:\.\d+)?)\s*px\b/gi;
const FAMILY = /\b(Inter|Plus Jakarta Sans|DM Sans|Manrope|Outfit|Poppins|Nunito(?: Sans)?|Work Sans|IBM Plex (?:Sans|Serif|Mono)|Source (?:Sans|Serif) (?:3|Pro)|Space Grotesk|Space Mono|Fraunces|Lora|Merriweather|Playfair Display|Rubik|Sora|Figtree|Lexend|Karla|Libre Franklin|Public Sans|Roboto(?: Mono| Slab)?|Open Sans|Lato|Montserrat|Raleway|Urbanist|Archivo|Barlow|JetBrains Mono|Instrument Sans|Geist(?: Mono)?|Onest|Albert Sans|Red Hat (?:Display|Text)|Bricolage Grotesque|Newsreader|EB Garamond|Crimson Pro)\b/;
const SHADOW = /((?:inset\s+)?-?\d+(?:px)?\s+-?\d+(?:px)?\s+\d+(?:px)?(?:\s+-?\d+(?:px)?)?\s+(?:rgba?\([^)]*\)|#[0-9a-f]{6,8})(?:\s*,\s*(?:inset\s+)?-?\d+(?:px)?\s+-?\d+(?:px)?\s+\d+(?:px)?(?:\s+-?\d+(?:px)?)?\s+(?:rgba?\([^)]*\)|#[0-9a-f]{6,8})){0,2})/i;

/** The design tokens design-master.md states (colours with their names, the type family and scale, spacing, radii,
 *  shadows), for a design whose designer wrote no design-tokens.json; null when it names fewer than two colours. The
 *  result is plain data that parseDesignTokens accepts (pure). */
export function tokensFromDesignMaster(md: string): DesignTokens | null {
  const colors: Record<string, string> = {};
  const fontFamily: Record<string, string> = {};
  const fontSize: Record<string, string> = {};
  const spacing: Record<string, string> = {};
  const borderRadius: Record<string, string> = {};
  const boxShadow: Record<string, string> = {};
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.replace(/<!--.*?-->/g, "").trim();
    if (!line) continue;
    // a colour: the words before it name it ("Primary accent: #5B3FD1", "| surface | #FFFFFF |", "--ink: #111")
    for (const m of line.matchAll(HEX)) {
      const hex = m[1]!.length === 3 ? m[1]!.split("").map((c) => c + c).join("") : m[1]!;
      const before = line.slice(0, m.index).split(/[,;(]|#[0-9a-f]{3,6}/i).pop() ?? "";
      const value = `#${hex.toLowerCase()}`;
      if (Object.values(colors).includes(value)) continue;
      put(colors, before, `color-${Object.keys(colors).length + 1}`, value, 32);
    }
    const family = FAMILY.exec(line)?.[1];
    if (family && /font|type|family|heading|body|display|text/i.test(line)) {
      const role = /mono/i.test(family) ? "mono" : /heading|display|title/i.test(line) && Object.hasOwn(fontFamily, "body") ? "heading" : "body";
      if (!Object.hasOwn(fontFamily, role) && !Object.values(fontFamily).includes(family)) fontFamily[role] = family;
    }
    const px = [...line.matchAll(PX)].map((m) => Number(m[1]));
    if (!px.length) continue;
    const label = line.split(/[:|]|\s[-–]\s/)[0] ?? "";
    if (/shadow|elevation/i.test(line)) {
      const s = SHADOW.exec(line)?.[1];
      if (s && Object.keys(boxShadow).length < 8 && !Object.values(boxShadow).includes(s.trim())) put(boxShadow, label, `shadow-${Object.keys(boxShadow).length + 1}`, s.trim(), 8);
    } else if (/radius|radii|rounded|corner/i.test(line)) {
      for (const v of px.filter((v) => v <= 64)) if (!Object.values(borderRadius).includes(`${v}px`)) put(borderRadius, px.length === 1 ? label : "", `radius-${Object.keys(borderRadius).length + 1}`, `${v}px`, 8);
    } else if (/spacing|space|gap|padding|margin|grid|gutter/i.test(line)) {
      for (const v of px.filter((v) => v <= 160)) if (!Object.values(spacing).includes(`${v}px`)) put(spacing, px.length === 1 ? label : "", `space-${Object.keys(spacing).length + 1}`, `${v}px`, 16);
    } else if (/font|type|text|heading|title|display|body|caption|label|h[1-6]\b/i.test(line)) {
      const size = px.find((v) => v >= 10 && v <= 96);
      if (size && !Object.values(fontSize).includes(`${size}px`)) put(fontSize, label, `size-${Object.keys(fontSize).length + 1}`, `${size}px`, 16);
    }
  }
  if (Object.keys(colors).length < 2) return null;
  return {
    version: 1, colors, fontFamily, fontSize, spacing, borderRadius,
    ...(Object.keys(boxShadow).length ? { boxShadow } : {}),
  };
}

/** The tokens as CSS custom properties (one :root block), for the app's own token stylesheet (pure). */
export function tokensCss(t: DesignTokens): string {
  const groups: Array<[string, Record<string, string> | undefined]> = [
    ["color", t.colors], ["font", t.fontFamily], ["text", t.fontSize], ["space", t.spacing], ["radius", t.borderRadius], ["shadow", t.boxShadow], ["weight", t.fontWeight],
  ];
  const lines = ["/* The approved design's tokens (MADP design handoff). The app's theme uses these; never the template's defaults. */", ":root {"];
  for (const [prefix, values] of groups) {
    for (const [k, v] of Object.entries(values ?? {})) {
      const value = prefix === "font" ? `"${v}", ui-sans-serif, system-ui, sans-serif` : v;
      lines.push(`  --${prefix}-${k}: ${value};`);
    }
  }
  lines.push("}", "");
  return lines.join("\n");
}

// ------------------------------------------------------------------ the lane's rule

/** The fidelity rule of the lane brief (the "Design" section names it after the handoff's files). */
export function fidelityRules(o: { tokens: boolean; screens: number }): string[] {
  return [
    "",
    "Design fidelity (mandatory; checked on the deployed app after every deploy):",
    ...(o.tokens
      ? [`- Tokens: create or update ${APP_TOKENS_FILE} from .madp/design/design-tokens.css (copy its values; the file is the app's own, committed), import it once at the app's entry, and point the app's theme at it (Tailwind theme / CSS variables / component library theme): primary and accent colours, page and surface backgrounds, text colours, font family, type scale, spacing, radii and shadows. The approved tokens REPLACE the template's defaults; where a template value has no token, take it from the screen PNGs.`]
      : ["- Tokens: there is no token file; read the colours, type, spacing, radii and shadows from design-master.md and the screen PNGs and put them in the app's theme, replacing the template's defaults."]),
    "- Never fall back to template defaults where the approved screens show something else: no default header bar colour, plain white cards on grey, unstyled browser form controls (inputs, selects, checkboxes, buttons) or generic placeholder layouts. Style every control as drawn (height, radius, border, fill, focus ring, label placement).",
    `- Implement every approved screen faithfully (${o.screens ? `${o.screens} screen${o.screens === 1 ? "" : "s"}` : "each screen"}): the same regions and proportions (split panels, side or top navigation, hero areas), the same hierarchy and type sizes, the same colours on the same surfaces, the same imagery or illustration placement, the same copy where it is product copy. Open the PNG before you write a screen and compare your result with it before you finish.`,
    `- Write and commit ${DESIGN_MAP_FILE} in the web app's repository: {"version": 1, "screens": [{"file": "screen-1.png", "name": "<the screen's name>", "route": "/path" (the app path that shows it, null when no route shows it), "signIn": true|false (the route needs a signed-in user), "reason": "" (why route is null), "steps": [] (only for a screen that shows a state a person reaches by acting on the route: a sheet, dialog or menu opened, a filled form or an error after typing; the actions in order, at most ${MAX_SCREEN_STEPS}, e.g. [{"do": "click", "role": "button", "name": "Add a place"}, {"do": "fill", "label": "Place name", "value": "Nonna Rosa"}, {"do": "press", "key": "Enter"}]; "do" is click, fill, press, hover or wait ("ms" up to 3000), each element found by "role" + "name", "label", "placeholder", "text" or "testId")}]}, one entry per approved screen. After the deploy MADP opens every route at the screen's design size, does its steps, and compares the page with the approved PNG; a screen below the bar comes back as a fix task.`,
  ];
}

// ------------------------------------------------------------------ the map the lane writes

export interface MappedScreen {
  file: string;
  name: string;
  route: string | null;
  signIn: boolean;
  reason: string;
  /** What a person does on the route before the screen shows (a sheet, dialog or menu opened, an error after typing):
   *  the check does the same before it takes the picture. */
  steps?: ScreenStep[];
}

/** One action on the page before the picture: an element found by its role and accessible name, its label, its
 *  placeholder, its visible text or its test id; a key press; or a short wait. */
export interface ScreenStep {
  do: "click" | "fill" | "press" | "hover" | "wait";
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  text?: string;
  testId?: string;
  value?: string;
  key?: string;
  ms?: number;
}

export const MAX_SCREEN_STEPS = 10;
const STEP_ROLES = new Set(["button", "link", "textbox", "searchbox", "tab", "menuitem", "menuitemradio", "menuitemcheckbox", "checkbox", "radio", "combobox", "option", "switch", "listitem", "row", "cell", "heading", "img", "slider", "spinbutton", "treeitem"]);
const stepText = (v: unknown, max = 120): string | undefined => (typeof v === "string" && v.trim() && !/[\u0000-\u001f]/.test(v) ? v.trim().slice(0, max) : undefined);

/** A screen's steps from the map; null when one is not usable (the whole entry then counts as not mapped) (pure). */
export function parseScreenSteps(raw: unknown): ScreenStep[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_SCREEN_STEPS) return null;
  const out: ScreenStep[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") return null;
    const x = r as Record<string, unknown>;
    const what = x.do;
    if (what === "wait") {
      const ms = typeof x.ms === "number" && Number.isFinite(x.ms) ? Math.round(x.ms) : NaN;
      if (!(ms > 0 && ms <= 3000)) return null;
      out.push({ do: "wait", ms });
      continue;
    }
    if (what !== "click" && what !== "fill" && what !== "press" && what !== "hover") return null;
    const role = stepText(x.role, 40)?.toLowerCase();
    if (role && !STEP_ROLES.has(role)) return null;
    const target: ScreenStep = { do: what };
    if (role) { target.role = role; const n = stepText(x.name); if (n) target.name = n; }
    else {
      const label = stepText(x.label), placeholder = stepText(x.placeholder), text = stepText(x.text), testId = stepText(x.testId, 80);
      if (label) target.label = label;
      else if (placeholder) target.placeholder = placeholder;
      else if (text) target.text = text;
      else if (testId) target.testId = testId;
    }
    const hasTarget = Boolean(target.role || target.label || target.placeholder || target.text || target.testId);
    if (what === "press") {
      const key = stepText(x.key, 30);
      if (!key || !/^[A-Za-z0-9+]+$/.test(key)) return null;
      target.key = key;
    } else if (!hasTarget) return null;
    if (what === "fill") {
      if (typeof x.value !== "string" || x.value.length > 200 || /[\u0000-\u001f]/.test(x.value)) return null;
      target.value = x.value;
    }
    out.push(target);
  }
  return out;
}

/** A step as people read it (pure). */
export function stepLine(s: ScreenStep): string {
  if (s.do === "wait") return `wait ${s.ms} ms`;
  const t = s.role ? `${s.role}${s.name ? ` "${s.name}"` : ""}` : s.label ? `field labelled "${s.label}"` : s.placeholder ? `field "${s.placeholder}"` : s.text ? `"${s.text}"` : s.testId ? `test id ${s.testId}` : "the page";
  return s.do === "fill" ? `type "${s.value}" into ${t}` : s.do === "press" ? `press ${s.key}${s.role || s.label || s.placeholder || s.text || s.testId ? ` on ${t}` : ""}` : `${s.do} ${t}`;
}

/** The lane's screen map (DESIGN_MAP_FILE); null when it is not a usable map. A route is an app path ("/x?y=1"), never
 *  a full address or anything that leaves the app (pure). */
export function parseDesignMap(text: string | null): MappedScreen[] | null {
  if (!text) return null;
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return null;
  }
  const screens = (data as { screens?: unknown })?.screens;
  if (!Array.isArray(screens)) return null;
  const out: MappedScreen[] = [];
  for (const s of screens.slice(0, 200)) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const file = typeof r.file === "string" ? r.file.trim() : "";
    if (!/^[\w.-]+\.png$/i.test(file)) continue;
    const route = typeof r.route === "string" && /^\/(?!\/)[^\s\\]*$/.test(r.route.trim()) ? r.route.trim() : null;
    const steps = parseScreenSteps(r.steps);
    const reason = typeof r.reason === "string" ? r.reason.slice(0, 200) : "";
    if (steps === null) {
      out.push({ file, name: typeof r.name === "string" ? r.name.slice(0, 120) : "", route: null, signIn: r.signIn === true, reason: `its steps in ${DESIGN_MAP_FILE} are not usable (at most ${MAX_SCREEN_STEPS}: click, fill, press, hover or wait, each with a role and name, label, placeholder, text or test id)` });
      continue;
    }
    out.push({ file, name: typeof r.name === "string" ? r.name.slice(0, 120) : "", route, signIn: r.signIn === true, reason, ...(steps.length ? { steps } : {}) });
  }
  return out;
}

// ------------------------------------------------------------------ comparing a deployed screen with its design

/** RGBA pixels of an image scaled to GRID_W x GRID_H (canvas getImageData order). */
export type Grid = ArrayLike<number>;

const lum = (g: Grid, i: number): number => 0.2126 * g[i]! + 0.7152 * g[i + 1]! + 0.0722 * g[i + 2]!;

/** Colour similarity: the intersection of two 4x4x4-bin colour histograms (0..1, 1 = the same palette in the same
 *  amounts) (pure). */
export function colourSimilarity(a: Grid, b: Grid): number {
  const bins = (g: Grid): Float64Array => {
    const h = new Float64Array(64);
    const n = Math.floor(g.length / 4);
    for (let i = 0; i < n * 4; i += 4) h[((g[i]! >> 6) << 4) | ((g[i + 1]! >> 6) << 2) | (g[i + 2]! >> 6)]! += 1 / n;
    return h;
  };
  const ha = bins(a);
  const hb = bins(b);
  let s = 0;
  for (let i = 0; i < 64; i++) s += Math.min(ha[i]!, hb[i]!);
  return Math.max(0, Math.min(1, s));
}

/** Layout similarity: where the light and dark areas are (luminance per grid cell), as the correlation of the two
 *  grids mapped to 0..1; two flat images count as alike when their brightness is alike (pure). */
export function layoutSimilarity(a: Grid, b: Grid): number {
  const n = Math.min(a.length, b.length) / 4;
  if (!n) return 0;
  const la: number[] = [];
  const lb: number[] = [];
  for (let i = 0; i < n * 4; i += 4) {
    la.push(lum(a, i));
    lb.push(lum(b, i));
  }
  const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
  const ma = mean(la);
  const mb = mean(lb);
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < la.length; i++) {
    cov += (la[i]! - ma) * (lb[i]! - mb);
    va += (la[i]! - ma) ** 2;
    vb += (lb[i]! - mb) ** 2;
  }
  // a nearly flat image has no layout to correlate: compare brightness instead
  if (va / la.length < 4 || vb / lb.length < 4) return Math.max(0, 1 - Math.abs(ma - mb) / 128);
  const r = cov / Math.sqrt(va * vb);
  // brightness that differs a lot (a dark design built light) lowers the score too
  const brightness = Math.max(0, 1 - Math.abs(ma - mb) / 160);
  return Math.max(0, Math.min(1, ((r + 1) / 2) * 0.75 + brightness * 0.25));
}

export interface Similarity {
  colour: number;
  layout: number;
  /** 0..1: 45 % colour, 55 % layout. */
  score: number;
}

/** How close a deployed screen is to its approved design (both GRID_W x GRID_H RGBA grids; pure). */
export function compareGrids(design: Grid, built: Grid): Similarity {
  const colour = colourSimilarity(design, built);
  const layout = layoutSimilarity(design, built);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { colour: round(colour), layout: round(layout), score: round(colour * 0.45 + layout * 0.55) };
}

/** The bar a deploy's screens are held to (MF_ENGINE_DESIGN_FIDELITY_BAR, 0.3-0.95, else FIDELITY_BAR). */
export function fidelityBar(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.MF_ENGINE_DESIGN_FIDELITY_BAR);
  return Number.isFinite(v) && v >= 0.3 && v <= 0.95 ? v : FIDELITY_BAR;
}

// ------------------------------------------------------------------ the outcome, as the change's checks

export interface ScreenResult {
  file: string;
  name: string;
  route: string | null;
  /** ok: at the bar; below: under it; skipped: not checked (needs sign-in, no route, with the lane's reason); error:
   *  the page could not be rendered. */
  status: "ok" | "below" | "skipped" | "error";
  similarity?: Similarity;
  note: string;
}

export interface DesignOutcome {
  /** The web app's repo key (where the map is). */
  repo: string;
  bar: number;
  screens: ScreenResult[];
  /** The check as a whole: failed (no map: the lane did not follow the rule) or not-judged (no browser, no address). */
  problem?: { verdict: "failed" | "not-judged"; reason: string };
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** The design check's results as the change's checks (file "" so they are never run as live test files) (pure). */
export function designChecks(d: DesignOutcome): AcceptCheck[] {
  const why = "design fidelity: the deployed screen against the client-approved design";
  if (d.problem) return [{ repo: d.repo, file: "", verdict: d.problem.verdict, reason: d.problem.reason, why, limit: "" }];
  return d.screens
    .filter((s) => s.status === "below" || s.status === "error")
    .map((s) => ({
      repo: d.repo, file: "", verdict: s.status === "below" ? ("failed" as const) : ("not-judged" as const),
      reason: s.status === "below"
        ? `Screen "${s.name || s.file}" at ${s.route} looks ${pct(s.similarity?.score ?? 0)} like the approved design (bar ${pct(d.bar)}; colour ${pct(s.similarity?.colour ?? 0)}, layout ${pct(s.similarity?.layout ?? 0)}). Open .madp/design/${s.file} and rebuild the screen to match it: its layout, colours, type and components, using the design tokens.`
        : `Screen "${s.name || s.file}" at ${s.route} could not be rendered for the design check (${s.note}).`,
      why, limit: "",
      screen: {
        name: s.name || s.file, file: s.file, route: s.route ?? "", bar: d.bar,
        ...(s.similarity ? { score: s.similarity.score, colour: s.similarity.colour, layout: s.similarity.layout } : {}),
      },
    }));
}

/** The design check's line for the tickets and the job (pure). */
export function designLine(d: DesignOutcome): string {
  if (d.problem) return `Design check: ${d.problem.reason}`;
  const judged = d.screens.filter((s) => s.status === "ok" || s.status === "below");
  const below = judged.filter((s) => s.status === "below");
  const skipped = d.screens.filter((s) => s.status === "skipped").length;
  const tail = skipped ? ` ${skipped} not checked (sign-in or no route).` : "";
  if (!judged.length) return `Design check: no screen could be compared with the approved design.${tail}`;
  return below.length
    ? `Design check: ${below.length} of ${judged.length} screens are below the approved design (${below.map((s) => s.name || s.file).slice(0, 4).join(", ")}${below.length > 4 ? ", …" : ""}); they go to a fix round.${tail}`
    : `Design check: all ${judged.length} checked screens match the approved design.${tail}`;
}

/** The change's checks with the design check's results added: a screen below the bar (or a missing map) is a failed
 *  check, so the fix-round loop takes it; a check that could not run is not judged, never a pass (pure). */
export function withDesignChecks(a: AcceptOutcome, d: DesignOutcome | null): AcceptOutcome {
  if (!d) return a;
  const checks = designChecks(d);
  const failed = checks.filter((c) => c.verdict === "failed").length;
  const notJudged = checks.filter((c) => c.verdict === "not-judged").length;
  const judged = d.problem ? 1 : d.screens.filter((s) => s.status === "ok" || s.status === "below").length + notJudged;
  if (!judged && !checks.length) return a;
  const status: AcceptOutcome["status"] =
    a.status === "failed" || failed ? "failed"
    : a.status === "not-run" ? "not-run"
    : a.status === "not-judged" || notJudged ? "not-judged"
    : "ok";
  return {
    ...a,
    status,
    line: [a.line, designLine(d)].filter(Boolean).join(" "),
    repos: a.repos.includes(d.repo) ? a.repos : [...a.repos, d.repo],
    failed: a.failed + failed,
    files: a.files + judged,
    notJudged: a.notJudged + notJudged,
    unjudged: a.unjudged || (notJudged ? "setup" : ""),
    checks: [...a.checks, ...checks],
  };
}
