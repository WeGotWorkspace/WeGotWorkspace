<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Models\JmapFileNode;
use App\Models\ProjectCollaborator;
use App\Models\ProjectDmGrant;
use App\Models\ProjectResource;
use App\Services\Teams\TeamMembershipReader;

/**
 * What a collaborator grant opens (Epic #2841, chunk B), computed on read from
 * `project_collaborators` and `project_resources`. Nothing is copied per resource, so a resource
 * added to the Project later is reachable at once, and one removed is refused at once.
 *
 * Only live Projects count: archive removes the collaborators, and a Project row that is gone
 * takes its rows with it. Answers are memoised per user for one request (scoped binding);
 * {@see forget()} after a write in the same request.
 *
 * The grant is web only. No class under `app/Dav` reads this one, so a DAV client never lists a
 * Project resource through it (`ProjectCollaboratorDavInvisibleTest`).
 */
final class ProjectCollaboratorGrants
{
    /** @var array<string, list<array{projectId: string, groupSlug: string, version: int}>> */
    private array $grants = [];

    /** @var array<string, array<int, string>> */
    private array $calendars = [];

    /** @var array<string, array<string, string>> */
    private array $folders = [];

    /** @var array<string, array<int, array{owner: string, projectId: string, version: int}>> */
    private array $directMessages = [];

    public function __construct(private readonly TeamMembershipReader $membership) {}

    /**
     * The live Projects the user is a collaborator of, ordered by Project id.
     *
     * @return list<array{projectId: string, groupSlug: string, version: int}>
     */
    public function grantsOf(string $username): array
    {
        $username = self::normalize($username);
        if ($username === '') {
            return [];
        }

        return $this->grants[$username] ??= array_values(array_map(
            static fn (ProjectCollaborator $row): array => [
                'projectId' => (string) $row->project_id,
                'groupSlug' => (string) $row->getAttribute('group_slug'),
                'version' => (int) $row->id,
            ],
            ProjectCollaborator::query()
                ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
                ->where('project_collaborators.username', $username)
                ->whereNull('projects.archived_at')
                ->orderBy('project_collaborators.project_id')
                ->get(['project_collaborators.id', 'project_collaborators.project_id', 'projects.group_slug'])
                ->all(),
        ));
    }

    /** @return list<string> */
    public function projectIdsOf(string $username): array
    {
        return array_column($this->grantsOf($username), 'projectId');
    }

    public function isCollaboratorOf(string $username, string $projectId): bool
    {
        return in_array(strtolower(trim($projectId)), $this->projectIdsOf($username), true);
    }

    /**
     * `calendars.id` => Project id of every CalDAV-backed resource (calendar, task list,
     * notebook, channel) of the user's Projects.
     *
     * @return array<int, string>
     */
    public function calendarIdsOf(string $username): array
    {
        $username = self::normalize($username);
        if (isset($this->calendars[$username])) {
            return $this->calendars[$username];
        }
        $projectIds = $this->projectIdsOf($username);
        $out = [];
        if ($projectIds !== []) {
            foreach (ProjectResource::query()
                ->whereIn('project_id', $projectIds)
                ->whereIn('kind', array_map(static fn (ProjectKind $kind): string => $kind->value, ProjectKind::collections()))
                ->get(['project_id', 'locator']) as $resource) {
                $out[(int) $resource->locator] = (string) $resource->project_id;
            }
        }

        foreach ($this->directMessagesOf($username) as $calendarId => $dm) {
            $out[$calendarId] = $dm['projectId'];
        }

        return $this->calendars[$username] = $out;
    }

    /**
     * The DM collections a Team member opened to this collaborator, by `calendars.id`. A grant
     * counts only while the collaborator still works on a live Project of one of the owner's
     * Teams; the Project that makes it count is `projectId`.
     *
     * @return array<int, array{owner: string, projectId: string, version: int}>
     */
    public function directMessagesOf(string $username): array
    {
        $username = self::normalize($username);
        if ($username === '') {
            return [];
        }
        if (isset($this->directMessages[$username])) {
            return $this->directMessages[$username];
        }
        $out = [];
        $grants = $this->grantsOf($username);
        $ownTeams = null;
        foreach (ProjectDmGrant::query()->where('username', $username)->get() as $row) {
            $owner = (string) $row->owner_username;
            // Either side's live grant on a Team of the other keeps the DM open (a mutual pair
            // has two directions; dropping one must not orphan the thread).
            $ownerTeams = array_column($this->membership->teamsOf($owner), 'slug');
            $projectId = null;
            foreach ($grants as $grant) {
                if (in_array($grant['groupSlug'], $ownerTeams, true)) {
                    $projectId = $grant['projectId'];

                    break;
                }
            }
            if ($projectId === null) {
                $ownTeams ??= array_column($this->membership->teamsOf($username), 'slug');
                foreach ($this->grantsOf($owner) as $grant) {
                    if (in_array($grant['groupSlug'], $ownTeams, true)) {
                        $projectId = $grant['projectId'];

                        break;
                    }
                }
            }
            if ($projectId !== null) {
                $out[(int) $row->calendar_id] = [
                    'owner' => $owner,
                    'projectId' => $projectId,
                    'version' => (int) $row->id,
                ];
            }
        }

        return $this->directMessages[$username] = $out;
    }

