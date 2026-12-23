/**
 * What this device keeps of the synced data, per app (#2642).
 *
 * One policy gates every write of synced user data to the device. It lives in
 * localStorage under `wgw.device.`, outside the `wgw.offline.` prefix that a
 * sign-out wipes, so it survives every sign-out. It is per browser profile,
 * never per account and never on the server.
 */

// Relative: the live e2e specs load this module outside the app's `@/` alias.
import { LOGGED_OUT_MARKER_KEY, readLoggedOutMarker } from "../../api/wgw/logged-out-marker";

export type StorageMode = "full" | "lean" | "off";
export type DeviceProfile = "own" | "shared";

export const STORAGE_APPS = [
  "drive",
  "docs",
  "notes",
  "tasks",
  "contacts",
  "calendar",
  "chat",
  "mail",
] as const;
export type StorageApp = (typeof STORAGE_APPS)[number];

/** Drive and Docs download file bodies in the background; this is their budget. */
export type BodySyncBudget = {
  autoBodySync: boolean;
  maxFileSizeBytes: number;
};

/** How far back previews of one mailbox are kept on this device (#401, decided 2026-12-17). */
export type MailPreviewWindow = "1y" | "2y" | "5y" | "10y" | "all";
/** How far back whole messages (bodies, never attachments) are kept. */
export type MailFullWindow = "1m" | "3m" | "1y" | "all";
export type MailWindows = { previews: MailPreviewWindow; full: MailFullWindow };
export const MAIL_PREVIEW_WINDOWS: readonly MailPreviewWindow[] = ["1y", "2y", "5y", "10y", "all"];
export const MAIL_FULL_WINDOWS: readonly MailFullWindow[] = ["1m", "3m", "1y", "all"];
export const DEFAULT_PERSONAL_MAIL_WINDOWS: MailWindows = { previews: "all", full: "3m" };
export const DEFAULT_TEAM_MAIL_WINDOWS: MailWindows = { previews: "1y", full: "1m" };

export type StoragePolicy = {
  app: StorageApp;
  mode: StorageMode;
  profile: DeviceProfile | null;
  /** Null for an app that has no budget yet. */
  budget: BodySyncBudget | null;
};

export type StoragePolicyState = {
  version: 1;
  /** Null until the device has been asked ("own device or shared device?"). */
  profile: DeviceProfile | null;
  modes: Partial<Record<StorageApp, StorageMode>>;
  budgets: Partial<Record<"drive" | "docs", BodySyncBudget>>;
  /** Mail keeps its budget per mailbox, keyed `mail:<mailbox id>`; absent means the defaults. */
  mailboxes?: Record<string, MailWindows>;
  /**
   * What this release last wrote to the old key. The old key is read by the previous
   * release, which can keep running in another tab; a value that differs from this
   * mirror was written by that release and is adopted into the budgets.
   */
  legacyMirror?: LegacyContentSettings;
  /**
   * Read only, never stored in the policy: a fresh sign-in on a device without a profile is
   * waiting for the answer to "Whose device is this?" (`DEVICE_ANSWER_PENDING_KEY`). Until then
   * nothing is saved, as on a shared device.
   */
  pendingAnswer?: boolean;
};

type LegacyContentSettings = { contentSyncEnabled: boolean; maxFileSizeBytes: number };

export const STORAGE_POLICY_KEY = "wgw.device.storagePolicy";
/** Set by a fresh sign-in on a device with no profile; cleared by the answer. */
export const DEVICE_ANSWER_PENDING_KEY = "wgw.device.answerPending";
/** Read by the previous release; kept for one release so an old bundle still works (#2756). */
export const LEGACY_DEVICE_SETTINGS_KEY = "wgw.offline.deviceContentSettings";

export const DEFAULT_MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_BODY_SYNC_BUDGET: BodySyncBudget = {
  autoBodySync: true,
  maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_BYTES,
};

/** The app whose policy governs each registered offline domain. */
const DOMAIN_APP: Record<string, StorageApp> = {
  drive: "drive",
  docs: "docs",
  notes: "notes",
  tasks: "tasks",
  contacts: "contacts",
  calendars: "calendar",
  "meet-chat": "chat",
  // Versions belong to the document they version; Docs governs until Notes versions exist.
  versions: "docs",
  // Meta-only domains: the cached thread of a Task, Note or file comment belongs to Chat's
  // conversation budget, and the team display names serve the Drive and Docs listings.
  threads: "chat",
  "team-labels": "drive",
  mail: "mail",
};

export function appForOfflineDomain(domain: string): StorageApp | null {
  return DOMAIN_APP[domain] ?? null;
}

