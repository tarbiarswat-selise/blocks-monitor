// The engine grant on a Factory project's own Blocks OS project (Project.BlocksOsGrantCiphertext): sealed with
// AES-256-GCM under MF_BLOCKS_OS_GRANT_KEY (64 hex chars), a fresh random 12-byte IV per seal, and the project and
// Blocks OS tenant bound in as additional data, so a sealed grant copied onto another project or tenant never opens.
// Pure: no IO, no logging. Shared by the web server (writes the grant) and the engine (reads and renews it).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** What a grant holds (the IAM impersonation answer for the user on their Blocks OS project). */
export interface BlocksOsGrant {
  refreshToken: string;
  accessToken: string;
  accessExpiresAtMs: number;
  /** Blocks OS (developer IAM) user id the grant acts as. */
  userId: string;
  /** The Blocks OS project tenant ("D…") the tokens are scoped to. */
  tenantId: string;
  clientId: string;
  /** ISO time the grant was made or last renewed. */
  at: string;
}

const VERSION = "v1";
const KEY_HEX = /^[0-9a-fA-F]{64}$/;

/** The additional data a grant is sealed with: the Factory project and the Blocks OS tenant it belongs to. */
export function grantAad(projectId: string, tenantId: string): string {
  if (!projectId || !tenantId) throw new TypeError("grant_aad");
  return `madp-factory/blocks-os-grant/v1|${projectId}|${tenantId}`;
}

/** True for a usable key (64 hex chars = 32 bytes). */
export function isGrantKey(keyHex: string | undefined | null): keyHex is string {
  return typeof keyHex === "string" && KEY_HEX.test(keyHex);
}

function keyOf(keyHex: string): Buffer {
  if (!isGrantKey(keyHex)) throw new TypeError("grant_key");
  return Buffer.from(keyHex, "hex");
}

/** Seals `obj` (JSON) as "v1.<iv>.<ciphertext>.<tag>" (base64url parts). */
export function encryptGrant(keyHex: string, aad: string, obj: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOf(keyHex), iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), body.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** Opens a sealed grant; throws on a wrong key, wrong additional data, a damaged text or an unknown format. */
export function decryptGrant(keyHex: string, aad: string, text: string): unknown {
  const parts = typeof text === "string" ? text.trim().split(".") : [];
  const [version, iv, body, tag] = parts;
  if (parts.length !== 4 || version !== VERSION || !iv || !body || !tag) throw new Error("grant_format");
  const ivBuf = Buffer.from(iv, "base64url");
  const tagBuf = Buffer.from(tag, "base64url");
  if (ivBuf.length !== 12 || tagBuf.length !== 16) throw new Error("grant_format");
  const decipher = createDecipheriv("aes-256-gcm", keyOf(keyHex), ivBuf);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tagBuf);
  const json = Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  return JSON.parse(json) as unknown;
}

/** A decrypted value checked to be a whole grant; null otherwise. */
export function asGrant(v: unknown): BlocksOsGrant | null {
  if (!v || typeof v !== "object") return null;
  const g = v as Record<string, unknown>;
  const s = (k: string) => typeof g[k] === "string" && (g[k] as string).length > 0;
  if (!s("refreshToken") || !s("accessToken") || !s("tenantId") || !s("clientId") || !s("at")) return null;
  if (typeof g.userId !== "string") return null;
  if (typeof g.accessExpiresAtMs !== "number" || !Number.isFinite(g.accessExpiresAtMs)) return null;
  return {
    refreshToken: g.refreshToken as string, accessToken: g.accessToken as string, accessExpiresAtMs: g.accessExpiresAtMs,
    userId: g.userId, tenantId: g.tenantId as string, clientId: g.clientId as string, at: g.at as string,
  };
}

/** Fields of Project that hold the grant and the engine's deploy state: never readable by people. */
export const BLOCKS_OS_SECRET_FIELDS = ["BlocksOsGrantCiphertext"] as const;
