import type { OfflineImportJobRow } from "@/lib/offline/import/import-schema";

/** What one browser step of a `client` job did with one item. */
export type ImportClientItemOutcome = {
  result: "imported" | "alreadyThere" | "tooLarge" | "failed";
  /** Shown in the view for a failed or too-large item. */
  message?: string;
};

export type ImportClientItemContext = {
  job: OfflineImportJobRow;
  index: number;
  file: Blob;
  fileName: string;
  signal: AbortSignal;
};

/**
 * What the queue knows about a kind of import. `server`: the file goes up
 * once and the server imports it in steps. `client`: the app's own code
 * handles one file per step in the browser. Apps and formats register kinds;
 * the queue core never names an app.
 */
export type ImportKindDefinition =
  | { shape: "server" }
  | {
      shape: "client";
      runItem: (context: ImportClientItemContext) => Promise<ImportClientItemOutcome>;
    };

const kinds = new Map<string, ImportKindDefinition>([
  ["vcard", { shape: "server" }],
  ["ics-events", { shape: "server" }],
  ["ics-tasks", { shape: "server" }],
]);

export function registerImportKind(kind: string, definition: ImportKindDefinition): void {
  kinds.set(kind, definition);
}

export function importKindDefinition(kind: string): ImportKindDefinition | undefined {
  return kinds.get(kind);
}

/** Drops a registered kind again. For unit tests only. */
export function unregisterImportKindForTests(kind: string): void {
  kinds.delete(kind);
}
