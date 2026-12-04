/**
 * Where receipt documents (photos, PDFs) are kept. Only server-generated keys
 * are ever used; nothing from the client becomes part of a path. The local
 * implementation writes under .local/receipt-files (or SAFIRI_RECEIPT_FILE_DIR);
 * an object-storage implementation can replace it behind the same interface.
 *
 * With SAFIRI_DATA_FILE=":memory:" and no directory configured, files are
 * kept in memory too, so tests and throwaway runs never write to .local.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile, rename } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { getPersistenceConfig } from "../server/config";

export interface ReceiptFileStore {
  /** Store bytes under a new server-generated key and return the key. */
  put(bytes: Uint8Array): Promise<string>;
  /** The bytes, or null when the key is unknown. */
  get(key: string): Promise<Uint8Array | null>;
  /** Remove; unknown keys are ignored. */
  delete(key: string): Promise<void>;
}

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const newKey = () => randomUUID();

export class LocalDiskReceiptFileStore implements ReceiptFileStore {
  private readonly root: string;
  constructor(root: string) { this.root = resolve(root); }

  private pathFor(key: string): string {
    // Keys are UUIDs we generated; anything else is refused before touching the disk.
    if (!KEY.test(key)) throw new Error("Invalid receipt file key.");
    const path = join(this.root, key.slice(0, 2), key);
    if (!path.startsWith(this.root + sep)) throw new Error("Invalid receipt file key.");
    return path;
  }

  async put(bytes: Uint8Array): Promise<string> {
    const key = newKey();
    const path = this.pathFor(key);
    await mkdir(join(this.root, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    const partial = `${path}.partial`;
    await writeFile(partial, bytes, { mode: 0o600, flag: "wx" });
    await rename(partial, path);
    return key;
  }

  async get(key: string): Promise<Uint8Array | null> {
    if (!KEY.test(key)) return null;
    try {
      return new Uint8Array(await readFile(this.pathFor(key)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    if (!KEY.test(key)) return;
    await rm(this.pathFor(key), { force: true });
  }
}

export class MemoryReceiptFileStore implements ReceiptFileStore {
  readonly files = new Map<string, Uint8Array>();
  async put(bytes: Uint8Array) { const key = newKey(); this.files.set(key, new Uint8Array(bytes)); return key; }
  async get(key: string) { const bytes = this.files.get(key); return bytes ? new Uint8Array(bytes) : null; }
  async delete(key: string) { this.files.delete(key); }
}

const holder = globalThis as typeof globalThis & { safiriReceiptFiles?: { store: ReceiptFileStore; signature: string } };

/** The configured store; rebuilt when the configuration changes (tests switch it). */
export function receiptFileStore(): ReceiptFileStore {
  const dir = process.env.SAFIRI_RECEIPT_FILE_DIR?.trim();
  const memory = !dir && getPersistenceConfig().kind === "memory";
  const signature = memory ? "memory" : `disk:${dir || ".local/receipt-files"}`;
  if (holder.safiriReceiptFiles?.signature !== signature) {
    holder.safiriReceiptFiles = {
      signature,
      store: memory ? new MemoryReceiptFileStore() : new LocalDiskReceiptFileStore(dir || join(process.cwd(), ".local", "receipt-files")),
    };
  }
  return holder.safiriReceiptFiles.store;
}
