<?php

declare(strict_types=1);

namespace App\Services\Projects;

use App\Models\CalendarInstance;
use App\Models\ChatChannelMeta;
use App\Models\Principal;
use App\Models\ProjectCollaborator;
use App\Models\ProjectDmGrant;
use App\Models\User;
use App\Services\Admin\AdminConstants;
use App\Services\Teams\TeamMembershipReader;

/**
 * Who a Project collaborator may message, and who may message them (Epic #2841).
 *
 * A DM is allowed between a collaborator and a member of a Team that owns one of the
 * collaborator's live Projects. It is never between two collaborators, and never a Team
 * channel: the collaborator reaches the Project channel only. The member owns the DM
 * collection; a {@see ProjectDmGrant} opens it to the collaborator, and the grant stops
 * counting when the collaborator leaves the Project (see {@see ProjectCollaboratorGrants}).
 */
final class ProjectDirectMessages
{
    public function __construct(
        private readonly ProjectCollaboratorGrants $grants,
        private readonly TeamMembershipReader $membership,
    ) {}

    /**
     * The pair as {member, collaborator}, or null when the two may not message through a Project.
     *
     * @return array{member: string, collaborator: string}|null
     */
    public function pairOf(string $a, string $b): ?array
    {
        $a = strtolower(trim($a));
        $b = strtolower(trim($b));
        // When both directions hold (each is a member of a Team the other collaborates on), the
        // lexicographically smaller username is the member, so both callers pick one owner.
        $orientations = $a < $b ? [[$a, $b], [$b, $a]] : [[$b, $a], [$a, $b]];
        foreach ($orientations as [$member, $collaborator]) {
            $teams = array_column($this->membership->teamsOf($member), 'slug');
            foreach ($this->grants->grantsOf($collaborator) as $grant) {
                if (in_array($grant['groupSlug'], $teams, true)) {
                    return ['member' => $member, 'collaborator' => $collaborator];
                }
            }
        }

        return null;
    }

    /** Opens the member's DM collection to the collaborator; idempotent. */
    public function open(int $calendarId, string $member, string $collaborator): void
    {
        ProjectDmGrant::query()->firstOrCreate(
            ['calendar_id' => $calendarId, 'username' => $collaborator],
            ['owner_username' => $member],
        );
        $this->grants->forget();
    }

    /**
     * The people the user may start a DM with through a Project: a collaborator gets the members
     * of the Teams of their Projects, a member gets the collaborators of their Teams' Projects.
     *
     * @return list<array{username: string, displayName: string, origin: string}>
     */
    public function peopleOf(string $username): array
    {
        $username = strtolower(trim($username));
        // Members of the Teams on the caller's live grants, and the collaborators of the caller's Teams.
        $usernames = [];
        foreach ($this->grants->grantsOf($username) as $grant) {
            foreach ($this->membership->memberUsernamesOf($grant['groupSlug']) as $member) {
                $usernames[strtolower((string) $member)] = true;
            }
        }
        $slugs = array_column($this->membership->teamsOf($username), 'slug');
        if ($slugs !== []) {
            foreach (ProjectCollaborator::query()
                ->join('projects', 'projects.id', '=', 'project_collaborators.project_id')
                ->whereNull('projects.archived_at')
                ->whereIn('projects.group_slug', $slugs)
                ->pluck('project_collaborators.username')
                ->all() as $collaborator) {
                $usernames[strtolower((string) $collaborator)] = true;
            }
        }
        $usernames = array_values(array_filter(
            array_map('strval', array_keys($usernames)),
            static fn (string $name): bool => $name !== $username,
        ));
        if ($usernames === []) {
            return [];
        }

        $users = User::query()->whereIn('username', $usernames)->get(['username', 'origin', 'enabled'])
            ->keyBy(static fn (User $user): string => strtolower((string) $user->username));
        $principals = Principal::query()
            ->whereIn('uri', array_map(static fn (string $name): string => 'principals/'.$name, $usernames))
            ->get(['uri', 'displayname'])
            ->keyBy(static fn (Principal $principal): string => strtolower(substr((string) $principal->uri, strlen('principals/'))));

        $people = [];
        foreach ($usernames as $name) {
            $user = $users->get($name);
            $principal = $principals->get($name);
            if ($principal === null || ($user !== null && ! $user->enabled)) {
                continue;
            }
            $display = trim((string) ($principal->displayname ?? ''));
            $people[] = [
                'username' => $name,
                'displayName' => $display !== '' ? $display : $name,
                'origin' => (string) ($user->origin ?? User::ORIGIN_LOCAL),
            ];
        }
        usort($people, static fn (array $x, array $y): int => strcasecmp($x['displayName'], $y['displayName']));

        return $people;
    }

    /**
     * A DM a collaborator reached through a grant is the member's own collection, named after the
     * collaborator; the collaborator sees the owner's name instead.
     */
    public function channelName(string $username, string $ownPrincipalUri, CalendarInstance $instance, string $kind, bool $isSharee): string
    {
        $name = trim((string) ($instance->displayname ?? ''));
        $ownerUri = strtolower((string) $instance->principaluri);
        if ($kind !== ChatChannelMeta::KIND_DM || $isSharee || $ownerUri === strtolower($ownPrincipalUri)
            || str_starts_with($ownerUri, AdminConstants::GROUP_PREFIX)) {
            return $name;
        }
        $owner = substr($ownerUri, strlen('principals/'));

        return trim((string) Principal::forUsername($owner)?->displayname) ?: $owner;
    }
}
