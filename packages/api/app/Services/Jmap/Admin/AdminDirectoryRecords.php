<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Models\GroupMember;
use App\Models\Principal;
use App\Models\User;
use App\Models\UserMfa;
use App\Services\Admin\AdminConstants;
use App\Services\Projects\ProjectTeamTeardown;
use App\Services\Teams\TeamRoles;
use App\Support\IsoTime;

/**
 * The organization admin's view of users and Teams (#3230), the records of `AdminUser` and
 * `AdminTeam`. Each list is a fixed number of queries whatever the number of users or Teams,
 * because the push read of an open admin page builds it too.
 *
 * Ids are the username and the Team slug. Membership is a JMAP id set on both sides:
 * `AdminUser.teamIds` and `AdminTeam.memberIds`.
 */
final class AdminDirectoryRecords
{
    public function __construct(
        private readonly TeamRoles $roles,
        private readonly ProjectTeamTeardown $projects,
    ) {}

    /**
     * Every user, by username.
     *
     * @return list<array{id: string, username: string, email: string, displayName: string, teamIds: array<string, true>, createdAt: ?string, enabled: bool, isAdmin: bool, mfaEnabled: bool}>
     */
    public function users(): array
    {
        $principals = [];
        foreach (Principal::query()
            ->where('uri', 'like', 'principals/%')
            ->where('uri', 'not like', AdminConstants::GROUP_PREFIX.'%')
            ->get(['uri', 'email', 'displayname']) as $row) {
            $principals[(string) $row->uri] = $row;
        }
        $teamsOf = [];
        foreach ($this->memberships() as $slug => $members) {
            foreach ($members as $username) {
                $teamsOf[$username][$slug] = true;
            }
        }
        $mfaOn = array_fill_keys(
            UserMfa::query()->whereNotNull('enabled_at')->pluck('username')->map(static fn ($u): string => strtolower((string) $u))->all(),
            true,
        );

        $users = [];
        foreach (User::query()->orderBy('username')->get() as $user) {
            $username = (string) $user->username;
            $principal = $principals['principals/'.$username] ?? null;
            $teamIds = $teamsOf[$username] ?? [];
            ksort($teamIds, SORT_STRING);
            $users[] = [
                'id' => $username,
                'username' => $username,
                'email' => (string) ($principal->email ?? ''),
                'displayName' => trim((string) ($principal->displayname ?? '')) ?: $username,
                'teamIds' => $teamIds,
                // The users table keeps no creation time today, so this is null.
                'createdAt' => IsoTime::fromValue($user->getAttribute('created_at')),
                'enabled' => $user->isEnabled(),
                'isAdmin' => $user->is_admin === true,
                'mfaEnabled' => isset($mfaOn[strtolower($username)]),
            ];
        }

        return $users;
    }

    /**
     * Every Team, by slug, with its members, its team admins, and the number of Projects that
     * would go with it (#819: the delete confirmation names it).
     *
     * @return list<array{id: string, name: string, displayName: string, memberIds: array<string, true>, teamAdminIds: array<string, true>, projectCount: int}>
     */
    public function teams(): array
    {
        $rows = Principal::query()
            ->where('uri', 'like', AdminConstants::GROUP_PREFIX.'%')
            ->orderBy('uri')
            ->get(['uri', 'displayname']);
        $slugs = [];
        foreach ($rows as $row) {
            $slugs[] = substr((string) $row->uri, strlen(AdminConstants::GROUP_PREFIX));
        }
        $members = $this->memberships();
        $admins = $this->roles->teamAdminsByTeam($slugs);
        $counts = $this->projects->countsByTeam($slugs);

        $teams = [];
        foreach ($rows as $i => $row) {
            $slug = $slugs[$i];
            $title = trim((string) $row->displayname);
            $teams[] = [
                'id' => $slug,
                'name' => $slug,
                'displayName' => $title !== '' ? $title : $slug,
                'memberIds' => array_fill_keys($members[$slug] ?? [], true),
                'teamAdminIds' => array_fill_keys($admins[$slug] ?? [], true),
                'projectCount' => $counts[$slug] ?? 0,
            ];
        }

        return $teams;
    }

    /**
     * One query: Team slug => usernames of its members, sorted.
     *
     * @return array<string, list<string>>
     */
    private function memberships(): array
    {
        $out = [];
        foreach (GroupMember::query()
            ->join('principals as g', 'g.id', '=', 'groupmembers.principal_id')
            ->join('principals as m', 'm.id', '=', 'groupmembers.member_id')
            ->where('g.uri', 'like', AdminConstants::GROUP_PREFIX.'%')
            ->orderBy('g.uri')
            ->orderBy('m.uri')
            ->get(['g.uri as group_uri', 'm.uri as member_uri']) as $row) {
            $slug = substr((string) $row->getAttribute('group_uri'), strlen(AdminConstants::GROUP_PREFIX));
            $out[$slug][] = basename((string) $row->getAttribute('member_uri'));
        }

        return $out;
    }
}
