import type { components } from "@wgw/openapi-types/openapi-types";
import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

type Schemas = components["schemas"];
export type GoogleMigrationState = Schemas["GoogleMigrationState"];
export type GoogleMigrationConnection = Schemas["GoogleMigrationConnection"];
export type GoogleMigrationAccessTest = Schemas["GoogleMigrationAccessTest"];
export type GoogleMigrationInventory = Schemas["GoogleMigrationInventory"];
export type GoogleMigrationPerson = Schemas["GoogleMigrationPerson"];
export type GoogleMigrationSharedDrive = Schemas["GoogleMigrationSharedDrive"];
export type GoogleMigrationProgress = Schemas["GoogleMigrationProgress"];
export type GoogleMigrationReport = Schemas["GoogleMigrationReport"];
export type GoogleMigrationStartOptions = Schemas["GoogleMigrationStartRequest"]["options"];

/** Move a whole Google Workspace organization (Epic #2930): admin endpoints. */
export type GoogleMigrationApi = {
  state: () => Promise<GoogleMigrationState>;
  connect: (key: string, adminEmail: string) => Promise<GoogleMigrationConnection>;
  disconnect: () => Promise<void>;
  test: () => Promise<GoogleMigrationAccessTest>;
  inventory: () => Promise<GoogleMigrationInventory>;
  start: (options: GoogleMigrationStartOptions) => Promise<GoogleMigrationProgress>;
  step: (runId: number) => Promise<GoogleMigrationProgress>;
  progress: (runId: number) => Promise<GoogleMigrationProgress>;
  cancel: (runId: number) => Promise<GoogleMigrationProgress>;
  report: (runId: number) => Promise<GoogleMigrationReport>;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await wgwFetch(`/admin/google-migration${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `${method} ${path || "/"} failed (${res.status})`;
    try {
      const payload = (await res.json()) as { error?: unknown };
      if (typeof payload.error === "string" && payload.error !== "") message = payload.error;
    } catch {
      // Keep the status message.
    }
    throw new WgwRequestError(message, res.status);
  }
  return (await wgwReadJson(res)) as T;
}

export const googleMigrationApi: GoogleMigrationApi = {
  state: () => call("GET", ""),
  connect: async (key, adminEmail) =>
    (
      await call<{ connection: GoogleMigrationConnection }>("PUT", "/connection", {
        key,
        adminEmail,
      })
    ).connection,
  disconnect: async () => {
    await call("DELETE", "/connection");
  },
  test: () => call("POST", "/connection/tests"),
  inventory: () => call("GET", "/inventory"),
  start: (options) => call("POST", "/runs", { options }),
  step: (runId) => call("POST", `/runs/${runId}/steps`),
  progress: (runId) => call("GET", `/runs/${runId}`),
  cancel: (runId) => call("DELETE", `/runs/${runId}`),
  report: (runId) => call("GET", `/runs/${runId}/report`),
};
