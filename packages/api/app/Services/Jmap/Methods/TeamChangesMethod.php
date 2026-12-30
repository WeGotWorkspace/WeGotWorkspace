<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Teams\TeamObjects;

/**
 * Team/changes (#3227): diffs the per-Team digests the state carries. A Team the caller joined
 * is `created`, one whose name, members or roles changed is `updated`, one they left or that was
 * deleted is `destroyed`. A Team deleted outside the state's reach (its principal is gone, so
 * its id cannot be named) answers `cannotCalculateChanges`: the client reads `Team/get` again.
 */
final class TeamChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly TeamObjects $teams) {}

    public static function name(): string
    {
        return 'Team/changes';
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
        $sinceState = $this->sinceState($args);
        $since = JmapAccountStateCodec::decompose($sinceState);
        if ($since === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        [$current, $slugs] = $this->teams->stateMap($username);
        $created = [];
        $updated = [];
        foreach ($current as $key => $digest) {
            if (! array_key_exists($key, $since)) {
                $created[] = $slugs[$key];
            } elseif ($since[$key] !== $digest) {
                $updated[] = $slugs[$key];
            }
        }

        $gone = array_values(array_map(strval(...), array_diff(array_keys($since), array_keys($current))));
        $goneSlugs = $this->teams->slugsOfPrincipalIds($gone);
        if (count($goneSlugs) !== count($gone)) {
            throw new JmapMethodException('cannotCalculateChanges', 'A Team in this state no longer exists; read Team/get again.');
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($current),
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => array_values($goneSlugs),
        ];
    }
}
