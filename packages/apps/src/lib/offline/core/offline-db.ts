import Dexie, { type EntityTable, type Transaction } from "dexie";
import {
  memoryIndexedDbOptions,
  resetMemoryIndexedDbForTests,
} from "@/lib/offline/core/memory-indexeddb";
import type {
  OfflineDomainRegistration,
  OfflineMetaRow,
  OfflineOutboxRow,
  OfflineStoreSchema,
} from "@/lib/offline/core/types";
import {
  appForOfflineDomain,
  storagePolicy,
  type StorageApp,
} from "@/lib/offline/core/storage-policy";
import { announceMemoryTab } from "@/lib/offline/core/memory-tab-presence";
import { trackMemoryOutbox } from "@/lib/offline/core/unsaved-in-memory";
import {
  claimOfflineDomainVersions,
  CORE_OFFLINE_VERSION,
  releaseOfflineDomainVersions,
} from "@/lib/offline/core/offline-version-allocation";

export { CORE_OFFLINE_VERSION } from "@/lib/offline/core/offline-version-allocation";

/** Generic, app-agnostic tables every account database always has. */
const CORE_STORES: OfflineStoreSchema = {
  meta: "key",
  outbox: "id, domain, createdAt",
};

const domainRegistrations = new Map<string, OfflineDomainRegistration>();

/**
 * Register a domain's Dexie tables/versions. Call this at module load (a side
 * effect import) before any database is opened. Re-registering the same domain
 * replaces its previous entry and invalidates cached databases so a fresh open
 * picks up the new schema (useful under HMR/tests).
 */
export function registerOfflineDomainTables(registration: OfflineDomainRegistration): void {
  releaseOfflineDomainVersions(registration.domain);
  claimOfflineDomainVersions(registration);
  domainRegistrations.set(registration.domain, registration);
  dbCache.clear();
}

/**
 * Tables a registered domain currently owns: its versions merged in order, minus
 * tables a later version dropped. Empty for an unregistered domain.
 */
export function offlineDomainTableNames(domain: string): string[] {
  const registration = domainRegistrations.get(domain);
  if (!registration) return [];
  const merged: OfflineStoreSchema = {};
  for (const version of [...registration.versions].sort((a, b) => a.version - b.version)) {
    Object.assign(merged, version.stores);
  }
  return Object.entries(merged).flatMap(([name, spec]) => (spec === null ? [] : [name]));
}

type MergedVersionStep = {
  version: number;
  stores: OfflineStoreSchema;
  upgrades: NonNullable<OfflineDomainRegistration["versions"][number]["upgrade"]>[];
};

function collectVersionSteps(): MergedVersionStep[] {
  const byVersion = new Map<number, MergedVersionStep>();
  for (const registration of domainRegistrations.values()) {
    for (const version of registration.versions) {
      const step = byVersion.get(version.version) ?? {
        version: version.version,
        stores: {},
        upgrades: [],
      };
      step.stores = { ...step.stores, ...version.stores };
      if (version.upgrade) step.upgrades.push(version.upgrade);
      byVersion.set(version.version, step);
    }
  }
  return [...byVersion.values()].sort((a, b) => a.version - b.version);
}

function mergeSchema(base: OfflineStoreSchema, delta: OfflineStoreSchema): OfflineStoreSchema {
  // `null` stays in the schema: Dexie merges every version's stores, so only a
  // version that says `null` drops a table an earlier version declared.
  return { ...base, ...delta };
}

export class WgwOfflineDatabase extends Dexie {
  meta!: EntityTable<OfflineMetaRow, "key">;
  outbox!: EntityTable<OfflineOutboxRow, "id">;

  /** True for the in-memory twin an app in mode `off` uses: nothing reaches IndexedDB. */
  readonly inMemory: boolean;

  /** The app an in-memory database belongs to: each `off` app has its own, so keys never mix. */
  readonly app: StorageApp | null;

  constructor(accountKey: string, options: { inMemory?: boolean; app?: StorageApp } = {}) {
    super(
      options.inMemory
        ? `wgw-offline-memory-${accountKey}-${options.app ?? "shared"}`
        : `wgw-offline-${accountKey}`,
      options.inMemory ? memoryIndexedDbOptions() : undefined,
    );
    this.inMemory = options.inMemory === true;
    this.app = options.app ?? null;
    this.accountKey = accountKey;
    this.applyVersions();
  }

  readonly accountKey: string;

  private applyVersions(): void {
    let schema: OfflineStoreSchema = { ...CORE_STORES };
    this.version(CORE_OFFLINE_VERSION).stores(schema);

    for (const step of collectVersionSteps()) {
      schema = mergeSchema(schema, step.stores);
      const version = this.version(step.version).stores(schema);
      const upgrades = step.upgrades;
      if (upgrades.length > 0) {
        version.upgrade(async (tx: Transaction) => {
          for (const run of upgrades) {
            await run(tx);
          }
        });
      }
    }
  }
}

