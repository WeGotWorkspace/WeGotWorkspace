import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext } from "@playwright/test";
import { adminAddTeamMember, adminCreateTeam, adminCreateUser, ensureAdmin } from "./admin-jmap";
import { api, OWNER, passwordFor } from "./live-matrix";
import { setTeamAdmin } from "./teams-jmap";
import { addCollaborator, createProject } from "./projects-jmap";

/** Project collaborators (#2841): a Team with a lead (team admin) and a mate, a Project, a guest. */

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";
const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "api");

export type CollaboratorWorld = {
  run: string;
  lead: string;
  mate: string;
  team: string;
  project: { id: string; resources: { channelId: string } };
  guest: string;
};

export async function ok(response: Promise<{ status: number; json: unknown }>): Promise<unknown> {
  const { status, json } = await response;
  if (status >= 300) throw new Error(`API ${status}: ${JSON.stringify(json)}`);
  return json;
}

/** Fresh accounts in a fresh Team, a Project of it, and an invited guest on that Project. */
export async function collaboratorWorld(): Promise<CollaboratorWorld> {
  const run = Date.now().toString(36);
  const lead = `e2e-lead-${run}`;
  const mate = `e2e-mate-${run}`;
  const team = `e2e-pc-${run}`;
  for (const username of [lead, mate]) {
    ensureAdmin(
      await adminCreateUser(OWNER, {
        username,
        password: passwordFor(username),
        displayName: username,
        email: `${username}@example.test`,
      }),
      `create ${username}`,
    );
  }
  ensureAdmin(await adminCreateTeam(OWNER, team, team), "create Team");
  for (const member of [lead, mate]) {
    ensureAdmin(await adminAddTeamMember(OWNER, team, member), `add ${member}`);
  }
  await ok(setTeamAdmin(OWNER, team, lead, true));
  const project = (await ok(
    createProject(lead, { teamSlug: team, name: `Launch ${run}` }),
  )) as CollaboratorWorld["project"];
  const added = (await ok(
    addCollaborator(lead, project.id, {
      email: `gina-${run}@outside.example`,
      displayName: `Gina ${run}`,
    }),
  )) as { collaborator: { username: string } };
  return { run, lead, mate, team, project, guest: added.collaborator.username };
}

/** Signs the guest in with a sign-in link issued on the server, as the link mail would. */
export async function openGuest(browser: Browser, username: string): Promise<BrowserContext> {
  const boot =
    '$app = require "bootstrap/app.php"; $app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();';
  const token = execFileSync(
    "php",
    [
      "-r",
      `require "vendor/autoload.php"; ${boot} echo $app->make(App\\Services\\Guest\\GuestSignInLinks::class)->issue($argv[1]);`,
      username,
    ],
    { cwd: apiDir, encoding: "utf8" },
  ).trim();
  const res = await fetch(`${API}/api/v1/auth/guest-sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(`guest sign-in failed: ${res.status} ${await res.text()}`);
  const { access_token: access } = (await res.json()) as { access_token: string };
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1400, height: 900 },
  });
  if (cookie) {
    await context.addCookies([
      {
        name: "wgw_refresh",
        value: cookie.split(";")[0]!.slice("wgw_refresh=".length),
        domain: new URL(APP).hostname,
        path: "/api/v1/auth",
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
  }
  await context.addInitScript((value) => {
    localStorage.setItem("wgw.api.access_token", value);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, access);
  return context;
}
