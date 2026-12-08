import { useEffect } from "react";
import { useLivePull } from "@/lib/live/use-live-pull";
import { projectsStore, type ProjectsStore } from "@/lib/projects/projects-store";

/**
 * Loads the Projects once for the live shell and reads them again when the server pushes a
 * `Project` state change or the browser comes back online. Renders nothing.
 */
export function ProjectsSync({ store = projectsStore() }: { store?: ProjectsStore }) {
  useEffect(() => {
    void store.load();
    const onOnline = () => void store.load();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [store]);
  useLivePull("Projects", ({ states }) => store.load(states.Project));
  return null;
}