const dbCache = new Map<string, WgwOfflineDatabase>();

/**
 * The in-memory databases of apps in mode `off` (#2642). They are not part of `dbCache`: a
 * re-registration clears that cache, and a memory database dropped with it would lose the
 * changes it holds. Their rows go only through `clearMemoryOfflineDataForApp`.
 */
const memoryDbCache = new Map<string, WgwOfflineDatabase>();

/** Close cached account databases and drop them so the next open is fresh. */
export function resetOfflineDatabaseCache(): void {
  for (const db of dbCache.values()) {
    db.close();
  }
  dbCache.clear();
}

/** The durable database of an account, whatever the policy says. */
export function durableOfflineDbForAccount(accountKey: string): WgwOfflineDatabase {
  const cached = dbCache.get(accountKey);
  if (cached) return cached;
  const db = new WgwOfflineDatabase(accountKey);
  dbCache.set(accountKey, db);
  return db;
}

const memoryDbKey = (accountKey: string, app: StorageApp) => `${accountKey}\u0000${app}`;

/** The in-memory twin of an account's database for one app, created on first use. */
export function memoryOfflineDbForAccount(accountKey: string, app: StorageApp): WgwOfflineDatabase {
  const key = memoryDbKey(accountKey, app);
  const cached = memoryDbCache.get(key);
  if (cached) return cached;
  const db = new WgwOfflineDatabase(accountKey, { inMemory: true, app });
  memoryDbCache.set(key, db);
  trackMemoryOutbox(db);
  announceMemoryTab();
  return db;
}

/** Account keys that have an in-memory database in this tab. */
export function accountKeysWithMemoryDatabase(): string[] {
  return [...new Set([...memoryDbCache.values()].map((db) => db.accountKey))];
}

/** The in-memory databases this tab holds for an account, one per app in mode `off`. */
export function memoryOfflineDatabasesForAccount(accountKey: string): WgwOfflineDatabase[] {
  return [...memoryDbCache.values()].filter((db) => db.accountKey === accountKey);
}

/** Whether this domain's data lives in memory: its governing app is in mode `off`. */
export function isOfflineDomainInMemory(domain: string): boolean {
  const app = appForOfflineDomain(domain);
  return app !== null && storagePolicy(app).mode === "off";
}

/**
 * The database a domain reads and writes (#2642). The storage policy of the domain's governing
 * app picks the backend, so call sites name their domain and never branch on the mode: `off`
 * gets the in-memory twin, every other mode the durable database. Without a domain the durable
 * database is returned: only the cross-domain pieces (wipe, the account's own bookkeeping) ask
 * for that.
 */
export function offlineDbForAccount(accountKey: string, domain?: string): WgwOfflineDatabase {
  const app = domain === undefined ? null : appForOfflineDomain(domain);
  if (app !== null && storagePolicy(app).mode === "off") {
    return memoryOfflineDbForAccount(accountKey, app);
  }
  return durableOfflineDbForAccount(accountKey);
}

/** Table names a domain registered, in every version. */
export function offlineTableNamesForDomain(domain: string): string[] {
  const names = new Set<string>();
  for (const version of domainRegistrations.get(domain)?.versions ?? []) {
    for (const [table, spec] of Object.entries(version.stores)) {
      if (spec !== null) names.add(table);
    }
  }
  return [...names];
}

/** Tables a domain declared as holding local-only user data (see `OfflineDomainRegistration`). */
export function localOnlyTablesForDomain(domain: string): string[] {
  return [...(domainRegistrations.get(domain)?.localOnlyTables ?? [])];
}

/** Every registered domain, for the callers that walk a whole app. */
export function registeredOfflineDomains(): string[] {
  return [...domainRegistrations.keys()];
}

/** Every in-memory database this tab holds, one per account and app. */
export function memoryOfflineDatabases(): WgwOfflineDatabase[] {
  return [...memoryDbCache.values()];
}

export function offlineAccountKeyFromUsername(username: string): string {
  return username.trim().toLowerCase() || "default";
}

/** Clears domain registrations and cached databases. For unit tests only. */
export function resetOfflineDomainRegistrationsForTests(): void {
  domainRegistrations.clear();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
}

/** Closes and drops every in-memory database, and the content with them. For unit tests only. */
export function resetMemoryOfflineDatabasesForTests(): void {
  for (const db of memoryDbCache.values()) db.close();
  memoryDbCache.clear();
  resetMemoryIndexedDbForTests();
}
