import type { SettingsMcpGrant } from "@/lib/models/settings-types";
import { formatRelativeDay } from "@/lib/datetime/format-list-date";
import { displayOriginHost } from "@/settings-core/src/display-origin-host";

/**
 * Settings → AI assistants groups grants per product. DCR makes a new OAuth
 * client for every registration, so one product (Claude Code on three
 * machines) arrives as several grants; each grant is one connection.
 */
export type McpAssistantGroup = {
  key: string;
  name: string;
  /** Where the product's connections come from: a host ("claude.ai") or "Local app". */
  source: string;
  connections: SettingsMcpGrant[];
};

export const MCP_LOCAL_APP_SOURCE = "Local app";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Host of the client's origin, or "Local app" when it redirects to this machine (Claude Code, Cursor). */
export function mcpGrantSource(grant: SettingsMcpGrant): string {
  const origin = grant.clientOrigin?.trim() ?? "";
  if (origin === "") return "";
  try {
    if (LOOPBACK_HOSTS.has(new URL(origin).hostname)) return MCP_LOCAL_APP_SOURCE;
  } catch {
    // Not a URL; show what we have.
  }
  return displayOriginHost(origin);
}

function grantName(grant: SettingsMcpGrant): string {
  const name = grant.clientName?.trim() ?? "";
  if (name !== "") return name;
  return mcpGrantSource(grant) || "Assistant";
}

function timestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Most recent of last use and connect, for ordering. */
export function mcpGrantActivityAt(grant: SettingsMcpGrant): number {
  return Math.max(timestamp(grant.lastUsedAt), timestamp(grant.connectedAt));
}

/**
 * One group per product name and source, most recently active first. The source
 * is part of the key, so a client that calls itself "Claude" from another host
 * never hides among the real Claude's connections.
 */
export function groupMcpGrants(grants: readonly SettingsMcpGrant[]): McpAssistantGroup[] {
  const groups = new Map<string, McpAssistantGroup>();
  const byActivity = [...grants].sort((a, b) => mcpGrantActivityAt(b) - mcpGrantActivityAt(a));
  for (const grant of byActivity) {
    const name = grantName(grant);
    const source = mcpGrantSource(grant);
    const key = `${name.toLowerCase()}\u0000${source.toLowerCase()}`;
    const group = groups.get(key);
    if (group) {
      group.connections.push(grant);
    } else {
      groups.set(key, { key, name, source, connections: [grant] });
    }
  }
  return [...groups.values()];
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, "Edge"],
  [/\b(OPR|Opera)\//, "Opera"],
  [/\b(Firefox|FxiOS)\//, "Firefox"],
  [/\b(Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\b(Macintosh|Mac OS X)\b/, "Mac"],
  [/\bWindows\b/, "Windows"],
  [/\bLinux\b/, "Linux"],
];

function firstMatch(table: [RegExp, string][], value: string): string | null {
  for (const [pattern, label] of table) {
    if (pattern.test(value)) return label;
  }
  return null;
}

/**
 * "Mac · Chrome" from the consent browser's user agent: the device kind, then the browser.
 * A user agent names no model, so it is "Mac", never "MacBook Pro". This is where the user
 * approved, not where the assistant runs: cloud connectors call from the vendor's servers.
 * Null when nothing is recognisable.
 */
export function userAgentLabel(userAgent: string | null | undefined): string | null {
  const ua = userAgent?.trim() ?? "";
  if (ua === "") return null;
  const browser = firstMatch(BROWSERS, ua);
  const system = firstMatch(SYSTEMS, ua);
  if (browser && system) return `${system} · ${browser}`;
  return system ?? browser;
}

function formatDay(iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

/** "12 min. ago" or "3 hr. ago" today; "yesterday", "3 days ago" before that. */
export function formatActiveAgo(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const minutes = Math.round((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60 || date.toDateString() === now.toDateString()) {
    const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
    return minutes < 60
      ? format.format(-minutes, "minute")
      : format.format(-Math.round(minutes / 60), "hour");
  }
  return formatRelativeDay(date, now, { capitalised: false });
}

/** Used within this window counts as "Active now". */
const ACTIVE_NOW_MS = 5 * 60_000;

/** "Active now", "3 hr. ago", "Yesterday", or "Not used yet": the status beside a connection. */
export function connectionStatus(grant: SettingsMcpGrant, now: Date = new Date()): string {
  if (!grant.lastUsedAt) return "Not used yet";
  const used = Date.parse(grant.lastUsedAt);
  if (Number.isNaN(used)) return grant.lastUsedAt;
  if (now.getTime() - used < ACTIVE_NOW_MS) return "Active now";
  const ago = formatActiveAgo(grant.lastUsedAt, now);
  return ago.charAt(0).toUpperCase() + ago.slice(1);
}

/**
 * Every scope any connection of the assistant holds: the most the assistant can reach.
 * Connections of one product almost always share their scopes; when one got more, it shows.
 */
export function groupScopes(group: McpAssistantGroup): string[] {
  return [...new Set(group.connections.flatMap((grant) => grant.scopes))];
}

/** "api.greenpt.ai · Connected 12 Nov · Last used 2 hr. ago" under the assistant's name. */
export function groupMetaParts(group: McpAssistantGroup, now: Date = new Date()): string[] {
  const parts: string[] = [];
  if (group.source !== "" && group.source !== group.name) parts.push(group.source);
  const connected = Math.min(
    ...group.connections.map(
      (grant) => timestamp(grant.approvedAt ?? grant.connectedAt) || Infinity,
    ),
  );
  if (Number.isFinite(connected)) {
    parts.push(`Connected ${formatDay(new Date(connected).toISOString(), now)}`);
  }
  const lastUsed = Math.max(...group.connections.map((grant) => timestamp(grant.lastUsedAt)));
  parts.push(
    lastUsed > 0
      ? `Last used ${formatActiveAgo(new Date(lastUsed).toISOString(), now)}`
      : "Not used yet",
  );
  return parts;
}
