import * as Y from "yjs";
import { expectedMerge } from "./restore-fuzz-oracle";
import { chance, int, mulberry32, type Rng } from "./restore-fuzz-rng";

/**
 * The restore fuzz (ported from the restore spike, Epic #2399). Test support: the shapes
 * plug in their own edits and codec (`ShapeSim`), this file runs one seeded scenario:
 *
 * - 4 peers edit a document; online peers sync through a server doc after every step, and
 *   versions of the server text are recorded now and then.
 * - Up to three peers go offline at a random step and keep editing (also after the restore,
 *   which they cannot see). Peer 0 stays online and restores a random recorded version.
 * - Then everyone syncs, in two orders, and the result is checked.
 */

/** A unit of the oracle: a top-level block (Docs, text) or a row (Sheets), with its Yjs identity. */
export type FuzzUnit = { id: string; content: string };

export type ShapeSim = {
  name: string;
  initial(rng: Rng, tok: () => string): Uint8Array;
  edit(doc: Y.Doc, rng: Rng, tok: () => string): void;
  units(doc: Y.Doc): FuzzUnit[];
  tokensOf(content: string): string[];
  read(doc: Y.Doc): string;
  /** Seed a fresh doc from text with the app's own codec (for the round-trip check). */
  seed(doc: Y.Doc, text: string): void;
  /**
   * Token → the Yjs item its first character is in. A token whose item differs between two
   * docs was re-inserted (split, join, retype): a move, not new text. Optional.
   */
  tokenItems?(doc: Y.Doc): Map<string, string>;
  /** The restore under test: turn `doc` into `text`. */
  restore(doc: Y.Doc, text: string): void;
};

export type FuzzRunResult = {
  seed: number;
  offlineEdits: boolean;
  /** "Old version + offline edits" is defined for this run (and the codec round-trips). */
  wellDefined: boolean;
  codecMismatch: boolean;
  /** The restorer's doc reads back as the old version, before any sync. */
  restoreExact: boolean;
  /** No offline edits: the final doc reads back as the old version (null: there were some). */
  finalExactNoOffline: boolean | null;
  /** Defined runs: the final units equal "old + offline" (null: not defined). */
  wellDefinedExact: boolean | null;
  /** The two merge orders disagree. */
  diverged: boolean;
  /** Tokens the restore made appear twice (not counting split/join conflicts). */
  duplicated: number;
  /** Offline-typed tokens gone though their block/row survived the restore. */
  lostLive: number;
};

const docFrom = (update: Uint8Array, clientID?: number): Y.Doc => {
  const d = new Y.Doc();
  if (clientID !== undefined) d.clientID = clientID;
  Y.applyUpdate(d, update);
  return d;
};

function tokenCounts(sim: ShapeSim, units: FuzzUnit[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const u of units) for (const t of sim.tokensOf(u.content)) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

type Scenario = {
  server: Uint8Array;
  version: Uint8Array;
  offlineStates: Uint8Array[];
  base: number;
};

function simulate(sim: ShapeSim, seed: number): Scenario {
  const rng = mulberry32(seed);
  let n = 0;
  const tokFor = (p: number) => () => `${"abcd"[p]}x${n++}`;
  const server = docFrom(sim.initial(rng, () => `sx${n++}`));
  const base = ((seed % 40000) + 1) * 50_000;
  const peers = [0, 1, 2, 3].map((p) => docFrom(Y.encodeStateAsUpdate(server), base + p));
  const steps = int(rng, 30, 70);
  const offlineAt = [
    Infinity,
    ...[1, 2, 3].map(() => (chance(rng, 0.6) ? int(rng, 0, steps - 1) : Infinity)),
  ];
  const versions: Uint8Array[] = [Y.encodeStateAsUpdate(server)];
  for (let step = 0; step < steps; step += 1) {
    const p = int(rng, 0, 3);
    const peer = peers[p] as Y.Doc;
    const online = step < (offlineAt[p] as number);
    if (online) Y.applyUpdate(peer, Y.encodeStateAsUpdate(server, Y.encodeStateVector(peer)));
    for (let e = int(rng, 1, 3); e > 0; e -= 1) sim.edit(peer, rng, tokFor(p));
    if (online) Y.applyUpdate(server, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(server)));
    if (chance(rng, 0.25)) versions.push(Y.encodeStateAsUpdate(server));
  }
  const k = int(rng, 0, versions.length - 1);
  const offline = [1, 2, 3].filter((p) => Number.isFinite(offlineAt[p]));
  for (const p of offline)
    for (let e = int(rng, 0, 4); e > 0; e -= 1) sim.edit(peers[p] as Y.Doc, rng, tokFor(p));
  const scenario = {
    server: Y.encodeStateAsUpdate(server),
    version: versions[k] as Uint8Array,
    offlineStates: offline.map((p) => Y.encodeStateAsUpdate(peers[p] as Y.Doc)),
    base,
  };
  for (const doc of [server, ...peers]) doc.destroy();
  return scenario;
}