type Listener = (state: StoragePolicyState) => void;
const listeners = new Set<Listener>();

function isMode(value: unknown): value is StorageMode {
  return value === "full" || value === "lean" || value === "off";
}

function normalizeBudget(raw: unknown): BodySyncBudget {
  const base = DEFAULT_BODY_SYNC_BUDGET;
  const partial = (raw ?? {}) as Partial<BodySyncBudget>;
  return {
    autoBodySync:
      typeof partial.autoBodySync === "boolean" ? partial.autoBodySync : base.autoBodySync,
    maxFileSizeBytes:
      typeof partial.maxFileSizeBytes === "number" && partial.maxFileSizeBytes > 0
        ? Math.floor(partial.maxFileSizeBytes)
        : base.maxFileSizeBytes,
  };
}

function emptyState(): StoragePolicyState {
  return { version: 1, profile: null, modes: {}, budgets: {} };
}

function normalizeState(raw: unknown): StoragePolicyState {
  if (typeof raw !== "object" || raw === null) return emptyState();
  const value = raw as Partial<StoragePolicyState>;
  const modes: StoragePolicyState["modes"] = {};
  for (const app of STORAGE_APPS) {
    const mode = (value.modes as Record<string, unknown> | undefined)?.[app];
    if (isMode(mode)) modes[app] = mode;
  }
  const budgets: StoragePolicyState["budgets"] = {};
  for (const app of ["drive", "docs"] as const) {
    const budget = value.budgets?.[app];
    if (budget) budgets[app] = normalizeBudget(budget);
  }
  const profile = value.profile === "own" || value.profile === "shared" ? value.profile : null;
  const mailboxes = normalizeMailboxes(value.mailboxes);
  const mirror = value.legacyMirror;
  const legacyMirror = mirror
    ? legacySettingsFromBudget(normalizeBudget(budgetFromLegacy(mirror)))
    : undefined;
  return {
    version: 1,
    profile,
    modes,
    budgets,
    ...(mailboxes ? { mailboxes } : {}),
    ...(legacyMirror ? { legacyMirror } : {}),
  };
}

function normalizeMailboxes(raw: unknown): Record<string, MailWindows> | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const out: Record<string, MailWindows> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const windows = (value ?? {}) as Partial<MailWindows>;
    if (!key.startsWith("mail:")) continue;
    if (!MAIL_PREVIEW_WINDOWS.includes(windows.previews as MailPreviewWindow)) continue;
    if (!MAIL_FULL_WINDOWS.includes(windows.full as MailFullWindow)) continue;
    out[key] = { previews: windows.previews!, full: windows.full! };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function budgetFromLegacy(legacy: Partial<LegacyContentSettings>): Partial<BodySyncBudget> {
  return { autoBodySync: legacy.contentSyncEnabled, maxFileSizeBytes: legacy.maxFileSizeBytes };
}

function legacySettingsFromBudget(budget: BodySyncBudget): LegacyContentSettings {
  return { contentSyncEnabled: budget.autoBodySync, maxFileSizeBytes: budget.maxFileSizeBytes };
}

function sameLegacy(a: LegacyContentSettings, b: LegacyContentSettings): boolean {
  return a.contentSyncEnabled === b.contentSyncEnabled && a.maxFileSizeBytes === b.maxFileSizeBytes;
}

function parseLegacy(raw: string | null): LegacyContentSettings | null {
  if (raw === null) return null;
  try {
    return legacySettingsFromBudget(normalizeBudget(budgetFromLegacy(JSON.parse(raw))));
  } catch {
    return null;
  }
}

/**
 * The previous release kept one setting for Drive and Docs. It becomes the body-sync
 * budget of both apps. This is not a mode change: every app stays `full`.
 */
