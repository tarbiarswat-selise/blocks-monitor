// Who may use a product, from what its requirements say (owner, 28.11.2026: "a product's access follows its
// requirements"). A public product (a game, a public tool, anything guests use without an account) gets NO login gate,
// NO login client and NO sign-up on its Blocks project; only a product whose requirements need accounts gets the Blocks
// login, its public login client and sign-up (blocksOsIdentity.ts, publicApp.ts, build.ts describeWork).
//
// Conservative toward "public": accounts only when the people's own records explicitly need them: sign-in / sign-up /
// log-in, user accounts, roles and permissions, personal data per user, an admin area. Read from the records people
// confirmed: requirements (not dropped), the scope's features and stories with their acceptance criteria, ACCEPTED
// technical decisions (the analysis proposes a "Sign-in and roles" decision for every project, so a proposal is not
// evidence), the answered clarifications (the answer, never the analyst's question: "How do players sign in?" asks, it
// does not decide) and the brief. Negated mentions ("no sign-in", "without an account", "login is not required") count
// for public. An existing product (attached repo) keeps its sign-in as it is. Pure.
import { briefFactsOf, type BriefRows } from "../../../../src/domain/projectBrief";

export type AccessMode = "public" | "accounts";

export interface AccessDecision {
  mode: AccessMode;
  /** Plain words: which record decided it (for the logs and the brief). */
  reason: string;
}

/** The lane brief's line for a public product (build.ts describeWork, build/prompt.ts productBrief). */
export const PUBLIC_RULE =
  "This product is public: no sign-in, no sign-up, no accounts; never add a login gate. Every page opens for anyone without an account; if the app still has the starter's sign-in (a login page, an auth guard around the routes, a redirect to /login), take it out.";

type Row = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

// what an account is called: sign-in, sign-up, log-in, account, registration, password
const ACCOUNT_WORD = String.raw`(?:sign(?:ing|s|ed)?[- ]?(?:in|up|on)s?|log(?:ging|s|ged)?[- ]?(?:in|on)s?|logins?|(?:user\s+)?accounts?|registration|register(?:ing)?|passwords?)`;
/** Negated mentions: "no sign-in", "without an account", "does not need to log in", "login is not required". */
const NEGATED = [
  new RegExp(String.raw`\b(?:no|without|never|not|don'?t|doesn'?t|do not|does not|won'?t|will not|need(?:s)? not|needn'?t|no need (?:for|to))\s+(?:(?:any|an?|the|their|own|user|need(?:ed|s)?|to|for|require[ds]?|requiring|having|create|creating|making|an? own)\s+){0,4}${ACCOUNT_WORD}\b`, "gi"),
  new RegExp(String.raw`\b${ACCOUNT_WORD}\s+(?:is\s+|are\s+)?(?:not\s+(?:required|needed|necessary)|unnecessary|optional)\b`, "gi"),
  /\b(?:no|login|account|sign[- ]?in|registration)[- ](?:login|free|less|sign[- ]?in)\b/gi,
];
/** An explicit need for accounts (after the negated mentions are taken out). */
const NEEDS_ACCOUNTS: RegExp[] = [
  /\bsign(?:s|ed|ing)?[- ]?(?:in|up|on)\b/i,
  /\blog(?:s|ged|ging)?[- ]?(?:in|on)\b/i,
  /\blogins?\b/i,
  /\bsingle sign[- ]on\b|\bsso\b/i,
  /\bpasswords?\b/i,
  /\b(?:user|customer|player|member|personal|own|my|their|his|her|an?)\s+accounts?\b/i,
  /\baccounts?\s+(?:page|settings|area)\b/i,
  /\bregister(?:s|ed)?\s+(?:an?\s+)?accounts?\b|\bregistered\s+(?:users?|players?|members?|customers?)\b/i,
  /\broles?\s+and\s+permissions?\b|\brole[- ]based\b|\buser\s+roles?\b|\beach\s+role\b|\b(?:access|user)\s+permissions?\b|\bpermissions?\s+per\s+(?:role|user)\b/i,
  /\bper[- ]user\b|\bpersonal\s+data\b|\buser\s+profiles?\b|\bprofile\s+page\b/i,
  /\b(?:their|my|his|her)\s+own\s+(?:profile|data|history|orders?|bookings?|records?|progress|scores?)\b/i,
  /\btwo[- ]factor\b|\b2fa\b|\bmfa\b/i,
  /\badmin(?:istrator)?s?\s+(?:panel|dashboard|area|console|back[- ]?office)\b|\bback[- ]?office\b/i,
];

const negatedOut = (s: string): string => NEGATED.reduce((t, re) => t.replace(re, " "), s);

