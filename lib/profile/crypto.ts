/**
 * Authenticated encryption for protected profile fields.
 *
 * AES-256-GCM, a fresh 96-bit IV per value, and additional authenticated data
 * binding each ciphertext to its person and field: a value copied onto another
 * user or into another field fails to decrypt instead of being read wrongly.
 *
 * Envelope: "sfe1.<keyId>.<iv>.<ciphertext>.<tag>" (base64url parts). The key
 * id is the first 12 hex characters of SHA-256 over the key, so it names the
 * key without revealing it, and rotation is: set the new SAFIRI_DATA_KEY, put
 * the old one in SAFIRI_DATA_KEYS_PREVIOUS, run scripts/reencrypt-profiles.ts.
 *
 * Keys (32 random bytes, base64 or hex):
 *   SAFIRI_DATA_KEY            encrypts and decrypts
 *   SAFIRI_DATA_KEYS_PREVIOUS  comma-separated, decrypt only
 * SAFIRI_AUTH_MODE=required without SAFIRI_DATA_KEY: protected fields cannot
 * be stored (DataKeyMissingError). Demo sign-in mode without a key uses a
 * fixed DEVELOPMENT key (id "dev-not-secret") that is public in this source
 * file; its ciphertext is refused in required mode.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getAuthMode } from "../server/config";

export const DEV_KEY_ID = "dev-not-secret";
/** Not a secret: demonstration data only. Never used in required mode. */
const DEV_KEY = createHash("sha256").update("safiri-demo-development-data-key/not-secret").digest();

export class DataKeyMissingError extends Error {
  readonly code = "data_key_missing";
  constructor() {
    super("Protected profile fields cannot be stored: SAFIRI_DATA_KEY is not set. Ask an operator to configure a 32-byte data key.");
    this.name = "DataKeyMissingError";
  }
}

export class DecryptError extends Error {
  readonly code = "decrypt_failed";
  constructor(message: string) {
    super(message);
    this.name = "DecryptError";
  }
}

interface DataKey { id: string; key: Buffer; development: boolean }

function parseKey(raw: string, variable: string): Buffer {
  const value = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) key = Buffer.from(value, "hex");
  else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(value)) key = Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!key || key.length !== 32) {
    throw new Error(`${variable} must be 32 random bytes as base64 or hex (for example: openssl rand -base64 32).`);
  }
  return key;
}

const keyId = (key: Buffer) => createHash("sha256").update(key).digest("hex").slice(0, 12);

/** The key new values are encrypted with, or null when none may be used. */
export function currentDataKey(): DataKey | null {
  const raw = process.env.SAFIRI_DATA_KEY;
  if (raw !== undefined && raw.trim() !== "") {
    const key = parseKey(raw, "SAFIRI_DATA_KEY");
    return { id: keyId(key), key, development: false };
  }
  return getAuthMode() === "demo" ? { id: DEV_KEY_ID, key: DEV_KEY, development: true } : null;
}

function decryptionKeys(): DataKey[] {
  const keys: DataKey[] = [];
  const current = currentDataKey();
  if (current) keys.push(current);
  for (const raw of (process.env.SAFIRI_DATA_KEYS_PREVIOUS ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
    const key = parseKey(raw, "SAFIRI_DATA_KEYS_PREVIOUS");
    keys.push({ id: keyId(key), key, development: false });
  }
  return keys;
}

/** What the UI and operators may know about the key: never the key itself. */
export function dataKeyStatus(): { available: boolean; keyId: string | null; development: boolean } {
  const key = currentDataKey();
  return { available: Boolean(key), keyId: key?.id ?? null, development: Boolean(key?.development) };
}

const aad = (userId: string, field: string) => Buffer.from(`safiri-profile|${userId}|${field}`, "utf8");
const b64 = (buffer: Buffer) => buffer.toString("base64url");

export function encryptField(userId: string, field: string, plaintext: string): string {
  const key = currentDataKey();
  if (!key) throw new DataKeyMissingError();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv);
  cipher.setAAD(aad(userId, field));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["sfe1", key.id, b64(iv), b64(ciphertext), b64(cipher.getAuthTag())].join(".");
}

export function envelopeKeyId(envelope: string): string | null {
  const parts = envelope.split(".");
  return parts.length === 5 && parts[0] === "sfe1" ? parts[1] : null;
}

export function decryptField(userId: string, field: string, envelope: string): string {
  const parts = envelope.split(".");
  if (parts.length !== 5 || parts[0] !== "sfe1") throw new DecryptError("Not an encrypted profile value.");
  const [, id, iv, ciphertext, tag] = parts;
  const key = decryptionKeys().find((candidate) => candidate.id === id);
  if (!key) {
    throw new DecryptError(id === DEV_KEY_ID
      ? "This value was stored with the demonstration key and cannot be read with real sign-in."
      : `No configured data key has id ${id}.`);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(iv, "base64url"));
    decipher.setAAD(aad(userId, field));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new DecryptError("A protected value failed its integrity check.");
  }
}
