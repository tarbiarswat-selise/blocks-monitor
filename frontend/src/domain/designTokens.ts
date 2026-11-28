/** Optional, data-only design contract. Never interpret token values as executable theme code. */
export interface DesignTokens {
  version: 1;
  colors: Record<string, string>;
  fontFamily: Record<string, string>;
  fontSize: Record<string, string>;
  spacing: Record<string, string>;
  borderRadius: Record<string, string>;
  /** Optional: elevation (CSS box-shadow values, data only). */
  boxShadow?: Record<string, string>;
  /** Optional: font weights (100-900). */
  fontWeight?: Record<string, string>;
}

/** Optional token groups: absent is fine, present must be valid. */
const OPTIONAL_RULES: Record<string, RegExp> = {
  // offsets, blur, spread and one rgba()/hex colour per layer; up to three layers; never url() or other functions
  boxShadow: /^(?:none|(?:inset\s+)?(?:-?\d+(?:\.\d+)?(?:px)?\s+){2,3}(?:-?\d+(?:\.\d+)?(?:px)?\s+)?(?:rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|#[0-9a-f]{6}(?:[0-9a-f]{2})?)(?:\s*,\s*(?:inset\s+)?(?:-?\d+(?:\.\d+)?(?:px)?\s+){2,3}(?:-?\d+(?:\.\d+)?(?:px)?\s+)?(?:rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|#[0-9a-f]{6}(?:[0-9a-f]{2})?)){0,2})$/i,
  fontWeight: /^[1-9]00$/,
};

export function parseDesignTokens(value: unknown): DesignTokens | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const rules = {
    colors: /^#[0-9a-f]{6}$/i,
    fontFamily: /^[a-zA-Z][a-zA-Z0-9 ,\-]{0,99}$/,
    fontSize: /^(?:0|\d+(?:\.\d+)?(?:px|rem))$/,
    spacing: /^(?:0|\d+(?:\.\d+)?(?:px|rem))$/,
    borderRadius: /^(?:0|\d+(?:\.\d+)?(?:px|rem))$/,
  };
  if (input.version !== 1 || Object.keys(input).some(k => k !== 'version' && !Object.hasOwn(rules, k) && !Object.hasOwn(OPTIONAL_RULES, k))) return null;
  const result: Record<string, unknown> = { version: 1 };
  for (const [group, rule] of Object.entries(rules)) {
    const values = input[group];
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    const entries = Object.entries(values);
    if (!entries.length || entries.length > 64 || entries.some(([key, val]) =>
      !/^[a-z][a-z0-9-]{0,39}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) ||
      typeof val !== 'string' || !rule.test(val))) return null;
    result[group] = Object.fromEntries(entries);
  }
  for (const [group, rule] of Object.entries(OPTIONAL_RULES)) {
    if (input[group] === undefined) continue;
    const values = input[group];
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    const entries = Object.entries(values);
    if (entries.length > 64 || entries.some(([key, val]) =>
      !/^[a-z][a-z0-9-]{0,39}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) ||
      typeof val !== 'string' || !rule.test(val.trim()))) return null;
    if (entries.length) result[group] = Object.fromEntries(entries.map(([k, v]) => [k, (v as string).trim()]));
  }
  return result as unknown as DesignTokens;
}
