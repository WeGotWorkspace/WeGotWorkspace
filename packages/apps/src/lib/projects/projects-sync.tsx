import { useEffect } from "react";
import { wgwSettingsStateRead } from "@/lib/api/wgw/http";
import type { AccountReadView } from "@/lib/api/wgw/shared-account-read";
import { useLivePull } from "@/lib/live/use-live-pull";
import { projectsStore, type ProjectsStore } from "@/lib/projects/projects-store";

/**
 * Loads the Projects once for the live shell and reads them again when the server pushes a
 * `Project` state change or the browser comes back online. The Team names come with the
 * settings: when a `UserSettings` ring moved them (a Team joined, left or renamed), the list is
 * built again from the kept answers. Renders nothing.
 */
export function ProjectsSync({
  store = projectsStore(),
  settings = wgwSettingsStateRead,
}: {
  store?: ProjectsStore;
  settings?: Pick<AccountReadView, "subscribe">;
}) {
  useEffect(() => {
    void store.load();
    const onOnline = () => void store.load();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [store]);
  useEffect(() => settings.subscribe(() => void store.load()), [settings, store]);
  useLivePull("Projects", ({ states }) => store.load(states.Project));
  return null;
}
