import { describe, expect, it } from "vitest";

import {
  buildInstallerDatabasePayload,
  buildInstallerInstallPayload,
  buildInstallerSitePayload,
  installerBlockingChecks,
  installerDefaultEngine,
  installerScreenFromState,
  installerHasDatabaseFromEnv,
  isUsernameTakenError,
  formatInstallerDatabaseError,
  installerAppUrl,
  isInstallerDataDirError,
} from "@/installer-core/src/installer-flow";
import type { WgwInstallerRuntimeState } from "@/lib/models/installer-types";

type RuntimeWithEnv = WgwInstallerRuntimeState;

function state(patch: Partial<RuntimeWithEnv> = {}): RuntimeWithEnv {
  return {
    step: "welcome",
    flash: null,
    alreadyInstalled: false,
    dbDriver: "mysql",
    db: {},
    enableFiles: true,
    enableContacts: true,
    enableCalendars: true,
    timezone: "UTC",
    baseUri: "/",
    showBrowserUi: false,
    checks: [],
    ...patch,
  };
}

describe("installer-flow", () => {
  it("skips the database screen when env already supplied a database", () => {
    const envState = state({
      step: "database",
      dbFromEnv: true,
    });
    expect(installerHasDatabaseFromEnv(envState)).toBe(true);
    expect(installerScreenFromState(envState)).toBe("account");
  });

  it("defaults the database UI to MySQL unless env locked SQLite", () => {
    expect(installerDefaultEngine(state())).toBe("mysql");
    expect(installerDefaultEngine(state({ dbDriver: "sqlite", dbFromEnv: true }))).toBe("sqlite");
  });

  it("maps installed or done backend steps to Ready", () => {
    expect(installerScreenFromState(state({ alreadyInstalled: true }))).toBe("ready");
    expect(installerScreenFromState(state({ step: "done" }))).toBe("ready");
  });

  it("builds site + install payloads without Mail or DAV toggles", () => {
    const site = buildInstallerSitePayload(state());
    expect(site.enableFiles).toBe(true);
    expect(site.enableCalendars).toBe(true);
    expect(site.enableContacts).toBe(true);
    expect(site.showBrowserUi).toBe(false);

    const install = buildInstallerInstallPayload(
      "jane",
      "hunter2hunter",
      " jane@example.test ",
      "https://wgw.example",
    );
    expect(install.username).toBe("jane");
    expect(install.appUrl).toBe("https://wgw.example");
    expect(install.displayName).toBe("jane");
    expect(install.email).toBe("jane@example.test");
    expect(install.mailEnabled).toBe(false);
    expect(install.meetEnabled).toBe(true);
    expect(install.rtcStunUrl.length).toBeGreaterThan(0);
  });

  it("builds a MySQL database payload from the form", () => {
    const payload = buildInstallerDatabasePayload("mysql", state(), {
      host: "db",
      port: "3307",
      database: "office",
      username: "wgw",
      password: "secret",
    });
    expect(payload.dbDriver).toBe("mysql");
    expect(payload.mysqlHost).toBe("db");
    expect(payload.mysqlPort).toBe(3307);
    expect(payload.mysqlDb).toBe("office");
  });

  it("detects a taken-username error", () => {
    expect(isUsernameTakenError("That username is taken.")).toBe(true);
    expect(isUsernameTakenError("Connection failed.")).toBe(false);
    expect(isUsernameTakenError("An account already exists in this database.")).toBe(false);
  });

  it("turns a raw MySQL connection failure into a short line", () => {
    expect(
      formatInstallerDatabaseError(
        "Could not connect to the database: SQLSTATE[HY000] [2002] Connection refused (Connection: wgw, Host: 127.0.0.1, Port: 3306, Database: wgw, SQL: SELECT 1 AS ok)",
      ),
    ).toBe("Could not reach MySQL at 127.0.0.1:3306. Check the host and port, or use SQLite.");
    expect(formatInstallerDatabaseError("SQLSTATE[HY000] [1045] Access denied for user")).toBe(
      "MySQL rejected that username or password.",
    );
  });

  it("keeps the install base in the app url", () => {
    expect(installerAppUrl("https://example.org", "/")).toBe("https://example.org");
    expect(installerAppUrl("https://example.org", undefined)).toBe("https://example.org");
    expect(installerAppUrl("https://example.org", "/office")).toBe("https://example.org/office");
    expect(installerAppUrl("https://example.org", "/office/")).toBe("https://example.org/office");
    expect(installerAppUrl("http://10.0.0.5:8080", "office/wgw")).toBe(
      "http://10.0.0.5:8080/office/wgw",
    );
  });

  it("knows a data folder rejection by its code", () => {
    for (const code of [
      "data_dir_not_absolute",
      "data_dir_parent_missing",
      "data_dir_published",
      "data_dir_not_writable",
      "data_dir_owned",
    ] as const) {
      expect(isInstallerDataDirError(code)).toBe(true);
    }
    expect(isInstallerDataDirError(null)).toBe(false);
    expect(isInstallerDataDirError(undefined)).toBe(false);
  });

  it("hides optional check failures from the interrupt list", () => {
    const blocking = installerBlockingChecks(
      state({
        checks: [
          { ok: false, label: "PHP version", detail: "Too old" },
          {
            ok: false,
            label: "Extension: imap (optional)",
            detail: "Mail app",
            optional: true,
          } as WgwInstallerRuntimeState["checks"][number] & { optional: true },
        ],
      }),
    );
    expect(blocking.map((check) => check.label)).toEqual(["PHP version"]);
  });
});
