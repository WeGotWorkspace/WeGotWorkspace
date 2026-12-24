import { useEffect, useState } from "react";
import { Dashboard } from "@/wegotworkspace/src/dashboard/dashboard";
import {
  fetchWeGotWorkspaceHomeState,
  MOCK_HOME_STATE,
  type WeGotWorkspaceHomeState,
} from "@/wegotworkspace/src/wegotworkspace-home-state";
import { useWeGotWorkspaceLogout } from "@/wegotworkspace/src/wegotworkspace-story-logout";

/** The suite home: the dashboard, with the signed-in user's name from the settings state. */
export function WeGotWorkspaceLiveHome() {
  const onLogout = useWeGotWorkspaceLogout();
  const [homeState, setHomeState] = useState<WeGotWorkspaceHomeState>(MOCK_HOME_STATE);

  useEffect(() => {
    let cancelled = false;
    void fetchWeGotWorkspaceHomeState().then((next) => {
      if (!cancelled) setHomeState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Dashboard
      userDisplayName={homeState.userDisplayName}
      userEmail={homeState.userEmail}
      onLogout={onLogout}
    />
  );
}
