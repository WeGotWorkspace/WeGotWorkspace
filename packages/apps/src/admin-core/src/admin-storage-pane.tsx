import { useCallback, useEffect, useState } from "react";
import { HardDrive, Layers, RefreshCw } from "lucide-react";
import { IconActionButton } from "@/admin-core/src/admin-workspace-widgets";
import { Tag } from "@/tag/src/tag";
import { FieldLabelRow } from "@/ui/field-label-row";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import type { AdminAPIOperations, AdminStorage, AdminStorageKind } from "@/lib/models/admin-types";

const KIND_LABEL: Record<AdminStorageKind, string> = {
  images: "Images",
  video: "Video",
  documents: "Documents",
  spreadsheets: "Spreadsheets",
  other: "Other",
};

function fileCountLabel(count: number): string {
  return `${count.toLocaleString("en")} ${count === 1 ? "file" : "files"}`;
}

/** Splits "4.2 GB" into the number and its unit, so the unit can sit smaller beside it. */
function splitBytes(bytes: number): { value: string; unit: string } {
  const [value = "0", unit = "B"] = formatBytesCompact(bytes).split(" ");
  return { value, unit };
}

export type AdminStoragePaneProps = {
  operations?: Pick<AdminAPIOperations, "fetchStorage">;
  /** Already-loaded numbers (stories, tests); skips the fetch. */
  storage?: AdminStorage;
  /**
   * Show "of X available". Only where the free space is the install's own (Docker, Helm):
   * on shared hosting the disk is the host's, so the number would mislead.
   */
  showCapacity?: boolean;
};

export function AdminStoragePane({
  operations,
  storage: initial,
  showCapacity = false,
}: AdminStoragePaneProps) {
  const [storage, setStorage] = useState<AdminStorage | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const fetchStorage = operations?.fetchStorage;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!fetchStorage) return;
      setLoading(true);
      try {
        const next = await fetchStorage({ signal });
        setStorage(next);
        setFailed(false);
      } catch {
        if (!signal?.aborted) setFailed(true);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [fetchStorage],
  );

  useEffect(() => {
    if (initial) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [initial, load]);

  if (!storage) {
    return (
      <WorkspacePageSection title="Used" icon={<HardDrive aria-hidden />}>
        <FieldLabelRow
          layout="inline"
          label={failed ? "Could not read storage" : "Reading storage"}
          description={
            failed
              ? "The file index did not answer. Try again in a moment."
              : "Adding up the file index."
          }
        >
          {failed ? (
            <IconActionButton label="Try again" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="size-4" />
            </IconActionButton>
          ) : null}
        </FieldLabelRow>
      </WorkspacePageSection>
    );
  }

  const used = splitBytes(storage.usedBytes);
  // The most room Drive can still grow into: what it holds plus what the disk has left.
  const capacity =
    !showCapacity || storage.diskFreeBytes === null
      ? null
      : storage.usedBytes + storage.diskFreeBytes;
  const scale = capacity ?? storage.usedBytes;
  const largest = Math.max(1, ...storage.kinds.map((row) => row.bytes));
  const share = (bytes: number) => (scale > 0 ? (bytes / scale) * 100 : 0);

  return (
    <>
      <WorkspacePageSection
        title="Used"
        icon={<HardDrive aria-hidden />}
        action={
          fetchStorage ? (
            <IconActionButton
              label="Refresh storage"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className="size-4" />
            </IconActionButton>
          ) : undefined
        }
      >
        {failed ? (
          <FieldLabelRow
            layout="inline"
            label="Could not read storage"
            description="The file index did not answer. Try again in a moment."
          >
            {null}
          </FieldLabelRow>
        ) : null}
        <div className="admin-storage-summary">
          <p className="admin-storage-total">
            <span className="admin-storage-total__value">{used.value}</span>{" "}
            <span className="admin-storage-total__unit">{used.unit}</span>
            <span className="admin-storage-total__of">
              {capacity === null
                ? ` in ${fileCountLabel(storage.fileCount)}`
                : ` of ${formatBytesCompact(capacity)} available`}
            </span>
          </p>
          <div
            className="admin-storage-bar"
            role="img"
            aria-label={`${formatBytesCompact(storage.usedBytes)} used, by kind`}
          >
            {storage.kinds.map((row) =>
              row.bytes > 0 ? (
                <span
                  key={row.kind}
                  className="admin-storage-bar__part"
                  data-kind={row.kind}
                  style={{ width: `${share(row.bytes)}%` }}
                />
              ) : null,
            )}
          </div>
          <ul className="admin-storage-legend">
            {storage.kinds.map((row) => (
              <li key={row.kind}>
                <span className="admin-storage-dot" data-kind={row.kind} aria-hidden />
                {KIND_LABEL[row.kind]}
              </li>
            ))}
          </ul>
        </div>
      </WorkspacePageSection>

      <WorkspacePageSection title="By kind" icon={<Layers aria-hidden />}>
        {storage.kinds.map((row) => (
          <FieldLabelRow
            key={row.kind}
            layout="inline"
            label={KIND_LABEL[row.kind]}
            labelAccessory={<Tag label={row.fileCount.toLocaleString("en")} />}
            icon={<span className="admin-storage-dot" data-kind={row.kind} aria-hidden />}
          >
            <span className="admin-storage-row-value">
              <span className="admin-storage-meter" aria-hidden>
                <span
                  className="admin-storage-meter__fill"
                  data-kind={row.kind}
                  style={{ width: `${(row.bytes / largest) * 100}%` }}
                />
              </span>
              <span className="admin-storage-size">{formatBytesCompact(row.bytes)}</span>
            </span>
          </FieldLabelRow>
        ))}
      </WorkspacePageSection>
    </>
  );
}
