import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for OAuth tokens stored in the database. The key
 * lives only in the TOKEN_ENCRYPTION_KEY environment variable (32 random
 * bytes, base64 or hex), so a database copy alone cannot use the tokens.
 */

export function parseKey(raw: string | null): Buffer {
  if (!raw) throw new Error("TOKEN_ENCRYPTION_KEY is not set.");
  const v = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v, "hex") : Buffer.from(v, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be 32 random bytes (generate with: openssl rand -base64 32).");
  return key;
}

export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

export function decrypt(token: string, key: Buffer): string {
  const [v, iv, tag, data] = token.split(":");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Stored token has an unknown format.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}
