<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Models\Project;
use App\Models\ProjectCollaborator;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Teams\TeamColleagues;
use App\Services\Teams\TeamRoles;

/**
 * The JMAP state of `Project` and `ProjectCollaborator` (#3226): one string for both types, and
 * the `Project` push state. It maps every object the viewer can see to a version:
 *
 * - each Project of the viewer's Teams (archived ones included), and each live Project they
 *   collaborate on from outside (#2841), by its id;
 * - each collaborator of a Project of the viewer's Teams, by `c{row id}`. A removed and re-added
 *   collaborator gets a new row, so a new id;
 * - each of the viewer's Teams, by `team:{slug}`, so joining a Team or a role change there moves
 *   the state before the Team has a Project. These name no object; /changes leaves them out.
 *
 * The version is the Team's Project marker, times two, plus one when the viewer is a team admin of
 * that Team. Every Project and collaborator write bumps the marker of its Team, so an object whose
 * Team changed reads as `updated` (a sibling's change included: a refetch of an unchanged object
 * is harmless). The admin bit moves `mayManage` and the collaborator `email`, which only team
 * admins see. `Project/changes` and `ProjectCollaborator/changes` diff two of these maps.
 *
 * Reads a fixed number of small queries, so the push doorbell can compute it on every round.
 */
final class ProjectJmapState
{
    public const COLLABORATOR_PREFIX = 'c';

    /** Entries for the viewer's Teams themselves: no object of either type, so /changes skips them. */
    private const TEAM_PREFIX = 'team:';

    public function __construct(
        private readonly TeamColleagues $colleagues,
        private readonly TeamRoles $roles,
        private readonly ProjectMarkers $markers,
        private readonly ProjectCollaboratorGrants $grants,
    ) {}

    public function stateFor(string $viewer): string
    {
        return JmapAccountStateCodec::compose($this->versionsFor($viewer));
    }

    /**
     * @return array<string, string> object id => version, Projects and collaborators together
     */
    public function versionsFor(string $viewer): array
    {
        $teamSlugs = $this->colleagues->teamSlugsOf($viewer);
        $collaborating = $this->grants->grantsOf($viewer);
        $slugs = array_values(array_unique([...$teamSlugs, ...array_column($collaborating, 'groupSlug')]));
        if ($slugs === []) {
            return [];
        }
        $markers = $this->markers->markersFor($slugs);
        $admin = array_flip($this->roles->teamAdminSlugsOf($viewer));
        $version = static fn (string $slug): string => (string) (($markers[$slug] ?? 0) * 2 + (isset($admin[$slug]) ? 1 : 0));

        $versions = [];
        foreach ($teamSlugs as $slug) {
            $versions[self::TEAM_PREFIX.$slug] = $version($slug);
        }
        if ($teamSlugs !== []) {
            foreach (Project::query()->whereIn('group_slug', $teamSlugs)->get(['id', 'group_slug']) as $project) {
                $versions[(string) $project->id] = $version((string) $project->group_slug);
            }
            $rows = ProjectCollaborator::query()
                ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
                ->whereIn('projects.group_slug', $teamSlugs)
                ->get(['project_collaborators.id', 'projects.group_slug']);
            foreach ($rows as $row) {
                $versions[self::COLLABORATOR_PREFIX.$row->id] = $version((string) $row->getAttribute('group_slug'));
            }
        }
        foreach ($collaborating as $grant) {
            $versions[$grant['projectId']] ??= $version($grant['groupSlug']);
        }

        return $versions;
    }

    public static function isCollaboratorId(string $id): bool
    {
        return preg_match('/^'.self::COLLABORATOR_PREFIX.'[0-9]+$/', $id) === 1;
    }

    /**
     * The entries of one type from a decoded state.
     *
     * @param  array<string, string>  $versions
     * @return array<string, string>
     */
    public static function ofType(array $versions, bool $collaborators): array
    {
        return array_filter(
            $versions,
            static fn (string|int $id): bool => ! str_starts_with((string) $id, self::TEAM_PREFIX)
                && self::isCollaboratorId((string) $id) === $collaborators,
            ARRAY_FILTER_USE_KEY,
        );
    }
}
