<?php

declare(strict_types=1);

namespace App\Services\Teams;

use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Settings\GroupDirectoryService;

/**
 * The JMAP `Team` object (#3227): a Team's name and its members, as one viewer may read them.
 *
 * | Viewer                                  | Reads the Team | Member fields                                 |
 * |-----------------------------------------|----------------|-----------------------------------------------|
 * | Member of the Team                      | yes            | `displayName`                                 |
 * | Team admin of it, or organization admin | yes            | `displayName`, `email`, `isTeamAdmin`         |
 * | Anyone else                             | no (`notFound`, like an unknown Team)                          |
 *
 * The account's Teams (`Team/get` with `ids: null`, `Team/changes`, the push state) are the
 * Teams the viewer is a member of. An organization admin outside a Team reads it by id only.
 *
 * The state is `{count}:{principal id}:{digest},...` over those Teams ({@see JmapAccountStateCodec}),
 * so `Team/changes` diffs Teams exactly. It carries no slug, name or address: a principal id and
 * a number. A fixed number of reads per call, whatever the number of Teams or members.
 */
final class TeamObjects
{
    public function __construct(
        private readonly TeamColleagues $colleagues,
        private readonly TeamRoles $roles,
        private readonly GroupDirectoryService $groups,
        private readonly TeamMemberDirectory $directory,
    ) {}

    /**
     * Slugs of the Teams the viewer is a member of, ordered.
     *
     * @return list<string>
     */
    public function accountTeamSlugs(string $viewer): array
    {
        $slugs = $this->colleagues->teamSlugsOf($viewer);
        sort($slugs, SORT_STRING);

        return $slugs;
    }

    /**
     * The Teams among `$slugs` the viewer may read, keyed by slug, each with the id of its
     * group principal. An unknown Team and one the viewer may not read are both left out.
     *
     * @param  list<string>  $slugs
     * @return array<string, array{principalId: int, team: array<string, mixed>}>
     */
    public function read(string $viewer, array $slugs): array
    {
        $memberOf = array_flip($this->colleagues->teamSlugsOf($viewer));
        $readable = [];
        foreach ($slugs as $slug) {
            if (preg_match('/^[a-z0-9_-]+$/', $slug) === 1 && (isset($memberOf[$slug]) || $this->roles->mayManageMembers($viewer, $slug))) {
                $readable[$slug] = AdminConstants::GROUP_PREFIX.$slug;
            }
        }
        if ($readable === []) {
            return [];
        }

        $principals = Principal::query()->whereIn('uri', array_values($readable))->get(['id', 'uri', 'displayname'])->keyBy('uri');
        $memberUris = $this->groups->memberPrincipalUrisByGroupUris(array_values($readable));
        $accounts = [];
        foreach ($this->directory->accounts(array_values(array_unique(array_merge(...array_values($memberUris ?: [[]]))))) as $account) {
            $accounts['principals/'.$account['username']] = $account;
        }
        $admins = $this->roles->teamAdminsByTeam(array_map('strval', array_keys($readable)));

        $out = [];
        foreach ($readable as $slug => $uri) {
            // An all-digit slug (`2026`) is an int array key; the slug is always a string.
            $slug = (string) $slug;
            $principal = $principals->get($uri);
            if ($principal === null) {
                continue;
            }
            $manages = $this->roles->mayManageMembers($viewer, $slug);
            $members = [];
            foreach ($memberUris[$uri] ?? [] as $memberUri) {
                $account = $accounts[$memberUri] ?? null;
                if ($account === null) {
                    continue;
                }
                $members[$account['username']] = $manages
                    ? [
                        'displayName' => $account['displayName'],
                        'email' => $account['email'],
                        'isTeamAdmin' => in_array($account['username'], $admins[$slug] ?? [], true),
                    ]
                    : ['displayName' => $account['displayName']];
            }
            ksort($members, SORT_STRING);
            $name = trim((string) $principal->displayname);
            $out[$slug] = [
                'principalId' => (int) $principal->id,
                'team' => [
                    'id' => $slug,
                    'name' => $name !== '' ? $name : $slug,
                    // An object even when empty or when every username is a number.
                    'members' => (object) $members,
                    'myRights' => ['mayManageMembers' => $manages],
                ],
            ];
        }

        return $out;
    }

    /**
     * The account's Teams as `principal id => digest`, and the slug of each principal id.
     *
     * @return array{0: array<int, string>, 1: array<int, string>}
     */
    public function stateMap(string $viewer): array
    {
        $tokens = [];
        $slugs = [];
        foreach ($this->read($viewer, $this->accountTeamSlugs($viewer)) as $slug => $entry) {
            $key = $entry['principalId'];
            $tokens[$key] = self::digest($entry['team']);
            $slugs[$key] = (string) $slug;
        }

        return [$tokens, $slugs];
    }

    /** The `Team` state: what `Team/get` returns and the push stream rings. */
    public function state(string $viewer): string
    {
        return JmapAccountStateCodec::compose($this->stateMap($viewer)[0]);
    }

    /**
     * Slugs of Teams by group principal id; ids of principals that are gone, or are no Team,
     * are left out.
     *
     * @param  list<string>  $principalIds
     * @return array<int, string>
     */
    public function slugsOfPrincipalIds(array $principalIds): array
    {
        $ids = array_values(array_filter($principalIds, ctype_digit(...)));
        if ($ids === []) {
            return [];
        }
        $out = [];
        foreach (Principal::query()->whereIn('id', array_map(intval(...), $ids))->get(['id', 'uri']) as $row) {
            $uri = (string) $row->uri;
            if (str_starts_with($uri, AdminConstants::GROUP_PREFIX)) {
                $out[(int) $row->id] = substr($uri, strlen(AdminConstants::GROUP_PREFIX));
            }
        }

        return $out;
    }

    /** Forget the membership reads this request cached, after a write. */
    public function forget(): void
    {
        $this->colleagues->forgetRequestState();
        $this->roles->forget();
    }

    /**
     * A decimal digest of what the viewer reads of one Team (the codec takes digits).
     *
     * @param  array<string, mixed>  $team
     */
    private static function digest(array $team): string
    {
        return (string) hexdec(substr(hash('sha256', (string) json_encode($team)), 0, 13));
    }
}
