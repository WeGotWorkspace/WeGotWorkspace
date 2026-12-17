import { useEffect } from "react";
import { projectsStore, useProjects, type ProjectsStore } from "@/lib/projects/projects-store";
import { projectsLabels as labels } from "@/projects-ui/src/projects-labels";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { ProjectDot } from "@/settings-core/src/settings-projects-pane";
import { noTeamYetCopy } from "@/share-ui/share-labels";
import "./settings-projects-pane.css";

/**
 * Teams & Projects for someone from outside (#2841 chunk G): the Projects they work on, with
 * the Team each belongs to, read-only. Only the Team's admins add or remove them.
 */
export function SettingsCollaboratorProjects({
  store = projectsStore(),
}: {
  store?: ProjectsStore;
}) {
  const snapshot = useProjects(store);
  useEffect(() => {
    void store.load();
  }, [store]);
  if (snapshot.projects.length === 0) {
    return (
      <SettingsPaneCard>
        <p className="settings-memberships-pane__empty">{noTeamYetCopy}</p>
      </SettingsPaneCard>
    );
  }
  return (
    <SettingsPaneCard title={labels.collaboratorProjectsTitle}>
      <ul className="projects-manage-list">
        {snapshot.projects.map((project) => (
          <li key={project.id} className="projects-manage-row">
            <div className="projects-manage-row__main">
              <span className="projects-manage-row__head projects-manage-row__static">
                <ProjectDot color={project.color} />
                <span className="projects-manage-row__name">{project.name}</span>
              </span>
              <p className="projects-manage-row__contents">
                {labels.collaboratorProjectTeam(project.teamName)}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </SettingsPaneCard>
  );
}