function stateFromLegacy(raw: string): StoragePolicyState | null {
  try {
    const legacy = JSON.parse(raw) as { contentSyncEnabled?: unknown; maxFileSizeBytes?: unknown };
    const budget = normalizeBudget({
      autoBodySync: legacy.contentSyncEnabled,
      maxFileSizeBytes: legacy.maxFileSizeBytes,
    });
    return {
      version: 1,
      profile: null,
      modes: {},
      budgets: { drive: budget, docs: { ...budget } },
      legacyMirror: legacySettingsFromBudget(budget),
    };
  } catch {
    return null;
  }
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Read the policy. A device that only has the previous release's key is migrated
 * here: the new key is written from it and the old key stays for one release.
 * Two tabs migrating at once write the same value from the same input, so no lock
 * is needed, and a tab never turns body sync on that the old key turned off.
 */
export function readStoragePolicyState(): StoragePolicyState {
  const state = readStoredPolicyState();
  if (state.profile !== null) return state;
  const ls = storage();
  try {
    return ls?.getItem(DEVICE_ANSWER_PENDING_KEY) === "1"
      ? { ...state, pendingAnswer: true }
      : state;
  } catch {
    return state;
  }
}

function readStoredPolicyState(): StoragePolicyState {
  const ls = storage();
  if (!ls) return emptyState();
  try {
    const raw = ls.getItem(STORAGE_POLICY_KEY);
    if (raw !== null) return adoptOldBundleWrite(ls, normalizeState(JSON.parse(raw)));
    const legacy = ls.getItem(LEGACY_DEVICE_SETTINGS_KEY);
    if (legacy === null) return emptyState();
    const migrated = stateFromLegacy(legacy);
    if (!migrated) return emptyState();
    // Signed out: the device choice was removed on purpose; a read must not write it back.
    if (readLoggedOutMarker()) return migrated;
    try {
      ls.setItem(STORAGE_POLICY_KEY, JSON.stringify(migrated));
    } catch {
      // Quota or private mode: use the migrated value now, the next read retries the write.
    }
    return migrated;
  } catch {
    return emptyState();
  }
}

/**
 * The previous release can still run next to this one. When it changed the old key after
 * this release last wrote it, the later write wins: it moves into both budgets, and the
 * mirror follows so the same write is adopted once.
 */
function adoptOldBundleWrite(ls: Storage, state: StoragePolicyState): StoragePolicyState {
  const old = parseLegacy(ls.getItem(LEGACY_DEVICE_SETTINGS_KEY));
  if (!old) return state;
  const driveBudget = state.budgets.drive ?? DEFAULT_BODY_SYNC_BUDGET;
  const mirror = state.legacyMirror ?? legacySettingsFromBudget(driveBudget);
  if (sameLegacy(old, mirror)) return state;
  const budget = normalizeBudget(budgetFromLegacy(old));
  const adopted: StoragePolicyState = {
    ...state,
    budgets: { ...state.budgets, drive: budget, docs: { ...budget } },
    legacyMirror: old,
  };
  try {
    ls.setItem(STORAGE_POLICY_KEY, JSON.stringify(adopted));
  } catch {
    // Quota or private mode: the adopted value applies now, the next read retries the write.
  }
  return adopted;
}

/** Persist a change. The Drive budget is mirrored to the old key so a previous release still obeys it. */
export function writeStoragePolicyState(
  update: (current: StoragePolicyState) => StoragePolicyState,
): StoragePolicyState {
  const updated = normalizeState(update(readStoragePolicyState()));
  // Signed out: the device choice was removed on purpose; a late answer must not bring it back.
  if (readLoggedOutMarker()) return updated;
  if (updated.profile !== null) clearDeviceAnswerPending();
  const drive = updated.budgets.drive;
  const next: StoragePolicyState = drive
    ? { ...updated, legacyMirror: legacySettingsFromBudget(drive) }
    : updated;
  const ls = storage();
  if (ls) {
    try {
      // Old key first: if it fails the policy key keeps the previous mirror, so a later read
      // does not mistake the stale old key for a write by the previous release.
      if (next.legacyMirror)
        ls.setItem(LEGACY_DEVICE_SETTINGS_KEY, JSON.stringify(next.legacyMirror));
      ls.setItem(STORAGE_POLICY_KEY, JSON.stringify(next));
    } catch {
      // Quota or private mode: the change applies to this page only.
    }
  }
  for (const listener of listeners) listener(next);
  return next;
}

/** Same-tab writes and cross-tab storage events. */
export function subscribeStoragePolicy(listener: Listener): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== STORAGE_POLICY_KEY &&
      event.key !== LEGACY_DEVICE_SETTINGS_KEY &&
      event.key !== DEVICE_ANSWER_PENDING_KEY &&
      event.key !== LOGGED_OUT_MARKER_KEY
    )
      return;
    listener(readStoragePolicyState());
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** The mode an app gets without an override: a shared device keeps nothing. */
export function defaultModeForProfile(
  profile: DeviceProfile | null,
  pendingAnswer = false,
): StorageMode {
  return profile === "shared" || pendingAnswer ? "off" : "full";
}

/**
 * The only read path for what an app may keep on this device. A device that has not
 * been asked yet behaves as before: profile unset, every app `full`.
 */