/** Merge the restorer's doc with every offline state, in both orders, and sync the two. */
function mergeBothWays(restored: Y.Doc, offlineStates: Uint8Array[]): { final: Y.Doc; alt: Y.Doc } {
  const final = docFrom(Y.encodeStateAsUpdate(restored));
  for (const s of offlineStates) Y.applyUpdate(final, s);
  const alt = new Y.Doc();
  for (const s of [...offlineStates].reverse()) Y.applyUpdate(alt, s);
  Y.applyUpdate(alt, Y.encodeStateAsUpdate(restored));
  // Yjs's text-format cleanup writes local deletes while merging: compare after a sync.
  Y.applyUpdate(alt, Y.encodeStateAsUpdate(final));
  Y.applyUpdate(final, Y.encodeStateAsUpdate(alt));
  return { final, alt };
}

export function runRestoreFuzz(sim: ShapeSim, seed: number): FuzzRunResult {
  const docs: Y.Doc[] = [];
  try {
    return runOnce(sim, seed, (doc) => {
      docs.push(doc);
      return doc;
    });
  } finally {
    for (const doc of docs) doc.destroy();
  }
}

function runOnce(sim: ShapeSim, seed: number, own: (doc: Y.Doc) => Y.Doc): FuzzRunResult {
  const { server: C, version, offlineStates, base } = simulate(sim, seed);
  const vDoc = own(docFrom(version));
  const vText = sim.read(vDoc);
  const vUnits = sim.units(vDoc);
  const cUnits = sim.units(own(docFrom(C)));
  const control = own(docFrom(C));
  for (const s of offlineStates) Y.applyUpdate(control, s);
  const ctrlUnits = sim.units(control);

  const roundTrip = own(new Y.Doc());
  sim.seed(roundTrip, vText);
  const codecMismatch =
    JSON.stringify(sim.units(roundTrip).map((u) => u.content)) !==
    JSON.stringify(vUnits.map((u) => u.content));

  const cIds = new Set(cUnits.map((u) => u.id));
  const ours = vUnits.map((u) => (cIds.has(u.id) ? u : { id: `v:${u.id}`, content: u.content }));
  const expected = expectedMerge(cUnits, ours, ctrlUnits);
  const offlineEdits = JSON.stringify(cUnits) !== JSON.stringify(ctrlUnits);

  const cTok = tokenCounts(sim, cUnits);
  const vTok = tokenCounts(sim, vUnits);
  const ctrlTok = tokenCounts(sim, ctrlUnits);
  const ctrlUnitOf = new Map<string, string>();
  for (const u of ctrlUnits) for (const t of sim.tokensOf(u.content)) ctrlUnitOf.set(t, u.id);
  const cUnitOf = new Map<string, string>();
  for (const u of cUnits) for (const t of sim.tokensOf(u.content)) cUnitOf.set(t, u.id);
  // Moved offline by split/join/retype (re-inserted text): a conflict, not the restore's doing.
  const movedOffline = new Set(
    [...ctrlUnitOf]
      .filter(
        ([t, u]) => (cUnitOf.has(t) && cUnitOf.get(t) !== u) || (!cUnitOf.has(t) && vTok.has(t)),
      )
      .map(([t]) => t),
  );
  // Also re-inserted in place (a split then a join in the same block): its item changed.
  if (sim.tokenItems) {
    const cItems = sim.tokenItems(own(docFrom(C)));
    for (const [t, item] of sim.tokenItems(control))
      if (cItems.has(t) && cItems.get(t) !== item) movedOffline.add(t);
  }
  const offlineIns = [...ctrlTok.keys()].filter((t) => !cTok.has(t) && !vTok.has(t));

  const restored = own(docFrom(C, base + 10));
  sim.restore(restored, vText);
  const restoreExact = sim.read(restored) === vText;
  const { final, alt } = mergeBothWays(restored, offlineStates);
  own(final);
  own(alt);
  const finalUnits = sim.units(final);
  const diverged =
    JSON.stringify(sim.units(alt).map((u) => u.content)) !==
    JSON.stringify(finalUnits.map((u) => u.content));
  const fTok = tokenCounts(sim, finalUnits);
  let duplicated = 0;
  for (const [t, c] of fTok)
    if (c > Math.max(1, ctrlTok.get(t) ?? 0) && !movedOffline.has(t)) duplicated += 1;
  const finalIds = new Set(finalUnits.map((u) => u.id));
  let lostLive = 0;
  for (const t of offlineIns)
    if (!fTok.has(t) && finalIds.has(ctrlUnitOf.get(t) as string)) lostLive += 1;

  const wellDefined = expected !== null && !codecMismatch;
  return {
    seed,
    offlineEdits,
    wellDefined,
    codecMismatch,
    restoreExact,
    finalExactNoOffline: offlineEdits ? null : sim.read(final) === vText,
    wellDefinedExact: wellDefined
      ? JSON.stringify(finalUnits.map((u) => u.content)) === JSON.stringify(expected)
      : null,
    diverged,
    duplicated,
    lostLive,
  };
}

