import * as Y from "yjs";
import { expectedMerge } from "./oracle";
import { chance, int, mulberry32 } from "./rng";
import type { ShapeSim, Strategy, Unit } from "./sims";

/**
 * One fuzz run (spike 10 style, for restore):
 * 4 peers edit a document; online peers sync through the server after every step, and
 * versions of the server text are recorded now and then. Up to three peers go offline at a
 * random step and keep editing (also after the restore, which they cannot see). Peer 0 stays
 * online and restores a random recorded version. Then everyone syncs.
 *
 * The history and the offline edits are simulated once; every strategy restores on its own
 * copy of the live state and is merged with the same offline states, so strategies are compared
 * on identical inputs. The control (no restore) is the live state merged with the offline states.
 */
export const STRATEGIES: Strategy[] = [
  "rebuild",
  "identity",
  "identitySim",
  "identityIds",
  "reconcile",
];

export type StrategyResult = {
  restoreExact: boolean; // the restorer's doc reads back as the old version, before sync
  finalExactNoOffline: boolean | null; // no offline edits: final reads back as the old version
  wellDefinedExact: boolean | null; // expectation defined: final units equal "old + offline"
  diverged: boolean;
  duplicated: number;
  dupMoved: number; // duplicated, but the token was moved by an offline split/join (a conflict)
  lost: number;
  lostLive: number; // of lost: its block/row still exists after the restore (no structural excuse)
  lostConflict: number; // the restore changed the same cell (LWW picked the restore)
  dropped: number;
  resurrected: number;
  resurrectedMoved: number; // the token sits in another block/row in the old version than now
  missing: number;
  missingConflict: number; // the restore edited a unit that an offline peer deleted
  leftover: number;
  ms: number;
};

export type RunResult = {
  seed: number;
  offlinePeers: number;
  offlineEdits: boolean;
  wellDefined: boolean;
  codecMismatch: boolean;
  versionAge: number;
  results: Record<Strategy, StrategyResult>;
};

const docFrom = (update: Uint8Array, clientID?: number): Y.Doc => {
  const d = new Y.Doc();
  if (clientID !== undefined) d.clientID = clientID;
  Y.applyUpdate(d, update);
  return d;
};