export function storagePolicy(
  app: StorageApp,
  state: StoragePolicyState = readStoragePolicyState(),
): StoragePolicy {
  const mode = state.modes[app] ?? defaultModeForProfile(state.profile, state.pendingAnswer);
  const budget =
    app === "drive" || app === "docs"
      ? (state.budgets[app] ?? { ...DEFAULT_BODY_SYNC_BUDGET })
      : null;
  return { app, mode, profile: state.profile, budget };
}

/** Set one app's mode; the caller owns the confirm and the wipe when it goes down. */
export function setStorageMode(app: StorageApp, mode: StorageMode): StoragePolicyState {
  return writeStoragePolicyState((current) => ({
    ...current,
    modes: { ...current.modes, [app]: mode },
  }));
}

/** Answer the device question. Clears per-app overrides so the profile defaults apply. */
export function setDeviceProfile(profile: DeviceProfile): StoragePolicyState {
  return writeStoragePolicyState((current) => ({ ...current, profile, modes: {} }));
}

export function setBodySyncBudget(
  app: "drive" | "docs",
  budget: Partial<BodySyncBudget>,
): StoragePolicyState {
  return writeStoragePolicyState((current) => ({
    ...current,
    budgets: {
      ...current.budgets,
      [app]: normalizeBudget({ ...storagePolicy(app, current).budget, ...budget }),
    },
  }));
}

/**
 * The budget key of one mailbox: a personal or Team mail account (its JMAP account id, `mail-…`),
 * not a folder in it.
 */
export function mailboxBudgetKey(mailAccountId: string): string {
  return `mail:${mailAccountId}`;
}

/**
 * What this device keeps of one mailbox (#401). A Team mailbox starts smaller than the
 * personal one. Read through `storagePolicy("mail")` first: in `off` nothing is kept at all.
 */
export function mailWindows(
  mailAccountId: string,
  kind: "personal" | "team",
  state: StoragePolicyState = readStoragePolicyState(),
): MailWindows {
  return (
    state.mailboxes?.[mailboxBudgetKey(mailAccountId)] ??
    (kind === "team" ? DEFAULT_TEAM_MAIL_WINDOWS : DEFAULT_PERSONAL_MAIL_WINDOWS)
  );
}

/** Set one mailbox's windows; the caller owns the confirm and the wipe when one shrinks. */
export function setMailWindows(mailAccountId: string, windows: MailWindows): StoragePolicyState {
  return writeStoragePolicyState((current) => ({
    ...current,
    mailboxes: { ...current.mailboxes, [mailboxBudgetKey(mailAccountId)]: windows },
  }));
}

/** Forget a mailbox's windows (its access ended). */
export function forgetMailWindows(mailAccountId: string): StoragePolicyState {
  return writeStoragePolicyState((current) => {
    const next = { ...current.mailboxes };
    delete next[mailboxBudgetKey(mailAccountId)];
    return { ...current, mailboxes: next };
  });
}

function clearDeviceAnswerPending(): void {
  try {
    storage()?.removeItem(DEVICE_ANSWER_PENDING_KEY);
  } catch {
    // Storage blocked: the answer still applies to this page.
  }
}

/**
 * A fresh sign-in asks "Whose device is this?" again whenever the device has no profile (the
 * choice is removed on every sign-out the user starts). From here until the answer nothing is
 * saved on the device.
 */
export function markDeviceAnswerPending(): void {
  if (readStoredPolicyState().profile !== null || automationSkipsDeviceQuestion()) return;
  try {
    storage()?.setItem(DEVICE_ANSWER_PENDING_KEY, "1");
  } catch {
    return;
  }
  for (const listener of listeners) listener(readStoragePolicyState());
}

/** The sign-out the user starts removes the device choice with the account data. */
export function removeDeviceChoice(): void {
  const ls = storage();
  try {
    ls?.removeItem(STORAGE_POLICY_KEY);
    ls?.removeItem(DEVICE_ANSWER_PENDING_KEY);
  } catch {
    // Storage blocked: nothing was written either.
  }
  for (const listener of listeners) listener(readStoragePolicyState());
}

/** Set to "1" in localStorage to see the question in an automated browser (e2e of this dialog). */
export const ASK_PROFILE_IN_AUTOMATION_KEY = "wgw.dev.askDeviceProfile";

/**
 * Automated browsers (`navigator.webdriver`) skip the question: the live e2e specs sign in
 * through cookies and none of them is about the device. A spec that tests the question sets
 * `ASK_PROFILE_IN_AUTOMATION_KEY` first.
 */
export function automationSkipsDeviceQuestion(): boolean {
  if (typeof navigator === "undefined" || navigator.webdriver !== true) return false;
  try {
    return window.localStorage.getItem(ASK_PROFILE_IN_AUTOMATION_KEY) !== "1";
  } catch {
    return true;
  }
}