export type FuzzSummary = {
  runs: number;
  restoreExact: number;
  noOfflineExact: number;
  noOfflineRuns: number;
  wellDefinedExact: number;
  wellDefinedRuns: number;
  diverged: number;
  duplicatedRuns: number;
  duplicatedSeeds: number[];
  divergedSeeds: number[];
  notExactSeeds: number[];
};

export function summarizeFuzz(results: readonly FuzzRunResult[]): FuzzSummary {
  const count = (f: (r: FuzzRunResult) => boolean) => results.filter(f).length;
  return {
    runs: results.length,
    restoreExact: count((r) => r.restoreExact),
    noOfflineExact: count((r) => r.finalExactNoOffline === true),
    noOfflineRuns: count((r) => r.finalExactNoOffline !== null),
    wellDefinedExact: count((r) => r.wellDefinedExact === true),
    wellDefinedRuns: count((r) => r.wellDefinedExact !== null),
    diverged: count((r) => r.diverged),
    duplicatedRuns: count((r) => r.duplicated > 0),
    duplicatedSeeds: results.filter((r) => r.duplicated > 0).map((r) => r.seed),
    divergedSeeds: results.filter((r) => r.diverged).map((r) => r.seed),
    notExactSeeds: results.filter((r) => r.wellDefinedExact === false).map((r) => r.seed),
  };
}

/** Runs per shape: 1,000 in CI (plan.md, Chunk B); `RESTORE_FUZZ_RUNS` overrides. */
export function fuzzRunCount(env: Record<string, string | undefined>): number {
  const runs = Number(env.RESTORE_FUZZ_RUNS ?? 1000);
  return Number.isFinite(runs) && runs > 0 ? Math.floor(runs) : 1000;
}

/** First seed: `RESTORE_FUZZ_SEED` (default 1), to run more seeds in shards. */
export function fuzzFirstSeed(env: Record<string, string | undefined>): number {
  const seed = Number(env.RESTORE_FUZZ_SEED ?? 1);
  return Number.isFinite(seed) ? Math.floor(seed) : 1;
}