function tokenCounts(sim: ShapeSim, units: Unit[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const u of units) for (const t of sim.tokensOf(u.content)) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

export type Trace = {
  c: Unit[];
  v: Unit[];
  ctrl: Unit[];
  expected: string[] | null;
  final: Partial<Record<Strategy, Unit[]>>;
  lost: Partial<Record<Strategy, string[]>>;
  resurrected: Partial<Record<Strategy, string[]>>;
  missing: Partial<Record<Strategy, string[]>>;
  dups: Partial<Record<Strategy, string[]>>;
};

export function runOne(
  sim: ShapeSim,
  seed: number,
  strategies: Strategy[] = STRATEGIES,
  trace?: Trace,
): RunResult {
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
    for (let e = int(rng, 1, 3); e > 0; e -= 1) sim.edit(peer, rng, tokFor(p), !online);
    if (online) Y.applyUpdate(server, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(server)));
    if (chance(rng, 0.25)) versions.push(Y.encodeStateAsUpdate(server));
  }
  const C = Y.encodeStateAsUpdate(server);
  const k = int(rng, 0, versions.length - 1);
  const offline = [1, 2, 3].filter((p) => Number.isFinite(offlineAt[p]));
  for (const p of offline)
    for (let e = int(rng, 0, 4); e > 0; e -= 1) sim.edit(peers[p] as Y.Doc, rng, tokFor(p), true);
  const offlineStates = offline.map((p) => Y.encodeStateAsUpdate(peers[p] as Y.Doc));

  const vDoc = docFrom(versions[k] as Uint8Array);
  const vText = sim.read(vDoc);
  const vUnits = sim.units(vDoc);
  const cUnits = sim.units(docFrom(C));
  const control = docFrom(C);
  for (const s of offlineStates) Y.applyUpdate(control, s);
  const ctrlUnits = sim.units(control);

  const rt = new Y.Doc();
  sim.seed(rt, vText);
  const codecMismatch =
    JSON.stringify(sim.units(rt).map((u) => u.content)) !==
    JSON.stringify(vUnits.map((u) => u.content));

  const cIds = new Set(cUnits.map((u) => u.id));
  const vIds = new Set(vUnits.map((u) => u.id));
  const ours = vUnits.map((u) => (cIds.has(u.id) ? u : { id: `v:${u.id}`, content: u.content }));
  const expected = expectedMerge(cUnits, ours, ctrlUnits);
  const offlineEdits = JSON.stringify(cUnits) !== JSON.stringify(ctrlUnits);

  const cTok = tokenCounts(sim, cUnits);
  const vTok = tokenCounts(sim, vUnits);
  const ctrlTok = tokenCounts(sim, ctrlUnits);
  const ctrlUnitOf = new Map<string, string>();
  for (const u of ctrlUnits) for (const t of sim.tokensOf(u.content)) ctrlUnitOf.set(t, u.id);
  // Typed offline (a token the old version has was moved there, not typed: see movedOffline).
  const offlineIns = [...ctrlTok.keys()].filter((t) => !cTok.has(t) && !vTok.has(t));
  const offlineDel = new Set([...cTok.keys()].filter((t) => !ctrlTok.has(t)));
  const offlineInsSet = new Set(offlineIns);
  const droppedUnits = new Set([...cIds].filter((id) => !vIds.has(id)));
  const ctrlIds = new Set(ctrlUnits.map((u) => u.id));
  const cUnitOf = new Map<string, string>();
  for (const u of cUnits) for (const t of sim.tokensOf(u.content)) cUnitOf.set(t, u.id);
  const vUnitOf = new Map<string, string>();
  for (const u of vUnits) for (const t of sim.tokensOf(u.content)) vUnitOf.set(t, u.id);
  // Moved offline: split/join/retype re-insert text. A token is unique when minted, so one that
  // shows up offline in another block, or offline-"inserted" while the old version has it, moved.
  const movedOffline = new Set(
    [...ctrlUnitOf]
      .filter(
        ([t, u]) => (cUnitOf.has(t) && cUnitOf.get(t) !== u) || (!cUnitOf.has(t) && vTok.has(t)),
      )
      .map(([t]) => t),
  );
  // Sheets: the cell (row id, column) a token sits in, per side.
  const cellsOf = (units: Unit[]) => {
    const m = new Map<string, string[]>();
    if (sim.name === "sheets")
      for (const u of units) m.set(u.id, JSON.parse(u.content) as string[]);
    return m;
  };
  const cCells = cellsOf(cUnits);
  const vCells = cellsOf(vUnits);
  const ctrlCells = cellsOf(ctrlUnits);
  const restoreChangedCell = (t: string): boolean => {
    const row = ctrlUnitOf.get(t) as string;
    const col = (ctrlCells.get(row) ?? []).indexOf(t);
    const c = cCells.get(row);
    const v = vCells.get(row);
    return col >= 0 && c !== undefined && v !== undefined && c[col] !== v[col];
  };

  if (trace)
    Object.assign(trace, {
      c: cUnits,
      v: vUnits,
      ctrl: ctrlUnits,
      expected,
      final: {},
      lost: {},
      resurrected: {},
      missing: {},
      dups: {},
    });
  const results = {} as Record<Strategy, StrategyResult>;
  strategies.forEach((strategy, si) => {
    const r = docFrom(C, base + 10 + si);
    const t0 = performance.now();
    sim.strategies[strategy](r, vText, C, vUnits);
    const ms = performance.now() - t0;
    const restoreExact = sim.read(r) === vText;
    const final = docFrom(Y.encodeStateAsUpdate(r));
    for (const s of offlineStates) Y.applyUpdate(final, s);
    const alt = new Y.Doc();
    for (const s of [...offlineStates].reverse()) Y.applyUpdate(alt, s);
    Y.applyUpdate(alt, Y.encodeStateAsUpdate(r));
    // Merging in either order must converge once both replicas exchanged what they have
    // (Yjs's text-format cleanup writes local deletes while merging, so compare after a sync).
    Y.applyUpdate(alt, Y.encodeStateAsUpdate(final));
    Y.applyUpdate(final, Y.encodeStateAsUpdate(alt));
    const finalUnits = sim.units(final);
    const diverged =
      JSON.stringify(sim.units(alt).map((u) => u.content)) !==
      JSON.stringify(finalUnits.map((u) => u.content));
    if (diverged && process.env.DBG_DIVERGE)
      console.log(
        "DIVERGED\n" +
          sim
            .units(alt)
            .map((u) => u.content)
            .join("\n") +
          "\n---\n" +
          finalUnits.map((u) => u.content).join("\n"),
      );
    const fTok = tokenCounts(sim, finalUnits);
    if (trace) {
      trace.final[strategy] = finalUnits;
      trace.lost[strategy] = [];
      trace.resurrected[strategy] = [...offlineDel].filter((t) => vTok.has(t) && fTok.has(t));
      trace.missing[strategy] = [...vTok.keys()].filter((t) => !offlineDel.has(t) && !fTok.has(t));
      trace.dups[strategy] = [...fTok]
        .filter(([t, c]) => c > Math.max(1, ctrlTok.get(t) ?? 0))
        .map(([t]) => t);
    }
    let duplicated = 0;
    let dupMoved = 0;
    // Only duplicates the restore added: concurrent split/join can already duplicate without one.
    for (const [t, c] of fTok)
      if (c > Math.max(1, ctrlTok.get(t) ?? 0))
        if (movedOffline.has(t)) dupMoved += 1;
        else duplicated += 1;
    let lost = 0;
    let lostLive = 0;
    const finalIds = new Set(finalUnits.map((u) => u.id));
    let lostConflict = 0;
    let dropped = 0;
    for (const t of offlineIns) {
      if (fTok.has(t)) continue;
      if (droppedUnits.has(ctrlUnitOf.get(t) as string)) dropped += 1;
      else if (restoreChangedCell(t)) lostConflict += 1;
      else {
        lost += 1;
        if (finalIds.has(ctrlUnitOf.get(t) as string)) lostLive += 1;
        trace?.lost[strategy]?.push(t);
      }
    }
    let resurrected = 0;
    let resurrectedMoved = 0;
    for (const t of offlineDel)
      if (vTok.has(t) && fTok.has(t))
        if (vUnitOf.get(t) !== cUnitOf.get(t)) resurrectedMoved += 1;
        else resurrected += 1;
    let missing = 0;
    let missingConflict = 0;
    for (const t of vTok.keys()) {
      if (offlineDel.has(t) || fTok.has(t)) continue;
      const unit = vUnitOf.get(t) as string;
      const col = (vCells.get(unit) ?? []).indexOf(t);
      const offlineChangedCell =
        col >= 0 &&
        cCells.has(unit) &&
        ctrlCells.has(unit) &&
        cCells.get(unit)![col] !== ctrlCells.get(unit)![col];
      if ((cIds.has(unit) && !ctrlIds.has(unit)) || offlineChangedCell) missingConflict += 1;
      else missing += 1;
    }
    let leftover = 0;
    for (const t of fTok.keys()) {
      if (vTok.has(t) || offlineInsSet.has(t)) continue;
      const unit = ctrlUnitOf.get(t);
      if (unit !== undefined && !cIds.has(unit)) continue; // moved offline into a new block
      if (movedOffline.has(t)) continue; // moved offline (join/split) out of a block the restore removed
      leftover += 1;
      if (process.env.DBG_LEFTOVER)
        console.log("LEFTOVER", t, "ctrlUnit", unit, "inC", cTok.has(t));
    }
    results[strategy] = {
      restoreExact,
      finalExactNoOffline: offlineEdits ? null : sim.read(final) === vText,
      wellDefinedExact:
        expected && !codecMismatch
          ? JSON.stringify(finalUnits.map((u) => u.content)) === JSON.stringify(expected)
          : null,
      ...(process.env.DBG_WD &&
      expected &&
      !codecMismatch &&
      JSON.stringify(finalUnits.map((u) => u.content)) !== JSON.stringify(expected)
        ? (console.log(
            "WD-EXPECTED\n" +
              expected.join("\n") +
              "\nWD-FINAL\n" +
              finalUnits.map((u) => u.content).join("\n"),
          ),
          {})
        : {}),
      diverged,
      duplicated,
      dupMoved,
      lost,
      lostLive,
      lostConflict,
      dropped,
      resurrected,
      resurrectedMoved,
      missing,
      missingConflict,
      leftover,
      ms,
    };
  });
  return {
    seed,
    offlinePeers: offline.length,
    offlineEdits,
    wellDefined: expected !== null && !codecMismatch,
    codecMismatch,
    versionAge: versions.length - 1 - k,
    results,
  };
}
