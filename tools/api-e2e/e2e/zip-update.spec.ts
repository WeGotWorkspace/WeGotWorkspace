import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

/**
 * Admin → Updates on a real Apache ZIP install, from tools/e2e-zip-update.sh.
 * The script installed the previous build, marked its sw.js, and serves a
 * signed candidate release over HTTPS. This spec seeds data, runs the update
 * through the Admin API (the same calls the Updates pane makes), and checks
 * what browsers and users see afterwards.
 */

const enabled = process.env.WGW_ZIP_UPDATE_E2E === "1";
const baseURL = process.env.WGW_INSTALL_BASE_URL ?? "";
const targetVersion = process.env.WGW_ZIP_UPDATE_TARGET ?? "";
const candidateRoot = process.env.WGW_ZIP_UPDATE_CANDIDATE_ROOT ?? "";
const checkServiceWorker = process.env.WGW_ZIP_UPDATE_CHECK_SW !== "0";
const adminUser = process.env.WGW_E2E_ADMIN_USER ?? "admin";
const adminPass = process.env.WGW_E2E_ADMIN_PASS ?? "longpassword99";
const seededUser = "zipupdate-e2e";
const seededPass = "seeded-user-password-1";
/** Appended to the installed sw.js by the script, so the old worker is recognisable. */
const previousBuildMarker = "__WGW_E2E_PREVIOUS_BUILD";

test.skip(!enabled, "Runs only from tools/e2e-zip-update.sh");

test.use({ baseURL, ignoreHTTPSErrors: true });

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function token(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<string> {
  const response = await request.post("/api/v1/auth/token", {
    data: { username, password },
  });
  expect(response.status(), `sign-in as ${username}`).toBe(200);
  const body = (await response.json()) as { access_token?: string };
  expect(body.access_token).toBeTruthy();
  return body.access_token ?? "";
}

const ADMIN_CAPABILITY = "urn:wgw:jmap:admin";

type MethodResponse = [string, Record<string, unknown>, string];

/**
 * Creates a user as the admin. AdminUser/set (#3230) where the installed build
 * has it; MODE=release installs a published release that may still only have
 * the REST create it replaced.
 */
async function createUser(
  request: APIRequestContext,
  admin: Record<string, string>,
  user: { username: string; password: string; displayName: string },
): Promise<void> {
  const session = await request.get("/api/v1/jmap/session", {
    headers: admin,
  });
  expect(session.status(), await session.text()).toBe(200);
  const { capabilities, username } = (await session.json()) as {
    capabilities?: Record<string, unknown>;
    username?: string;
  };
  if (!capabilities?.[ADMIN_CAPABILITY]) {
    const created = await request.post("/api/v1/admin/users", {
      headers: admin,
      data: user,
    });
    expect(created.status(), await created.text()).toBeLessThan(300);
    return;
  }
  const response = await request.post("/api/v1/jmap", {
    headers: admin,
    data: {
      using: ["urn:ietf:params:jmap:core", ADMIN_CAPABILITY],
      methodCalls: [
        ["AdminUser/set", { accountId: username, create: { new: user } }, "c"],
      ],
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  const body = (await response.json()) as {
    methodResponses?: MethodResponse[];
  };
  const [name, result] = body.methodResponses?.[0] ?? ["", {}, ""];
  expect(name, JSON.stringify(result)).toBe("AdminUser/set");
  const notCreated = result.notCreated as Record<string, unknown> | undefined;
  expect(notCreated?.new, "AdminUser/set refused the user").toBeUndefined();
  expect(result.created).toHaveProperty("new");
}

type WorkerState = {
  active: boolean;
  waiting: boolean;
  installing: boolean;
  controlled: boolean;
};

async function workerState(page: Page): Promise<WorkerState> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      active: Boolean(registration?.active),
      waiting: Boolean(registration?.waiting),
      installing: Boolean(registration?.installing),
      controlled: Boolean(navigator.serviceWorker.controller),
    };
  });
}