    /**
     * The collaborators a DM collection is opened to, for its roster.
     *
     * @return list<string>
     */
    public function dmCollaboratorsOf(int $calendarId): array
    {
        $out = [];
        foreach (ProjectDmGrant::query()->where('calendar_id', $calendarId)->pluck('username') as $username) {
            if (isset($this->directMessagesOf((string) $username)[$calendarId])) {
                $out[] = (string) $username;
            }
        }

        return $out;
    }

    /** Whether the grant opens this collection (any CalDAV-backed kind). */
    public function opensCalendar(string $username, int $calendarId): bool
    {
        return isset($this->calendarIdsOf($username)[$calendarId]);
    }

    /**
     * The Team principal uris that own the user's Project collections.
     *
     * @return list<string>
     */
    public function ownerPrincipalUrisOf(string $username): array
    {
        return array_values(array_unique([
            ...array_map(
                static fn (array $grant): string => 'principals/groups/'.$grant['groupSlug'],
                $this->grantsOf($username),
            ),
            // A DM a member opened to them stays the member's own collection.
            ...array_map(
                static fn (array $dm): string => 'principals/'.$dm['owner'],
                array_values($this->directMessagesOf($username)),
            ),
        ]));
    }

    /**
     * Storage key (`groups/{team}/{name}`) => Project id of each live Project folder the grant
     * opens. Follows renames: the key is read from the folder's node id.
     *
     * @return array<string, string>
     */
    public function folderKeysOf(string $username): array
    {
        $username = self::normalize($username);
        if (isset($this->folders[$username])) {
            return $this->folders[$username];
        }
        $projectIds = $this->projectIdsOf($username);
        $out = [];
        if ($projectIds !== []) {
            $projectByNode = [];
            foreach (ProjectResource::query()
                ->whereIn('project_id', $projectIds)
                ->where('kind', ProjectKind::DriveFolder->value)
                ->get(['project_id', 'locator']) as $resource) {
                $projectByNode[(string) $resource->locator] = (string) $resource->project_id;
            }
            if ($projectByNode !== []) {
                foreach (JmapFileNode::query()
                    ->whereIn('node_id', array_keys($projectByNode))
                    ->whereNull('deleted_at')
                    ->get(['node_id', 'storage_key']) as $node) {
                    $out[trim((string) $node->storage_key, '/')] = $projectByNode[(string) $node->node_id];
                }
            }
        }

        return $this->folders[$username] = $out;
    }

    /** The Project folder storage key that is this key or contains it, or null. */
    public function folderKeyContaining(string $username, string $storageKey): ?string
    {
        $storageKey = trim((string) preg_replace('#/+#', '/', $storageKey), '/');
        foreach (array_keys($this->folderKeysOf($username)) as $folderKey) {
            if ($storageKey === $folderKey || str_starts_with($storageKey, $folderKey.'/')) {
                return $folderKey;
            }
        }

        return null;
    }

    /**
     * A stable fingerprint of the grant set: `projectId:version` lines. Adding or removing a
     * collaborator changes it for that user, also when a remove and a re-add land between two
     * reads (the re-added row has a new id). Empty for a user with no grant.
     */
    public function fingerprintOf(string $username): string
    {
        return implode("\n", [
            ...array_map(
                static fn (array $grant): string => $grant['projectId'].':'.$grant['version'],
                $this->grantsOf($username),
            ),
            ...array_map(
                static fn (int $calendarId, array $dm): string => 'dm'.$calendarId.':'.$dm['version'],
                array_keys($this->directMessagesOf($username)),
                array_values($this->directMessagesOf($username)),
            ),
        ]);
    }

    public function forget(): void
    {
        $this->grants = [];
        $this->calendars = [];
        $this->folders = [];
        $this->directMessages = [];
    }

    private static function normalize(string $username): string
    {
        $username = strtolower(trim($username));

        return str_starts_with($username, 'share:') ? '' : $username;
    }
}
