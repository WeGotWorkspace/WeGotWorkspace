import type { AdminUpdateProgress, AdminUpdateState } from "@/lib/models/admin-types";
import type { AdminWorkspaceProps } from "@/admin-core/src/admin-workspace-props";

/** Matches CalendarImipService::HOURLY_LIMIT_DEFAULT. The server applies the same fallback. */
export const IMIP_HOURLY_LIMIT_DEFAULT = 100;

/** Matches CalendarImipService::DAILY_LIMIT_DEFAULT. The server applies the same fallback. */
export const IMIP_DAILY_LIMIT_DEFAULT = 300;

/** Matches RtcSettingsService::MEET_MAX_PEERS_WITHOUT_RELAY_TREE (`maxPeersWithoutRelayTree`). */
export const MEET_MAX_PEERS_WITHOUT_RELAY_TREE = 12;

/** Matches RtcSettingsService::MEET_MAX_PEERS_WITH_RELAY_TREE (`maxPeersWithRelayTree`). */
export const MEET_MAX_PEERS_WITH_RELAY_TREE = 12;

/**
 * People per call a call gets, as the server works it out: the admin's choice
 * (or the highest allowed when there is none), never above what the switch allows.
 */
export function effectiveMaxPeers(
  form: Pick<
    AdminSettingsFormState,
    "maxPeers" | "maxPeersWithoutRelayTree" | "maxPeersWithRelayTree" | "relayTree"
  >,
): number {
  const limit = form.relayTree ? form.maxPeersWithRelayTree : form.maxPeersWithoutRelayTree;
  const chosen = Number.parseInt(form.maxPeers, 10);
  return Number.isNaN(chosen) ? limit : Math.min(chosen, limit);
}

/** Older settings may separate urls with commas, newlines, or both. */
export function splitIceUrlRows(value: string): string[] {
  if (value.trim() === "") return [];
  return value.split(/[\n\r,]/).map((row) => row.trim());
}

export function normalizeImipDailyLimit(raw: string): number {
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 1) {
    return IMIP_DAILY_LIMIT_DEFAULT;
  }

  return Math.floor(parsed);
}

export function normalizeImipHourlyLimit(raw: string, dailyRaw: string): number {
  const daily = normalizeImipDailyLimit(dailyRaw);
  const parsed = Number(raw.trim());
  const hourly =
    !Number.isFinite(parsed) || parsed < 1 ? IMIP_HOURLY_LIMIT_DEFAULT : Math.floor(parsed);

  return Math.min(hourly, daily);
}

export type AdminSettingsFormState = {
  stunUrls: string;
  turnUrls: string;
  turnSecret: string;
  turnSecretSet: boolean;
  turnStaticCredentialsPresent: boolean;
  /** People per call: "8", "12", or "" while the admin has not chosen. */
  maxPeers: string;
  /** The most people per call while "Pass video on in large calls" is off. */
  maxPeersWithoutRelayTree: number;
  /** The most people per call while it is on. */
  maxPeersWithRelayTree: number;
  maxVideoProfile: string;
  maxVideoProfileRelay: string;
  relayTree: boolean;
  rtcDebugLogging: boolean;
  rtcForceRelay: boolean;
  calendars: boolean;
  contacts: boolean;
  imipExternalEnabled: boolean;
  /** Raw hourly-limit field. Normalized in {@link adminSettingsFormToMap}. */
  imipHourlyLimit: string;
  /** Raw daily-limit field. Normalized in {@link adminSettingsFormToMap}. */
  imipDailyLimit: string;
  sabreUi: boolean;
  timezone: string;
  baseUri: string;
  authRealm: string;
  mailDeliveryFrom: string;
  mailDeliveryTransport: string;
  mailDeliverySmtpHost: string;
  mailDeliverySmtpPort: number;
  mailDeliverySmtpSecurity: string;
  mailDeliverySmtpUsername: string;
  mailDeliverySmtpPassword: string;
  mcpEnabled: boolean;
};

/** Keep the progress card visible during POST /apply while merging poll snapshots. */
export function mergePendingApplyPoll(
  prev: AdminUpdateState,
  next: AdminUpdateProgress,
): AdminUpdateState {
  return {
    ...prev,
    ...next,
    inProgress: true,
    phase: next.phase ?? prev.phase ?? "downloading",
    current: next.current ?? prev.current,
    download: next.download ?? prev.download,
    phaseProgress: next.phaseProgress ?? prev.phaseProgress,
    cancelRequested: next.cancelRequested,
    cancelAllowed: next.cancelAllowed,
  };
}

