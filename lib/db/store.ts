/**
 * In-memory store with optional JSON-file persistence.
 *
 * Production swap: replace this module with a Drizzle/Postgres adapter
 * exposing the same `db.tables[name]` and `db.tx` API. The agents, API
 * routes, and tests only see the surface in this file.
 */

import { promises as fs, readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type {
  AiAgentRun,
  AiTask,
  ApprovalFlow,
  AuditLogEntry,
  AuthSession,
  CollectionSession,
  CostCentre,
  LegalEntity,
  OnBehalfGrant,
  Organization,
  PasswordSetupToken,
  Receipt,
  Trip,
  User,
  UserCredential,
  VatInvoice,
} from "./schema";

export interface DBState {
  organizations: Organization[];
  legalEntities: LegalEntity[];
  users: User[];
  costCentres: CostCentre[];
  approvalFlows: ApprovalFlow[];
  trips: Trip[];
  receipts: Receipt[];
  vatInvoices: VatInvoice[];
  aiTasks: AiTask[];
  aiAgentRuns: AiAgentRun[];
  auditLog: AuditLogEntry[];
  onBehalfGrants: OnBehalfGrant[];
  collectionSessions: CollectionSession[];
  /** Added for real sign-in; older data files load without them. */
  credentials: UserCredential[];
  authSessions: AuthSession[];
  passwordSetupTokens: PasswordSetupToken[];
}

const empty = (): DBState => ({
  organizations: [],
  legalEntities: [],
  users: [],
  costCentres: [],
  approvalFlows: [],
  trips: [],
  receipts: [],
  vatInvoices: [],
  aiTasks: [],
  aiAgentRuns: [],
  auditLog: [],
  onBehalfGrants: [],
  collectionSessions: [],
  credentials: [],
  authSessions: [],
  passwordSetupTokens: [],
});

class Store {
  state: DBState = empty();
  nextId = 1;
  bootstrapped = false;
  loaded = false;
  private file: string | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private mutex: Promise<unknown> = Promise.resolve();

  async load(file: string | null) {
    await this.writeQueue;
    this.loadSync(file);
  }

  /** Bootstrap is synchronous so every API route sees the restored state. */
  loadSync(file: string | null) {
    if (!file) {
      this.file = null;
      this.loaded = true;
      this.bootstrapped = false;
      return;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Invalid Safiri data file; existing data has not been changed.");
      }
      const saved = parsed as Record<string, unknown>;
      const restored = empty();
      // These tables existed in the first demo format. Missing newer tables
      // are added without reseeding or discarding existing records.
      for (const key of Object.keys(restored) as Array<keyof DBState>) {
        const value = saved[key];
        if (value === undefined && !["organizations", "users", "trips"].includes(key)) continue;
        if (!Array.isArray(value)) {
          throw new Error(`Invalid Safiri data table: ${key}. Existing data has not been changed.`);
        }
        Object.assign(restored, { [key]: value });
      }
      const metadata = saved._meta as { nextId?: unknown } | undefined;
      // Old JSON files have no counter. Resume beyond every existing numeric
      // ID so a restart cannot reuse a trip, receipt, task or agent-run ID.
      const largestId = Object.values(restored).flat().reduce((max, row) => {
        const id = "id" in row ? String(row.id) : "";
        const suffix = /^[^-]+-(\d{6,})$/.exec(id)?.[1];
        return suffix ? Math.max(max, Number(suffix)) : max;
      }, 0);
      const savedNextId = typeof metadata?.nextId === "number" && Number.isSafeInteger(metadata.nextId)
        ? metadata.nextId
        : 1;
      this.state = restored;
      this.nextId = Math.max(largestId + 1, savedNextId, 1);
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      // A newly configured file may be attached to an already-seeded store.
      // Preserve that state instead of silently clearing it.
    }
    this.file = file;
    this.loaded = true;
    this.bootstrapped = false;
  }

  reset() {
    this.state = empty();
    this.nextId = 1;
    this.bootstrapped = false;
  }

  get persistence() {
    return {
      kind: this.file ? "file" as const : "memory" as const,
      survivesRestart: this.file !== null,
    };
  }

  private snapshot() {
    return JSON.stringify({ ...this.state, _meta: { version: 1, nextId: this.nextId } });
  }

  /** Used only during bootstrap, before any asynchronous transaction runs. */
  flushSync() {
    if (!this.file) return;
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temporary, this.snapshot(), { mode: 0o600 });
      renameSync(temporary, this.file);
    } finally {
      try { unlinkSync(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  /** Serialize state to disk. Multiple flushes are queued to avoid corruption. */
  flush(): Promise<void> {
    if (!this.file) return Promise.resolve();
    const file = this.file;
    const snapshot = this.snapshot();
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temporary, snapshot, { mode: 0o600 });
        await fs.rename(temporary, file);
      } finally {
        await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    });
    return this.writeQueue;
  }

  /** Critical section: serialize all writers across the process. */
  async tx<T>(fn: () => Promise<T> | T): Promise<T> {
    const prev = this.mutex;
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    this.mutex = next;
    try {
      await prev;
      const before = structuredClone(this.state);
      const nextIdBefore = this.nextId;
      try {
        const result = await fn();
        await this.flush();
        return result;
      } catch (error) {
        this.state = before;
        this.nextId = nextIdBefore;
        throw error;
      }
    } finally {
      release();
    }
  }
}

// Next dev reloads server modules independently. Keeping the store and its
// ID counter on globalThis prevents one route from losing another's writes.
const globalStore = globalThis as typeof globalThis & { safiriStore?: Store };
export const db = globalStore.safiriStore ??= new Store();

/** Audit log helper — appends an immutable, hash-chained entry. */
export function appendAudit(entry: Omit<AuditLogEntry, "id" | "hash" | "hashPrev" | "at">) {
  const prev = db.state.auditLog[db.state.auditLog.length - 1];
  const at = new Date().toISOString();
  const body = JSON.stringify({ ...entry, at });
  const hashPrev = prev?.hash ?? null;
  const hash = createHash("sha256").update((hashPrev ?? "") + body).digest("hex");
  const id = `AUDIT-${db.state.auditLog.length + 1}`;
  const row: AuditLogEntry = { ...entry, at, id, hashPrev, hash };
  db.state.auditLog.push(row);
  return row;
}

/** Verify the audit log chain. Returns the first broken index, or -1 if ok. */
export function verifyAuditChain(): number {
  let prev: string | null = null;
  for (let i = 0; i < db.state.auditLog.length; i++) {
    const e = db.state.auditLog[i];
    const { hash, hashPrev, id: _id, ...rest } = e;
    const body = JSON.stringify({ ...rest, at: e.at });
    const expected: string = createHash("sha256").update((prev ?? "") + body).digest("hex");
    if (hashPrev !== prev || hash !== expected) return i;
    prev = hash;
  }
  return -1;
}

/** Stable id generator: deterministic seed → safer for replayable tests. */
export const newId = (prefix: string) => `${prefix}-${String(db.nextId++).padStart(6, "0")}`;
export const resetIdSeed = (n = 1) => {
  db.nextId = n;
};
