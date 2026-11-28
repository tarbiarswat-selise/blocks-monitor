// A public product's app (productAccess.ts accessModeOf "public"): the official selise-blocks-app template (unified
// layout) always scaffolds the hosted Blocks login: an AuthProvider around the app, a RequireAuth guard around every
// page, /login and /login/callback pages, a start page that shows the signed-in user and "Sign out", and an /api 401
// handler that sends the browser to /login. The template has no switch or variant for a public app (no AUTH_REQUIRED
// or public-routes option in new_app.py or its tokens), so right after the scaffold the browser side is made public
// here: every page opens without an account, the login pages and the browser's login pieces are removed. The server
// keeps its service identity (Blocks data), its session cookie secret (server/config.ts requires it in production)
// and its /api/auth routes untouched (they only answer 401 without a login client; the template's own server tests
// keep passing). The lane brief (build.ts describeWork, PUBLIC_RULE) keeps the writers from adding a login back.
import fs from "node:fs";
import path from "node:path";
import type { Exec } from "./attach.ts";
import { GIT_AUTHOR } from "./hostRegistry.ts";

/** The template's login pieces in the browser app (removed for a public product). */
export const LOGIN_FILES = [
  "src/app/AuthProvider.tsx",
  "src/app/guards.tsx",
  "src/features/auth/LoginPage.tsx",
  "src/features/auth/CallbackPage.tsx",
  "src/lib/blocks/auth.ts",
] as const;

export const PUBLIC_ROUTES = `import { Suspense, useCallback, useEffect, useState } from "react";
import { NotFoundPage } from "@/features/NotFoundPage";
import { PageSkeleton } from "@/components/PageSkeleton";
import { lazyWithPreload } from "@/lib/preload";

// A public product: every page opens for anyone, without an account (no sign-in, no sign-up, no login gate).
// Every page is a lazy chunk (src/lib/preload.ts); add one entry per page.
const HomePage = lazyWithPreload(() => import("@/features/home/HomePage"));
const routes = {
  "/": HomePage,
};

/** The app's small router: every page is public. */
export function AppRouter() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    window.history.pushState({}, "", nextPath);
    setPath(nextPath.split("?")[0] || "/");
  }, []);

  const Page = routes[path as keyof typeof routes];
  if (!Page) return <NotFoundPage onNavigate={navigate} />;

  return (
    <Suspense fallback={<PageSkeleton />}>
      <Page onNavigate={navigate} />
    </Suspense>
  );
}
`;

export const PUBLIC_APP = `import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { AppRouter } from "./routes";

// A public product: no sign-in, so no auth context around the app.
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppRouter />
    </QueryClientProvider>
  );
}
`;

export const PUBLIC_HOME = `/** Start page: open to everyone, no account needed. */
export default function HomePage(_props: { onNavigate: (path: string) => void }) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 sm:p-8">
      <header>
        <h1 className="text-2xl font-semibold">{document.title}</h1>
      </header>
      <section className="space-y-3 rounded-2xl border border-line bg-surface p-4 sm:p-6">
        <p className="text-sm text-ink-2">Welcome. Everything here is open to everyone, no account needed.</p>
      </section>
    </main>
  );
}
`;

/** The template's 401 handler (src/lib/api.ts) that sends the browser to /login. */
const TO_LOGIN = /let onUnauthorized = \(\) => \{\n[^]*?location\.assign\(`\/login[^\n]*\n\};/;
const NO_LOGIN = "let onUnauthorized = () => {\n  // a public product has no sign-in: a 401 is shown by the caller, never a redirect to a login page\n};";

export interface PublicChanges {
  write: Record<string, string>;
  remove: string[];
}

/** What makes the scaffolded app public, from its files as they are (`read` answers null for a missing file) (pure). */
export function publicAppChanges(read: (rel: string) => string | null): PublicChanges {
  const write: Record<string, string> = {};
  const routes = read("src/app/routes.tsx");
  // only the template's own login router is replaced (a product whose writers already changed it is left alone)
  if (routes !== null && /RequireAuth/.test(routes)) write["src/app/routes.tsx"] = PUBLIC_ROUTES;
  const app = read("src/app/App.tsx");
  if (app !== null && /AuthProvider/.test(app)) write["src/app/App.tsx"] = PUBLIC_APP;
  const home = read("src/features/home/HomePage.tsx");
  if (home !== null && /useAuth/.test(home)) write["src/features/home/HomePage.tsx"] = PUBLIC_HOME;
  const api = read("src/lib/api.ts");
  if (api !== null && TO_LOGIN.test(api)) write["src/lib/api.ts"] = api.replace(TO_LOGIN, NO_LOGIN).replace("What a 401 does: back to the scaffold's /login. The login page must accept only a\n *  same-origin path (\"/x\", never \"//x\" or a URL) as returnTo. Replace with setUnauthorizedHandler.", "What a 401 does: nothing more (a public product has no login page). Replace with setUnauthorizedHandler.");
  // the login pieces go only when nothing that stays imports them: the template's router, app and start page replaced
  const replaced = (rel: string, src: string | null, uses: RegExp) => rel in write || (src !== null && !uses.test(src));
  const free = "src/app/routes.tsx" in write && replaced("src/app/App.tsx", app, /AuthProvider/) && replaced("src/features/home/HomePage.tsx", home, /useAuth/);
  return { write, remove: free ? LOGIN_FILES.filter((f) => read(f) !== null) : [] };
}

/** The scaffolded app made public and committed; false when nothing had to change. */
export async function makeAppPublic(exec: Exec, repoPath: string, log: (line: string) => void): Promise<boolean> {
  const read = (rel: string): string | null => {
    const f = path.join(repoPath, rel);
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
  };
  const { write, remove } = publicAppChanges(read);
  if (!Object.keys(write).length && !remove.length) return false;
  for (const [rel, body] of Object.entries(write)) fs.writeFileSync(path.join(repoPath, rel), body);
  for (const rel of remove) fs.rmSync(path.join(repoPath, rel), { force: true });
  const authDir = path.join(repoPath, "src/features/auth");
  if (fs.existsSync(authDir) && fs.readdirSync(authDir).length === 0) fs.rmdirSync(authDir);
  log(`blocks os app: a public product: no sign-in (${[...Object.keys(write), ...remove.map((r) => `-${r}`)].join(", ")})`);
  const who = { GIT_AUTHOR_NAME: GIT_AUTHOR.name, GIT_AUTHOR_EMAIL: GIT_AUTHOR.email, GIT_COMMITTER_NAME: GIT_AUTHOR.name, GIT_COMMITTER_EMAIL: GIT_AUTHOR.email };
  await exec("git", ["-C", repoPath, "add", "-A"], { timeoutMs: 60_000 });
  const c = await exec("git", ["-C", repoPath, "commit", "-m", "chore: a public app: every page opens without an account"], { timeoutMs: 60_000, env: who });
  return c.code === 0;
}