/** Loads the app until one activated worker controls the page and nothing waits. */
async function settleWorker(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.goto("/", { waitUntil: "load" }).catch(() => undefined);
        await page.waitForTimeout(1_500);
        const state = await workerState(page).catch(() => null);
        return (
          state !== null &&
          state.active &&
          state.controlled &&
          !state.waiting &&
          !state.installing
        );
      },
      { timeout: 120_000, intervals: [2_000] },
    )
    .toBe(true);
}

/** True when the activated worker in this context is the previous (marked) build. */
async function activeWorkerIsPrevious(
  context: BrowserContext,
): Promise<boolean | null> {
  for (const worker of context.serviceWorkers()) {
    const result = await worker
      .evaluate((marker) => {
        const scope = self as unknown as {
          serviceWorker?: { state?: string };
        } & Record<string, unknown>;
        return {
          state: scope.serviceWorker?.state ?? "",
          previous: scope[marker] === true,
        };
      }, previousBuildMarker)
      .catch(() => null);
    if (result?.state === "activated") {
      return result.previous;
    }
  }
  return null;
}

type UpdateState = {
  installedVersion?: string;
  inProgress?: boolean;
  updateAvailable?: boolean;
  latest?: { version?: string };
  lastResult?: { ok?: boolean; message?: string } | null;
};

type Updater = {
  check(): Promise<UpdateState>;
  apply(version: string): Promise<{ ok?: boolean; message?: string }>;
  state(): Promise<UpdateState>;
};

const ADMIN_USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:admin"];

/**
 * The installed build's updater calls. A build that advertises `urn:wgw:jmap:admin` runs
 * the update through `AdminJob/set` and reads it with `AdminJob/get` (#3231). MODE=release
 * installs the published release, which can predate that and still has the REST jobs;
 * drop the REST branch once the published release serves `AdminJob`.
 */
async function adminUpdater(
  request: APIRequestContext,
  headers: Record<string, string>,
  accountId: string,
): Promise<Updater> {
  const session = await request.get("/api/v1/jmap/session", { headers });
  expect(session.status(), await session.text()).toBe(200);
  const capabilities = (
    (await session.json()) as { capabilities?: Record<string, unknown> }
  ).capabilities;
  if (capabilities?.["urn:wgw:jmap:admin"]) {
    const call = async (
      name: string,
      args: Record<string, unknown>,
      timeout?: number,
    ): Promise<Record<string, unknown>> => {
      const response = await request.post("/api/v1/jmap", {
        headers,
        data: {
          using: ADMIN_USING,
          methodCalls: [[name, { accountId, ...args }, "0"]],
        },
        timeout,
      });
      const text = await response.text();
      expect(response.status(), text).toBe(200);
      const [method, result] = (
        JSON.parse(text) as {
          methodResponses: [string, Record<string, unknown>][];
        }
      ).methodResponses[0]!;
      expect(method, text).toBe(name);
      return result;
    };
    const state = async () => {
      const got = await call("AdminJob/get", { ids: ["update"] });
      return ((got.list as UpdateState[] | undefined) ?? [])[0] ?? {};
    };
    const start = async (job: Record<string, unknown>, timeout?: number) => {
      const set = await call(
        "AdminJob/set",
        { create: { job: { kind: "update", ...job } } },
        timeout,
      );
      expect(
        (set.notCreated as Record<string, unknown> | undefined)?.job,
        JSON.stringify(set),
      ).toBeUndefined();
    };
    return {
      async check() {
        await start({ action: "check" });
        return state();
      },
      async apply(version) {
        await start({ action: "apply", version }, 600_000);
        // A cancelled run is still "created"; its outcome is the job's last result.
        return (await state()).lastResult ?? {};
      },
      state,
    };
  }

  return {
    async check() {
      const checked = await request.post("/api/v1/admin/update-jobs", {
        headers,
        data: { type: "check" },
      });
      expect(checked.status(), await checked.text()).toBe(202);
      return (await checked.json()) as UpdateState;
    },
    async apply(version) {
      const applied = await request.post("/api/v1/admin/update-jobs", {
        headers,
        data: { type: "apply", version },
        timeout: 600_000,
      });
      expect(applied.status(), await applied.text()).toBe(202);
      return (await applied.json()) as { ok?: boolean; message?: string };
    },
    async state() {
      const state = await request.get("/api/v1/admin/updates/state", {
        headers,
      });
      expect(state.status()).toBe(200);
      return (await state.json()) as UpdateState;
    },
  };
}

