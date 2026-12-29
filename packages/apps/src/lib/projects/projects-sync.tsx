import { useEffect } from "react";
import { wgwSettingsStateRead } from "@/lib/api/wgw/http";
import type { AccountReadView } from "@/lib/api/wgw/shared-account-read";
import { useLivePull } from "@/lib/live/use-live-pull";
import { projectsStore, type ProjectsStore } from "@/lib/projects/projects-store";

/**
 * Loads the Projects once for the live shell and reads them again when the server pushes a
 * `Project` state change or the browser comes back online. The Team names come with the
 * settings: when a `UserSettings` ring changed the Teams (one joined, left or renamed), the list
 * is built again from the kept answers; a profile-only change does not. Renders nothing.
 */
export function ProjectsSync({
  store = projectsStore(),
  settings = wgwSettingsStateRead,
}: {
  store?: ProjectsStore;
  settings?: Pick<AccountReadView, "read" | "subscribe">;
}) {
  useEffect(() => {
    void store.load();
    const onOnline = () => void store.load();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [store]);
  useEffect(() => {
    // Only a change to the Teams matters here; a display-name save leaves the list alone. The
    // starting Teams come from the same shared answer the Projects load reads (no extra request).
    let teams: string | undefined;
    const teamsOf = (json: Record<string, unknown>) => JSON.stringify(json.groups ?? null);
    void settings.read().then((read) => {
      if (read.ok && teams === undefined) teams = teamsOf(read.json);
    });
    return settings.subscribe((json) => {
      const next = teamsOf(json);
      if (next === teams) return;
      teams = next;
      void store.load();
    });
  }, [settings, store]);
  useLivePull("Projects", ({ states }) => store.load(states.Project));
  return null;
}
