<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Teams\TeamObjects;

/**
 * Team/get (urn:wgw:jmap:teams, #3227): a Team's name and members. `ids: null` gives the Teams
 * the caller is a member of. By id, also a Team the caller may manage without being in it (an
 * organization admin). Unknown Teams and Teams the caller may not read are `notFound` alike.
 * Members are a map of username to `{displayName}`; who may manage the Team also gets `email`
 * and `isTeamAdmin` ({@see TeamObjects}).
 */
final class TeamGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly TeamObjects $teams) {}

    public static function name(): string
    {
        return 'Team/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TEAMS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $ids = $this->requestedIds($args);
        $projection = $this->getProjection($args);
        $found = $this->teams->read($username, $ids ?? $this->teams->accountTeamSlugs($username));
        if ($ids === null) {
            $this->guardGetAllBound(array_keys($found));
        }

        $list = [];
        foreach ($found as $entry) {
            $list[] = $projection->apply($entry['team']);
        }
        $notFound = $ids === null ? [] : array_values(array_diff($ids, array_keys($found)));

        return [
            'accountId' => $username,
            'state' => $this->teams->state($username),
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
