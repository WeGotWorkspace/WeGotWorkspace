import type { FileVersion } from "@/lib/versions/types";

/**
 * The history panel's list as data (Epic #2399, spec § UI behaviour): the open
 * head as "Current", then groups per day and part of the day, gap notes between them, and per row
 * its author, label and whether it can be opened. Pure, so the panel only renders.
 */

/** Parts of the day a group heading names ("Yesterday · Late afternoon"), local time. */
export type VersionDaypart =
  | "lateNight"
  | "earlyMorning"
  | "morning"
  | "earlyAfternoon"
  | "lateAfternoon"
  | "evening"
  | "lateEvening";

/** Start hour of each part, in order: 0–6 late night … 21–24 late evening. */
const DAYPARTS: Array<[number, VersionDaypart]> = [
  [21, "lateEvening"],
  [18, "evening"],
  [15, "lateAfternoon"],
  [12, "earlyAfternoon"],
  [9, "morning"],
  [6, "earlyMorning"],
  [0, "lateNight"],
];

export function versionDaypart(ms: number): VersionDaypart {
  const hour = new Date(ms).getHours();
  return DAYPARTS.find(([from]) => hour >= from)?.[1] ?? "lateNight";
}

/** One group per local day and part of the day. */
function groupBucket(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${versionDaypart(ms)}`;
}

export type VersionHistoryFilter = "all" | "named";

export type VersionRow = {
  version: FileVersion;
  time: number;
  /** "Ann, Ben", or "Unknown" when the version has no author. */
  authors: string[];
  label: VersionRowLabel | null;
  /** Its content can be read now (online, or cached on this device). */
  available: boolean;
};

export type VersionRowLabel =
  | { kind: "restored_from"; time: number | null; name: string | null }
  | { kind: "offline" }
  | { kind: "before_overwrite" }
  | { kind: "before_restore" }
  | { kind: "genesis" };

export type VersionGroup = {
  kind: "group";
  key: string;
  /** Oldest and newest version time in the group. */
  start: number;
  end: number;
  daypart: VersionDaypart;
  people: string[];
  rows: VersionRow[];
};

export type VersionGap = { kind: "gap"; key: string; from: number; to: number | null };

export type VersionHistoryList = {
  current: VersionRow | null;
  entries: Array<VersionGroup | VersionGap>;
  /** Every row in order, the head first: for the oldest-version check and keyboard order. */
  rows: VersionRow[];
};

export const UNKNOWN_AUTHOR = "Unknown";

export function versionAuthors(version: FileVersion): string[] {
  if (version.editedBy.length > 0) return version.editedBy;
  if (version.savedBy.length > 0) return version.savedBy;
  return [UNKNOWN_AUTHOR];
}

function versionTime(version: FileVersion): number {
  const ms = Date.parse(version.effectiveTime);
  return Number.isNaN(ms) ? 0 : ms;
}

function rowLabel(version: FileVersion, byId: Map<string, FileVersion>): VersionRowLabel | null {
  switch (version.label) {
    case "restored_from": {
      const source = version.restoredFrom ? byId.get(version.restoredFrom) : undefined;
      return {
        kind: "restored_from",
        time: source ? versionTime(source) : null,
        name: source?.name ?? null,
      };
    }
    case "offline":
      return { kind: "offline" };
    case "before_overwrite":
      return { kind: "before_overwrite" };
    case "before_restore":
      return { kind: "before_restore" };
    case "genesis":
      return { kind: "genesis" };
    default:
      return null;
  }
}

export function buildVersionHistoryList(input: {
  versions: readonly FileVersion[];
  filter: VersionHistoryFilter;
  /** False while offline and the version's content is not cached. */
  isAvailable: (versionId: string) => boolean;
}): VersionHistoryList {
  const byId = new Map(input.versions.map((v) => [v.versionId, v] as const));
  const toRow = (version: FileVersion): VersionRow => ({
    version,
    time: versionTime(version),
    authors: versionAuthors(version),
    label: rowLabel(version, byId),
    available: input.isAvailable(version.versionId),
  });

  const head = input.versions[0]?.sealedAt === null ? input.versions[0] : null;
  // With no open head (just named, or no write since), the newest version is what the
  // file holds now: it is "Current" and stays in the list too.
  const newest = input.versions[0];
  const current = head ? toRow(head) : newest ? toRow(newest) : null;
  const sealed = (head ? input.versions.slice(1) : input.versions).filter(
    (v) => input.filter === "all" || v.name !== null,
  );

  const entries: Array<VersionGroup | VersionGap> = [];
  let group: VersionGroup | null = null;
  // Newest first: a gap after version V sits between V and the version above it.
  let newerTime: number | null = head ? (current?.time ?? null) : null;
  for (const version of sealed) {
    const row = toRow(version);
    const breaksGroup =
      group === null || groupBucket(group.start) !== groupBucket(row.time) || version.gapAfter;
    if (version.gapAfter && input.filter === "all") {
      entries.push({ kind: "gap", key: `gap-${version.versionId}`, from: row.time, to: newerTime });
    }
    if (breaksGroup) {
      group = {
        kind: "group",
        key: `group-${version.versionId}`,
        start: row.time,
        end: row.time,
        daypart: versionDaypart(row.time),
        people: [],
        rows: [],
      };
      entries.push(group);
    }
    if (!group) continue;
    group.rows.push(row);
    group.start = row.time;
    for (const name of row.authors) if (!group.people.includes(name)) group.people.push(name);
    newerTime = row.time;
  }

  const rows = [
    ...(head && current ? [current] : []),
    ...entries.flatMap((e) => (e.kind === "group" ? e.rows : [])),
  ];
  return { current, entries, rows };
}

/** The version listed right below this one (older), for "Compare with previous". */
export function previousVersionId(
  versions: readonly FileVersion[],
  versionId: string,
): string | null {
  const index = versions.findIndex((v) => v.versionId === versionId);
  if (index < 0) return null;
  return versions[index + 1]?.versionId ?? null;
}