export function buildAdminSettingsFormState(
  data: AdminWorkspaceProps["data"],
): AdminSettingsFormState {
  const normalizeSecurity = (value: string): string => {
    const normalized = value.trim().toLowerCase();
    if (normalized === "ssl" || normalized === "ssl/tls") return "ssl";
    if (normalized === "starttls") return "starttls";
    return "none";
  };
  return {
    stunUrls: data.rtc.stunUrls,
    turnUrls: data.rtc.turnUrls,
    turnSecret: "",
    turnSecretSet: data.rtc.turnSecretSet,
    turnStaticCredentialsPresent: data.rtc.turnStaticCredentialsPresent,
    maxPeers: data.rtc.maxPeers == null ? "" : String(data.rtc.maxPeers),
    maxPeersWithoutRelayTree:
      data.rtc.maxPeersWithoutRelayTree ?? MEET_MAX_PEERS_WITHOUT_RELAY_TREE,
    maxPeersWithRelayTree: data.rtc.maxPeersWithRelayTree ?? MEET_MAX_PEERS_WITH_RELAY_TREE,
    maxVideoProfile: data.rtc.maxVideoProfile,
    maxVideoProfileRelay: data.rtc.maxVideoProfileRelay,
    relayTree: data.rtc.relayTree,
    rtcDebugLogging: data.rtc.debugLogging,
    rtcForceRelay: data.rtc.forceRelay,
    calendars: data.apps.calendars,
    contacts: data.apps.contacts,
    imipExternalEnabled: data.apps.imipExternalEnabled,
    imipHourlyLimit: String(data.apps.imipHourlyLimit),
    imipDailyLimit: String(data.apps.imipDailyLimit),
    sabreUi: data.webdav.sabreUi,
    timezone: data.webdav.timezone,
    baseUri: data.webdav.baseUri,
    authRealm: data.webdav.authRealm,
    mailDeliveryFrom: data.mailDelivery.config.from,
    mailDeliveryTransport: data.mailDelivery.config.transport,
    mailDeliverySmtpHost: data.mailDelivery.config.smtpHost || data.mail.smtpHost,
    mailDeliverySmtpPort: data.mailDelivery.config.smtpHost
      ? data.mailDelivery.config.smtpPort
      : data.mail.smtpPort,
    mailDeliverySmtpSecurity: normalizeSecurity(
      data.mailDelivery.config.smtpHost
        ? data.mailDelivery.config.smtpSecurity
        : data.mail.smtpSecurity,
    ),
    mailDeliverySmtpUsername: data.mailDelivery.config.smtpUsername,
    mailDeliverySmtpPassword: "",
    mcpEnabled: data.mcp.enabled,
  };
}

export function adminSettingsFormToMap(
  state: AdminSettingsFormState,
): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {
    rtc_stun_url: state.stunUrls,
    rtc_turn_url: state.turnUrls,
    // "8", "12", or "" for no choice: then a call gets the most the relay tree switch allows.
    meet_max_peers: state.maxPeers,
    meet_max_video_profile: state.maxVideoProfile,
    meet_max_video_profile_relay: state.maxVideoProfileRelay,
    meet_relay_tree: state.relayTree,
    rtc_debug_logging: state.rtcDebugLogging,
    rtc_force_relay: state.rtcForceRelay,
    calendar_enabled: state.calendars,
    contacts_enabled: state.contacts,
    imip_external_enabled: state.imipExternalEnabled,
    imip_hourly_limit: normalizeImipHourlyLimit(state.imipHourlyLimit, state.imipDailyLimit),
    imip_daily_limit: normalizeImipDailyLimit(state.imipDailyLimit),
    browser_plugin: state.sabreUi,
    timezone: state.timezone,
    base_uri: state.baseUri,
    auth_realm: state.authRealm,
    mail_delivery_from: state.mailDeliveryFrom,
    mail_delivery_transport: state.mailDeliveryTransport,
    mail_delivery_smtp_host: state.mailDeliverySmtpHost,
    mail_delivery_smtp_port: state.mailDeliverySmtpPort,
    mail_delivery_smtp_security: state.mailDeliverySmtpSecurity,
    mail_delivery_smtp_username: state.mailDeliverySmtpUsername,
    mcp_enabled: state.mcpEnabled,
  };
  if (state.mailDeliverySmtpPassword.trim() !== "") {
    values.mail_delivery_smtp_password = state.mailDeliverySmtpPassword;
  }
  // Write-only: an untouched field must not wipe the stored secret.
  if (state.turnSecret.trim() !== "") {
    values.rtc_turn_secret = state.turnSecret.trim();
  }
  return values;
}

/**
 * The form after an autosave: fields still holding what was sent take the stored value;
 * fields the admin changed while the save was on its way keep the newer value.
 */
export function mergeStoredSettings(
  current: AdminSettingsFormState,
  sent: AdminSettingsFormState,
  stored: AdminSettingsFormState,
): AdminSettingsFormState {
  const merged = { ...current };
  for (const key of Object.keys(stored) as (keyof AdminSettingsFormState)[]) {
    if (current[key] === sent[key]) {
      (merged as Record<string, unknown>)[key] = stored[key];
    }
  }
  return merged;
}