/** The first explicit need for accounts in a text, or "" (pure). */
export function accountNeedIn(s: string): string {
  const t = negatedOut(s);
  for (const re of NEEDS_ACCOUNTS) {
    const m = re.exec(t);
    if (m) return m[0].trim();
  }
  return "";
}

/** The texts the decision reads, each with where it comes from (pure). */
export function accessSources(rows: BriefRows): Array<{ where: string; text: string }> {
  // a view without records (a bare project row) reads as one with none
  const p: BriefRows = { project: rows.project ?? {}, rows: typeof rows.rows === "function" ? (schema) => rows.rows(schema) ?? [] : () => [] };
  const out: Array<{ where: string; text: string }> = [];
  const add = (where: string, ...parts: unknown[]) => {
    const t = parts.flatMap((x) => (Array.isArray(x) ? texts(x) : [text(x)])).filter((x) => x.trim()).join(". ");
    if (t.trim()) out.push({ where, text: t });
  };
  const live = (schema: string): Row[] => p.rows(schema).filter((r) => r.IsDeleted !== true) as Row[];
  const version = num(p.project.CurrentScopeVersion, 1) || 1;
  const about = briefFactsOf(p);
  add("the brief", about.description, about.goal, about.targetUsers);
  for (const o of live("Objective")) add("the objective", o.Statement, o.AcceptanceCriteria);
  for (const r of live("Requirement").filter((r) => r.Status !== "dropped")) add(`requirement "${text(r.Title)}"`, r.Title, r.Text, r.AcceptanceCriteria);
  const features = live("Feature").filter((f) => num(f.ScopeVersion, 1) === version && f.Status !== "dropped");
  const keys = new Set(features.map((f) => `feature:${text(f.Key)}`));
  for (const f of features) add(`feature "${text(f.Title)}"`, f.Title, f.Description);
  for (const s of live("Story").filter((s) => num(s.ScopeVersion, 1) === version && keys.has(text(s.FeatureRef)))) add(`story "${text(s.Title)}"`, s.Title, s.Text, s.AcceptanceCriteria);
  for (const t of live("TechDecision").filter((t) => t.Status === "accepted")) add(`decision "${text(t.Title)}"`, t.Choice);
  for (const c of live("Clarification").filter((c) => c.Status === "answered")) add(`the answer to "${text(c.Question).slice(0, 80)}"`, c.Answer);
  // the person's later word (feedback and change tickets) is read too: an explicit "public, no accounts" there wins
  for (const t of live("Ticket").filter((t) => t.Status !== "dropped" && /^(?:fix|change|feedback)$/i.test(text(t.Type) || text(t.Kind)))) add(`ticket "${text(t.Title).slice(0, 80)}"`, t.Title, t.Description);
  return out;
}

/** Public or accounts, with the record that decided it (pure). */
/** An explicit statement that the product is public / has no accounts (pure). */
const SAYS_PUBLIC: RegExp[] = [
  /\bpublic\b(?:\s+\w+){0,2}\s+(?:game|app|site|website|tool|page|product)\b|\bis\s+public\b/i,
  /\b(?:no|without(?:\s+an?)?)\s+(?:accounts?|sign[- ]?ins?|sign[- ]?ups?|log[- ]?ins?|registration)\b/i,
  /\banyone\s+(?:with\s+the\s+link|can\s+(?:play|use|open))\b|\bguests?\s+(?:can\s+)?(?:play|use)\b.*\bno\b/i,
];
export function saysPublic(s: string): string {
  for (const re of SAYS_PUBLIC) { const m = re.exec(s); if (m) return m[0].trim(); }
  return "";
}

/** Public or accounts, with the record that decided it (pure). An explicit "public / no accounts" anywhere wins (the
 *  person's word, also given later as feedback); otherwise accounts when a requirement needs them, and accounts as the
 *  safe default when nothing says either way (a business app is never opened to everyone by accident). */
export function accessModeOf(p: BriefRows): AccessDecision {
  if (p.project?.RepoMode === "existing") return { mode: "accounts", reason: "an existing product keeps its sign-in as it is" };
  const sources = accessSources(p);
  for (let i = sources.length - 1; i >= 0; i -= 1) {
    const said = saysPublic(sources[i]!.text);
    // "guests play, registered players keep a profile" is optional accounts, not a public product
    if (said && !accountNeedIn(sources[i]!.text)) return { mode: "public", reason: `${sources[i]!.where} says it is public ("${said}")` };
  }
  for (const s of sources) {
    const need = accountNeedIn(s.text);
    if (need) return { mode: "accounts", reason: `${s.where} needs accounts ("${need}")` };
  }
  return { mode: "accounts", reason: "nothing says the product is public, so it keeps sign-in (the safe default)" };
}