test("Admin update replaces the running app, keeps data and sign-ins", async ({
  browser,
  request,
}) => {
  test.setTimeout(900_000);
  expect(targetVersion, "WGW_ZIP_UPDATE_TARGET").not.toBe("");
  expect(candidateRoot, "WGW_ZIP_UPDATE_CANDIDATE_ROOT").not.toBe("");

  // Before: a browser runs the previous build's worker.
  const returning = await browser.newContext({ baseURL });
  const page = await returning.newPage();
  if (checkServiceWorker) {
    await settleWorker(page);
    await expect
      .poll(() => activeWorkerIsPrevious(returning), { timeout: 30_000 })
      .toBe(true);
  }

  // Data that must survive: a user account, and the admin's own token.
  const adminToken = await token(request, adminUser, adminPass);
  const admin = { Authorization: `Bearer ${adminToken}` };
  await createUser(request, admin, {
    username: seededUser,
    password: seededPass,
    displayName: "Zip update e2e",
  });

  // The update, through the calls the Admin → Updates pane makes.
  const updater = await adminUpdater(request, admin, adminUser);
  const checkBody = await updater.check();
  expect(checkBody.latest?.version).toBe(targetVersion);
  expect(checkBody.updateAvailable).toBe(true);

  const applyBody = await updater.apply(targetVersion);
  expect(applyBody.ok, applyBody.message).toBe(true);

  const stateBody = await updater.state();
  expect(stateBody.installedVersion).toBe(targetVersion);
  expect(stateBody.inProgress).toBe(false);

  // After: tokens from before the update and accounts created before it work.
  expect((await request.get("/api/v1/me", { headers: admin })).status()).toBe(
    200,
  );
  await token(request, seededUser, seededPass);

  if (!checkServiceWorker) {
    await returning.close();
    return;
  }

  // Apache serves these without PHP; they must be the candidate's bytes. An
  // older updater leaves the old ones, and the candidate's first API request
  // replaces them (RootShellSync). PHP's OPcache may run the old code for a
  // few seconds after the swap (revalidate_freq), so keep making requests
  // like a returning user would, within a bound.
  for (const file of ["sw.js", "index.html"]) {
    const want = sha256(readFileSync(`${candidateRoot}/${file}`));
    await expect
      .poll(
        async () => {
          await request.get("/api/v1/health");
          const served = await request.get(`/${file}`, {
            headers: { "Cache-Control": "no-cache" },
          });
          return served.status() === 200
            ? sha256(await served.body())
            : `HTTP ${served.status()}`;
        },
        {
          message: `${file} served after the update`,
          timeout: 30_000,
          intervals: [1_000],
        },
      )
      .toBe(want);
  }

  // The returning browser moves to the new worker without closing its tabs.
  await settleWorker(page);
  await expect
    .poll(() => activeWorkerIsPrevious(returning), { timeout: 60_000 })
    .toBe(false);

  // Its precache holds the candidate's entry script.
  const entry = /<script[^>]+src="([^"]+\.js)"/.exec(
    readFileSync(`${candidateRoot}/index.html`, "utf8"),
  )?.[1];
  expect(entry, "entry script in the candidate index.html").toBeTruthy();
  const cached = await page.evaluate(async (path) => {
    for (const name of await caches.keys()) {
      const keys = await (await caches.open(name)).keys();
      if (keys.some((request) => new URL(request.url).pathname === path))
        return true;
    }
    return false;
  }, entry ?? "");
  expect(cached, `${entry} in the worker's cache`).toBe(true);
  await returning.close();

  // A browser that never saw the old build installs the new worker cleanly.
  const fresh = await browser.newContext({ baseURL });
  const freshPage = await fresh.newPage();
  await settleWorker(freshPage);
  await expect
    .poll(() => activeWorkerIsPrevious(fresh), { timeout: 30_000 })
    .toBe(false);
  await fresh.close();
});
