<?php

declare(strict_types=1);

namespace App\Services\Teams;

use App\Dav\Server\AccountPrincipalFilter;
use App\Exceptions\ApiHttpException;
use App\Models\Principal;
use App\Models\TeamAdmin;
use App\Models\User;
use App\Services\Admin\AdminConstants;
use App\Services\Settings\GroupDirectoryService;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Member writes on one Team, and the users a team admin may add to it (#2278). The JMAP
 * `Team` and `TeamCandidate` methods (#3227) call it; {@see TeamObjects} reads the rosters.
 *
 * {@see candidates()} is the one place where the team-admin role shows someone a user
 * outside their Teams: name, username and email, nothing else. Every write and the
 * candidate search check {@see TeamRoles::mayManageMembers()} itself, and answer a Team the
 * caller may not manage exactly like a Team that does not exist.
 */
final class TeamMemberDirectory
{
    public const CANDIDATE_LIMIT = 20;

    public const CANDIDATE_MIN_QUERY = 2;

    /** Type-ahead with debounce stays under this. One `TeamCandidate/query` is one request. */
    public const CANDIDATE_REQUESTS_PER_MINUTE = 60;

    private const CANDIDATE_LIMITER = 'wgw-team-candidates';

    public function __construct(
        private readonly TeamRoles $roles,
        private readonly GroupDirectoryService $groups,
    ) {}

    public function setMembership(string $viewer, string $groupSlug, string $username, bool $member): void
    {
        $groupUri = $this->manageableTeamUri($viewer, $groupSlug);
        $username = $this->existingUsername($username);
        if (! $member) {
            $this->keepingATeamAdmin($groupSlug, $username, fn () => $this->groups->setMembership($groupUri, $username, $member));

            return;
        }
        $this->groups->setMembership($groupUri, $username, $member);
    }

    public function setTeamAdmin(string $viewer, string $groupSlug, string $username, bool $teamAdmin): void
    {
        $groupUri = $this->manageableTeamUri($viewer, $groupSlug);
        $username = $this->existingUsername($username);
        if (! $teamAdmin) {
            $this->keepingATeamAdmin($groupSlug, $username, fn () => $this->roles->dismiss($groupSlug, $username));

            return;
        }
        if (! in_array('principals/'.$username, $this->groups->memberPrincipalUris($groupUri), true)) {
            throw new ApiHttpException(409, 'Only a member of the team can be its team admin.', 'not_a_member');
        }
        $this->roles->appoint($groupSlug, $username);
    }

    /**
     * A Team that has a team admin keeps one: dismissing or removing the last is refused. The
     * Team's admin rows are locked and read again inside the write's own transaction, so two
     * admins dismissing or removing each other at once cannot both pass.
     */
    private function keepingATeamAdmin(string $groupSlug, string $username, \Closure $write): void
    {
        DB::connection('wgw')->transaction(function () use ($groupSlug, $username, $write): void {
            $admins = TeamAdmin::query()->where('group_slug', trim($groupSlug))->lockForUpdate()->pluck('username')->map(strval(...))->all();
            if ($admins === [TeamMembershipReader::normalise($username)]) {
                throw new ApiHttpException(409, 'A Team needs at least one team admin. Appoint another first.', 'last_team_admin');
            }
            $write();
        });
    }

    /**
     * Every user whose name, username or email contains the query, members of the Team
     * included (flagged), ordered by username. Matched in PHP, so `%` and `_` are plain
     * characters. The caller pages through them at most {@see CANDIDATE_LIMIT} at a time.
     *
     * @return list<array{username: string, displayName: string, email: string, isMember: bool}>
     */
    public function candidates(string $viewer, string $groupSlug, string $query): array
    {
        $groupUri = $this->manageableTeamUri($viewer, $groupSlug);
        $this->consumeCandidateBudget($viewer);

        $query = mb_strtolower(trim($query));
        if (mb_strlen($query) < self::CANDIDATE_MIN_QUERY) {
            throw new ApiHttpException(
                400,
                'text must be at least '.self::CANDIDATE_MIN_QUERY.' characters.',
                'invalidProperties',
                ['text'],
            );
        }

        $members = $this->groups->memberPrincipalUris($groupUri);

        $out = [];
        foreach ($this->accounts(null) as $user) {
            $haystack = mb_strtolower($user['username']."\n".$user['displayName']."\n".$user['email']);
            if (str_contains($haystack, $query)) {
                $out[] = $user + ['isMember' => in_array('principals/'.$user['username'], $members, true)];
            }
        }

        return $out;
    }

    /** The Team exists and the viewer may add, remove, appoint and dismiss its members. */
    public function mayManage(string $viewer, string $groupSlug): bool
    {
        return $this->roles->mayManageMembers($viewer, $groupSlug)
            && Principal::query()->where('uri', AdminConstants::GROUP_PREFIX.$groupSlug)->exists();
    }

    /**
     * The Team's principal uri when it exists and the viewer may manage its members. An
     * unknown Team and one the viewer may not manage give the same 404.
     */
    private function manageableTeamUri(string $viewer, string $groupSlug): string
    {
        $groupUri = AdminConstants::GROUP_PREFIX.$groupSlug;
        if (! $this->roles->mayManageMembers($viewer, $groupSlug)
            || ! Principal::query()->where('uri', $groupUri)->exists()) {
            throw new ApiHttpException(404, 'Team not found.', 'not_found');
        }

        return $groupUri;
    }

    /** The normalised username of an existing account; the 404 of an unknown user otherwise. */
    public function existingUsername(string $username): string
    {
        $username = TeamMembershipReader::normalise($username);
        $uri = 'principals/'.$username;
        if (! AccountPrincipalFilter::isAccountPrincipalUri($uri) || ! Principal::query()->where('uri', $uri)->exists()) {
            throw new ApiHttpException(404, 'User not found.', 'not_found');
        }

        return $username;
    }

    /**
     * Accounts (rows in `users`) with their principal's name and email, ordered by username.
     * Group principals and principals without an account are never returned.
     *
     * @param  list<string>|null  $uris  limit to these principal uris; null for every account
     * @return list<array{username: string, displayName: string, email: string}>
     */
    public function accounts(?array $uris): array
    {
        $accounts = User::query();
        if ($uris !== null) {
            $usernames = [];
            foreach ($uris as $uri) {
                if (preg_match('#^principals/([^/]+)$#', $uri, $matches) === 1 && $matches[1] !== 'groups') {
                    $usernames[] = $matches[1];
                }
            }
            if ($usernames === []) {
                return [];
            }
            $accounts->whereIn('username', $usernames);
        }
        $usernames = array_map(strval(...), $accounts->orderBy('username')->pluck('username')->all());
        if ($usernames === []) {
            return [];
        }

        $principals = Principal::query()
            ->whereIn('uri', array_map(static fn (string $username): string => 'principals/'.$username, $usernames))
            ->get(['uri', 'displayname', 'email'])
            ->keyBy('uri');

        $out = [];
        foreach ($usernames as $username) {
            $row = $principals->get('principals/'.$username);
            if ($row === null) {
                continue;
            }
            $displayName = trim((string) $row->displayname);
            $out[] = [
                'username' => $username,
                'displayName' => $displayName !== '' ? $displayName : $username,
                'email' => trim((string) $row->email),
            ];
        }

        return $out;
    }

    private function consumeCandidateBudget(string $viewer): void
    {
        $key = self::CANDIDATE_LIMITER.':user:'.TeamMembershipReader::normalise($viewer);
        if (RateLimiter::tooManyAttempts($key, self::CANDIDATE_REQUESTS_PER_MINUTE)) {
            throw new ApiHttpException(
                429,
                'Too many requests.',
                'rate_limited',
                [],
                ['Retry-After' => max(1, RateLimiter::availableIn($key))],
            );
        }
        RateLimiter::hit($key, 60);
    }
}
