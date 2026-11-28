// The design check after a deploy (designFidelity.ts explains why): every approved screen the lane mapped to a route
// (DESIGN_MAP_FILE in the web app's repository) is opened on the deployed app at the screen's design size with a
// headless Chromium (Playwright, as the engine's own browser checks use), and the screenshot is compared with the
// approved PNG on a small grid in the same browser (canvas scaling, so no image library is needed). Screens that need a
// signed-in user, or that the lane mapped to no route with a reason, are listed as not checked.
//
// Only a product with an approved native Figma design is checked; anything else answers null (nothing to add). Never
// throws: a browser that cannot start, or a deploy with no address, is "not judged", never a pass.
import fs from "node:fs";
import path from "node:path";
import type { JobRun } from "../run.ts";
import type { OfficialApp } from "./app.ts";
import { approvedDesign, type DesignHandoff } from "./handoff.ts";
import { DESIGN_MAP_FILE, GRID_H, GRID_W, compareGrids, fidelityBar, parseDesignMap, stepLine, type DesignOutcome, type MappedScreen, type ScreenResult, type ScreenStep } from "./designFidelity.ts";

const MAX_SCREENS = 24;
const PAGE_MS = 30_000;

/** The PNG's size from its header (width, height), or null (pure). */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24 || Buffer.from(png.subarray(0, 8)).toString("hex") !== "89504e470d0a1a0a") return null;
  const b = Buffer.from(png.subarray(16, 24));
  const width = b.readUInt32BE(0);
  const height = b.readUInt32BE(4);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The repo (key and path) whose working tree has the lane's screen map, and the map; null when no repo has one. */
function findMap(app: Pick<OfficialApp, "repos">): { key: string; map: MappedScreen[] | null } | null {
  for (const [key, dir] of Object.entries(app.repos)) {
    const file = path.join(dir, ...DESIGN_MAP_FILE.split("/"));
    if (fs.existsSync(file)) return { key, map: parseDesignMap(fs.readFileSync(file, "utf8")) };
  }
  return null;
}

/** The web app's repo key, for a check that has no map to say where it is. */
const webKey = (app: Pick<OfficialApp, "repos">): string => {
  const keys = Object.keys(app.repos);
  return keys.find((k) => /web|app|ui|front/i.test(k)) ?? keys[0] ?? "app";
};

type Browser = { newPage(o: { viewport: { width: number; height: number } }): Promise<Page>; close(): Promise<void> };
type Locator = {
  first(): Locator;
  click(o: { timeout: number }): Promise<void>;
  fill(value: string, o: { timeout: number }): Promise<void>;
  hover(o: { timeout: number }): Promise<void>;
  press(key: string, o: { timeout: number }): Promise<void>;
};
type Page = {
  goto(url: string, o: { waitUntil: "networkidle" | "load"; timeout: number }): Promise<unknown>;
  getByRole?(role: string, o?: { name?: string; exact?: boolean }): Locator;
  getByLabel?(text: string): Locator;
  getByPlaceholder?(text: string): Locator;
  getByText?(text: string): Locator;
  getByTestId?(id: string): Locator;
  keyboard?: { press(key: string): Promise<void> };
  waitForTimeout?(ms: number): Promise<void>;
  screenshot(o: { type: "png"; fullPage: boolean }): Promise<Buffer>;
  setContent(html: string): Promise<void>;
  evaluate<T, A>(fn: (a: A) => Promise<T> | T, arg: A): Promise<T>;
  close(): Promise<void>;
};

const STEP_MS = 8_000;

/** Does a screen's steps on the page (the state the approved screen shows); throws with the step that did not work. */
async function doSteps(page: Page, steps: readonly ScreenStep[]): Promise<void> {
  for (const [i, s] of steps.entries()) {
    try {
      if (s.do === "wait") { await page.waitForTimeout!(s.ms ?? 0); continue; }
      const el = s.role ? page.getByRole!(s.role, s.name ? { name: s.name } : undefined)
        : s.label ? page.getByLabel!(s.label)
        : s.placeholder ? page.getByPlaceholder!(s.placeholder)
        : s.text ? page.getByText!(s.text)
        : s.testId ? page.getByTestId!(s.testId)
        : null;
      if (s.do === "press") { if (el) await el.first().press(s.key!, { timeout: STEP_MS }); else await page.keyboard!.press(s.key!); continue; }
      if (!el) throw new Error("no element");
      if (s.do === "click") await el.first().click({ timeout: STEP_MS });
      else if (s.do === "hover") await el.first().hover({ timeout: STEP_MS });
      else await el.first().fill(s.value ?? "", { timeout: STEP_MS });
    } catch (e) {
      throw new Error(`step ${i + 1} (${stepLine(s)}) did not work: ${e instanceof Error ? e.message.split("\n")[0]!.slice(0, 100) : "error"}`);
    }
  }
  // the sheet or dialog's own transition
  await page.waitForTimeout?.(600);
}

