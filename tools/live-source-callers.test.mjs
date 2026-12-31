import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Guard for live sources (#2586). Every ring listener goes through
 * `LIVE_SOURCES` (`useLiveSource` or `useLivePull` in `src/lib/live/`), so push
 * types, coalescing and cleanup live in one place. A file outside
 * `src/lib/live/` that calls `useJmapStateChange` itself fails. The allowlist
 * of direct callers is empty and must stay empty.
 */
const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "apps",
  "src",
);

/** Files that may call `useJmapStateChange` directly. Empty on purpose. */
const ALLOWED_DIRECT_CALLERS = [];

const CALL = /\buseJmapStateChange\s*[(<]/;

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" ? [] : sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|spec)\.tsx?$/.test(entry.name))
      return [];
    return [path];
  });
}

test("no file outside lib/live calls useJmapStateChange", () => {
  const direct = sourceFiles(SRC)
    .map((file) => relative(SRC, file).split("\\").join("/"))
    .filter(
      (rel) =>
        !rel.startsWith("lib/live/") &&
        rel !== "lib/api/wgw/use-jmap-state-change.ts",
    )
    .filter((rel) => {
      const text = readFileSync(join(SRC, rel), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      return CALL.test(text);
    })
    .filter((rel) => !ALLOWED_DIRECT_CALLERS.includes(rel));
  assert.deepEqual(
    direct,
    [],
    "Declare the source in src/lib/live/sources.ts and use useLiveSource or useLivePull.",
  );
});

/**
 * Registry parity (#2587): every push type a client source declares exists in the
 * server registry, and every server type has a client source or is named below as
 * one the apps ring on through another path. Text scan, so it lives here and not
 * in the app's vitest suite.
 */
const SERVER_SOURCES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "api",
  "app",
  "Services",
  "Jmap",
  "Push",
  "Sources",
);

/** Server types without a `LIVE_SOURCES` entry, and where the wake goes instead. */
const SERVER_ONLY_TYPES = {
  DocThread:
    "docs threads source (use-docs-threads-source, backup poll via use-push-pulled-list)",
  TeamAvailability:
    "use-team-availability-refresh (its own coalesced bell and backup poll, built before the declaration; migrate in a follow-up)",
  RtcRoom: "the room doorbell of lib/rtc (heartbeat wake, not a pull)",
  Device:
    "no web screen lists devices yet (#3229); add a LIVE_SOURCES entry with the first one",
  CalendarSubscription:
    "for other JMAP clients (#3228): the web app reads subscriptions with the calendar bootstrap, and a subscribed calendar rings Calendar",
  FederationProvider:
    "no web client yet: the admin federation types (#3232) are read by the wegot CLI; an admin screen declares it",
  FederationPartner:
    "no web client yet: the admin federation types (#3232) are read by the wegot CLI; an admin screen declares it",
  FederationIdentity:
    "no web client yet: the admin federation types (#3232) are read by the wegot CLI; an admin screen declares it",
  FederationInvitation:
    "no web client yet: the admin federation types (#3232) are read by the wegot CLI; an admin screen declares it",
  FederationClient:
    "no web client yet: the admin federation types (#3232) are read by the wegot CLI; an admin screen declares it",
  AdminSettings:
    "admin page: read on open and after each own write (#3231); a ring would overwrite a settings form being edited",
  AdminSecurityPolicy:
    "admin page: read on open and after each own write (#3231); a ring would overwrite the policy form being edited",
};

function serverTypes() {
  return readdirSync(SERVER_SOURCES)
    .filter(
      (name) =>
        name.endsWith("PushSource.php") && name !== "AbstractPushSource.php",
    )
    .flatMap((name) => {
      const text = readFileSync(join(SERVER_SOURCES, name), "utf8");
      const body =
        /function types\(\): array\s*\{\s*return \[([^\]]*)\]/.exec(
          text,
        )?.[1] ?? "";
      return [...body.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
    });
}

function clientTypes() {
  const text = readFileSync(join(SRC, "lib", "live", "sources.ts"), "utf8");
  return [...text.matchAll(/pushTypes:\s*\[([^\]]*)\]/g)].flatMap((m) =>
    [...m[1].matchAll(/"([A-Za-z]+)"/g)].map((t) => t[1]),
  );
}

test("every client push type exists in the server registry", () => {
  const server = new Set(serverTypes());
  assert.ok(
    server.size > 10,
    "the scan of the server sources found too few types",
  );
  assert.deepEqual(
    clientTypes().filter((type) => !server.has(type)),
    [],
    "Add the type to a server source (packages/api/app/Services/Jmap/Push/Sources) first.",
  );
});

test("every server push type has a client source or a named other path", () => {
  const client = new Set(clientTypes());
  assert.deepEqual(
    serverTypes().filter(
      (type) => !client.has(type) && !(type in SERVER_ONLY_TYPES),
    ),
    [],
    "Declare the type in src/lib/live/sources.ts, or name where its wake goes in SERVER_ONLY_TYPES.",
  );
  for (const type of Object.keys(SERVER_ONLY_TYPES))
    assert.ok(
      !client.has(type),
      `${type} is declared now: remove it from SERVER_ONLY_TYPES`,
    );
});
