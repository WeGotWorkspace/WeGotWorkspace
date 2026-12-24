import { Dashboard } from "@/wegotworkspace/src/dashboard/dashboard";
import { useWeGotWorkspaceLogout } from "@/wegotworkspace/src/wegotworkspace-story-logout";

export function WeGotWorkspaceHome() {
  const onLogout = useWeGotWorkspaceLogout();
  return <Dashboard userDisplayName="Demo User" onLogout={onLogout} />;
}