/** Both images scaled to the grid in the browser; answers their RGBA pixels. */
async function grids(page: Page, design: string, built: string): Promise<[number[], number[]]> {
  await page.setContent("<!doctype html><html><body></body></html>");
  return page.evaluate(async ({ a, b, w, h }) => {
    const load = (src: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("image")); i.src = src; });
    const px = (img: HTMLImageElement) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d")!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, w, h);
      return Array.from(ctx.getImageData(0, 0, w, h).data);
    };
    return [px(await load(a)), px(await load(b))] as [number[], number[]];
  }, { a: `data:image/png;base64,${design}`, b: `data:image/png;base64,${built}`, w: GRID_W, h: GRID_H });
}

export interface DesignCheckDeps {
  /** Starts a headless Chromium (tests pass their own). */
  launch?: () => Promise<Browser>;
  /** The approved design (tests pass their own). */
  design?: (run: JobRun) => Promise<DesignHandoff | null>;
}

const defaultLaunch = async (): Promise<Browser> => {
  const pw = (await import("playwright-core")) as unknown as { chromium: { launch(o: { headless: boolean }): Promise<Browser> } };
  return pw.chromium.launch({ headless: true });
};

/** Checks the deployed app's screens against the approved design; null when the product has no approved native Figma
 *  design (nothing to check). Never throws. */
export async function runDesignCheck(run: JobRun, app: Pick<OfficialApp, "repos" | "url">, deps: DesignCheckDeps = {}): Promise<DesignOutcome | null> {
  if (process.env.MF_ENGINE_DESIGN_CHECK === "off") return null;
  let design: DesignHandoff | null;
  try {
    design = await (deps.design ?? approvedDesign)(run);
  } catch {
    return null; // not approved for the current requirements: the build itself says so
  }
  if (!design || design.provider !== "figma-design" || !design.screens.length) return null;
  const bar = fidelityBar();
  const found = findMap(app);
  if (!found?.map?.length) {
    const repo = found?.key ?? webKey(app);
    return { repo, bar, screens: [], problem: { verdict: "failed", reason: `the build has no usable ${DESIGN_MAP_FILE}, so its screens cannot be compared with the approved design. Write it (one entry per approved screen, with the route that shows it) and implement each screen as drawn.` } };
  }
  const base = (app.url || "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return { repo: found.key, bar, screens: [], problem: { verdict: "not-judged", reason: "the deployed app's address is not known, so its screens could not be compared with the approved design." } };
  let browser: Browser;
  try {
    browser = await (deps.launch ?? defaultLaunch)();
  } catch (e) {
    run.log(`design check: no browser (${e instanceof Error ? e.message.slice(0, 120) : "error"})`);
    return { repo: found.key, bar, screens: [], problem: { verdict: "not-judged", reason: "no browser could start on the engine host, so the deployed screens could not be compared with the approved design." } };
  }
  const screens: ScreenResult[] = [];
  try {
    const byFile = new Map(found.map.map((m) => [m.file, m] as const));
    for (const s of design.screens.slice(0, MAX_SCREENS)) {
      run.check?.();
      const m = byFile.get(s.file);
      const raw = design.files[s.file];
      const png = raw instanceof Uint8Array ? Buffer.from(raw) : null;
      const size = png ? pngSize(png) : null;
      if (!m || !m.route) {
        screens.push({ file: s.file, name: s.name, route: null, status: "skipped", note: m?.reason || "no route in the screen map" });
        continue;
      }
      if (m.signIn) {
        screens.push({ file: s.file, name: s.name, route: m.route, status: "skipped", note: "needs a signed-in user" });
        continue;
      }
      if (!png || !size) {
        screens.push({ file: s.file, name: s.name, route: m.route, status: "skipped", note: "the approved PNG is not readable" });
        continue;
      }
      // the design's own frame width; a tall frame is compared on its first screenful as the browser shows it
      const viewport = { width: Math.min(Math.max(size.width, 320), 1920), height: Math.min(Math.max(size.height, 480), 1400) };
      const page = await browser.newPage({ viewport });
      try {
        await page.goto(`${base}${m.route}`, { waitUntil: "networkidle", timeout: PAGE_MS }).catch(() => page.goto(`${base}${m.route}`, { waitUntil: "load", timeout: PAGE_MS }));
        if (m.steps?.length) await doSteps(page, m.steps);
        const shot = await page.screenshot({ type: "png", fullPage: false });
        const [a, b] = await grids(page, png.toString("base64"), shot.toString("base64"));
        const similarity = compareGrids(a, b);
        screens.push({ file: s.file, name: s.name, route: m.route, status: similarity.score >= bar ? "ok" : "below", similarity, note: "" });
      } catch (e) {
        screens.push({ file: s.file, name: s.name, route: m.route, status: "error", note: e instanceof Error ? e.message.split("\n")[0]!.slice(0, 120) : "error" });
      } finally {
        await page.close().catch(() => undefined);
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  const judged = screens.filter((s) => s.similarity);
  run.log(`design check: ${judged.filter((s) => s.status === "ok").length} of ${judged.length} screens at the bar ${bar} (${judged.map((s) => `${s.file} ${s.similarity!.score}`).join(", ")})`);
  try {
    run.writeJobFile?.("design-check.json", { bar, repo: found.key, screens });
  } catch {
    /* the record is a convenience */
  }
  return { repo: found.key, bar, screens };
}
