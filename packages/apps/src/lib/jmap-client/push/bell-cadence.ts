/**
 * The doorbell's slow class from the server (#2523 sections 2–3 and 8, #2984): a push answer
 * may carry `X-WGW-Bell-Cadence: v=1; mesh=<ms>`. While this browser is linked to every other
 * user in its rooms, the transport waits `mesh` between regular reads instead of
 * `retry × 5/3`. The server sends it only on the `shared` traffic profile (15 s); a server that
 * sends nothing leaves the built-in pace (`App\Support\BellCadence`).
 *
 * The client does not trust the number: it is clamped to [1 s, 45 s] and never below `retry`
 * (the transport applies the second rule). A different `v`, a junk value or a missing key
 * means "no slow class".
 */
export const BELL_CADENCE_HEADER = "X-WGW-Bell-Cadence";

/** Below the 60 s peer timeout minus one round (#2523 rule 2). */
export const MAX_BELL_MESH_MS = 45_000;
const MIN_BELL_MESH_MS = 1_000;

export type BellCadence = { meshMs: number };

export function parseBellCadence(value: string | null | undefined): BellCadence | null {
  if (!value) return null;
  const fields = new Map<string, string>();
  for (const part of value.split(";")) {
    const [key, raw] = part.split("=", 2).map((s) => s.trim().toLowerCase());
    if (key && raw !== undefined) fields.set(key, raw);
  }
  if (fields.get("v") !== "1") return null;
  const mesh = fields.get("mesh");
  if (mesh === undefined || !/^\d{1,7}$/.test(mesh)) return null;
  return { meshMs: Math.min(MAX_BELL_MESH_MS, Math.max(MIN_BELL_MESH_MS, Number(mesh))) };
}
