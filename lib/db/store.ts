/**
 * In-memory store with a replaceable persistence backend.
 *
 * The application reads `db.state` synchronously and changes it inside
 * `db.tx`, which serializes writers in this process. Where the state is
 * restored from and how each transaction becomes durable is a backend
 * (`backend.ts`): memory, one JSON file, or Postgres rows. The agents, API
 * routes and tests only see the surface in this file.
 */

import { createHash } from "node:crypto";
import { MemoryBackend, type CommitStats, type PersistenceBackend } from "./backend";
import { JsonFileBackend } from "./json-backend";
import { enqueueForTransaction } from "../notify/enqueue";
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
  OutboxNotification,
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
  /** E-mail outbox, filled from audit entries in the same transaction. */
  notificationOutbox: OutboxNotification[];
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
  notificationOutbox: [],
});

class Store {
  state: DBState = empty();
  nextId = 1;
  bootstrapped = false;
  loaded = false;
  /** What the last successful transaction wrote (Postgres reports row counts). */
  lastCommit: CommitStats | null = null;
  private backend: PersistenceBackend = new MemoryBackend();
  private mutex: Promise<unknown> = Promise.resolve();

  async load(file: string | null) {
    await this.backend.close();
    this.loadSync(file);
  }

  /** Bootstrap is synchronous so every API route sees the restored state. */
  loadSync(file: string | null) {
    if (!file) {
      this.backend = new MemoryBackend();
      this.loaded = true;
      this.bootstrapped = false;
      return;
    }
    const backend = new JsonFileBackend(file, empty);
    const saved = backend.loadSync();
    // A newly configured file may be attached to an already-seeded store.
    // Preserve that state instead of silently clearing it.
    if (saved) {
      this.state = saved.state;
      this.nextId = saved.nextId;
    }
    this.backend = backend;
    this.loaded = true;
    this.bootstrapped = false;
  }

  /**
   * Attach an asynchronous backend (Postgres) and restore its state. Called
   * once at server start, before any request is served.
   */
  async open(backend: PersistenceBackend) {
    const previous = this.backend;
    const saved = await backend.load();
    await previous.close();
    this.state = saved?.state ?? empty();
    this.nextId = saved?.nextId ?? 1;
    this.backend = backend;
    this.loaded = true;
    this.bootstrapped = false;
  }

  /** Release the backend (connections, advisory lock); the store becomes memory-only. */
  async close() {
    const backend = this.backend;
    this.backend = new MemoryBackend();
    this.loaded = false;
    this.bootstrapped = false;
    await backend.close();
  }

  reset() {
    this.state = empty();
    this.nextId = 1;
    this.bootstrapped = false;
  }

  get persistence() {
    return {
      kind: this.backend.kind,
      survivesRestart: this.backend.survivesRestart,
    };
  }

  private snapshot() {
    return { state: this.state, nextId: this.nextId };
  }

  /** Used only during bootstrap, before any asynchronous transaction runs. */
  flushSync() {
    const backend = this.backend;
    if (backend instanceof JsonFileBackend) backend.persistSync(this.snapshot());
    else if (backend.kind === "postgres") {
      throw new Error("flushSync is not available with Postgres; changes are committed by db.tx.");
    }
  }

  /** Persist state changed outside a transaction. JSON writes are queued to avoid corruption. */
  flush(): Promise<void> {
    const backend = this.backend;
    if (backend instanceof JsonFileBackend) return backend.flush(this.snapshot());
    if (backend.kind === "memory") return Promise.resolve();
    return this.tx(() => undefined);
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
      const auditBefore = this.state.auditLog.length;
      try {
        const result = await fn();
        // Audit entries drive e-mail: queue them in this same commit.
        enqueueForTransaction(this.state, this.state.auditLog.slice(auditBefore));
        this.lastCommit = (await this.backend.commit(this.snapshot())) ?? null;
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

/** A fresh, empty state with every collection; backends use it to restore. */
export const emptyState = (): DBState => empty();
