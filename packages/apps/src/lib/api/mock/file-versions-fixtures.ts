import type { FileVersion } from "@/lib/versions/types";

/**
 * Mock-tier version history of one Docs file (Epic #2399), for Storybook and
 * tests until the server routes land. Newest `effectiveTime` first, as
 * `FileVersion/query` + `FileVersion/get` list them. Covers every label, a named version, an
 * offline checkpoint, a gap and the open head.
 */
export const mockFileVersionsNodeId = "fn-0123456789abcdef0123456789abcdef";

const ids = {
  current: "01JDV0A000000000000000000A",
  restored: "01JDV0A0000000000000000009",
  beforeRestore: "01JDV0A0000000000000000008",
  named: "01JDV0A0000000000000000007",
  offline: "01JDV0A0000000000000000006",
  afterGap: "01JDV0A0000000000000000005",
  gap: "01JDV0A0000000000000000004",
  edit: "01JDV0A0000000000000000003",
  genesis: "01JDV0A0000000000000000002",
} as const;

/** A version whose content read answers 409 `version_corrupt`. */
export const mockCorruptFileVersionId = ids.edit;

const base = {
  clientTime: null,
  savedBy: ["Ann Example"],
  editedBy: [],
  name: null,
  label: null,
  restoredFrom: null,
  gapAfter: false,
} satisfies Partial<FileVersion>;

export const mockFileVersions: FileVersion[] = [
  {
    ...base,
    versionId: ids.current,
    parentVersionIds: [ids.restored],
    effectiveTime: "2026-11-30T10:42:00.000Z",
    sealedAt: null,
    editedBy: ["Ann Example", "Ben Example"],
    sizeBytes: 126,
  },
  {
    ...base,
    versionId: ids.restored,
    parentVersionIds: [ids.beforeRestore],
    effectiveTime: "2026-11-30T10:30:00.000Z",
    sealedAt: "2026-11-30T10:30:00.000Z",
    label: "restored_from",
    restoredFrom: ids.named,
    sizeBytes: 91,
  },
  {
    ...base,
    versionId: ids.beforeRestore,
    parentVersionIds: [ids.named],
    effectiveTime: "2026-11-30T10:29:58.000Z",
    sealedAt: "2026-11-30T10:29:58.000Z",
    savedBy: ["Ben Example"],
    label: "before_restore",
    sizeBytes: 98,
  },
  {
    ...base,
    versionId: ids.named,
    parentVersionIds: [ids.offline],
    effectiveTime: "2026-11-29T16:00:00.000Z",
    sealedAt: "2026-11-29T16:00:00.000Z",
    name: "Sent to client (demo)",
    sizeBytes: 91,
  },
  {
    ...base,
    versionId: ids.offline,
    parentVersionIds: [ids.afterGap],
    effectiveTime: "2026-11-29T09:15:00.000Z",
    sealedAt: "2026-11-29T11:02:00.000Z",
    clientTime: "2026-11-29T09:15:00.000Z",
    savedBy: ["Ben Example"],
    label: "offline",
    sizeBytes: 79,
  },
  {
    ...base,
    versionId: ids.afterGap,
    parentVersionIds: [ids.gap],
    effectiveTime: "2026-11-28T12:00:00.000Z",
    sealedAt: "2026-11-28T12:00:00.000Z",
    label: "after_gap",
    sizeBytes: 61,
  },
  {
    ...base,
    versionId: ids.gap,
    parentVersionIds: [ids.edit],
    effectiveTime: "2026-11-27T17:00:00.000Z",
    sealedAt: "2026-11-27T17:00:00.000Z",
    gapAfter: true,
    sizeBytes: 42,
  },
  {
    ...base,
    versionId: ids.edit,
    parentVersionIds: [ids.genesis],
    effectiveTime: "2026-11-27T16:40:00.000Z",
    sealedAt: "2026-11-27T16:40:00.000Z",
    savedBy: ["Ben Example"],
    label: "before_overwrite",
    sizeBytes: 44,
  },
  {
    ...base,
    versionId: ids.genesis,
    parentVersionIds: [],
    effectiveTime: "2026-11-20T08:00:00.000Z",
    sealedAt: "2026-11-20T08:00:00.000Z",
    savedBy: [],
    label: "genesis",
    sizeBytes: 22,
  },
];

/** Content per version id, as the version blob download returns it. */
export const mockFileVersionContents: Record<string, string> = {
  [ids.current]:
    "# Launch plan\n\nWe ship in four steps.\n\n- Draft\n- Review\n- Translate\n- Publish\n\nOwner: Ann\nDeputy: Ben\nUpdated after the call.\n",
  [ids.restored]:
    "# Launch plan\n\nWe ship in three steps.\n\n- Draft\n- Review\n- Publish\n\nOwner: Ann\nDeputy: Ben\n",
  [ids.beforeRestore]:
    "# Launch plan\n\nWe ship in five steps.\n\n- Draft\n- Review\n- Translate\n- Print\n- Publish\n\nOwner: Ann\n",
  [ids.named]:
    "# Launch plan\n\nWe ship in three steps.\n\n- Draft\n- Review\n- Publish\n\nOwner: Ann\nDeputy: Ben\n",
  [ids.offline]:
    "# Launch plan\n\nWe ship in three steps.\n\n- Draft\n- Review\n- Publish\n\nOwner: Ann\n",
  [ids.afterGap]: "# Launch plan\n\nWe ship in steps.\n\n- Draft\n- Review\n- Publish\n",
  [ids.gap]: "# Launch plan\n\nWe ship in steps.\n\n- Draft\n",
  [ids.genesis]: "# Launch plan\n\nNotes.\n",
};
