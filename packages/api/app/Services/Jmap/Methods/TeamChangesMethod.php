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
 * is `created`, one whose name, members or roles changed is `updated`. A Team in the state that
 * is no longer in the account is `destroyed` only when the caller may still read it (a Team
 * admin or organization admin outside it). Any other id answers `cannotCalculateChanges`, and
 * the client reads `Team/get` again: the state comes from the client and is not signed, so an
 * id the caller cannot read now (one they left, a deleted Team, or a foreign Team's principal
 * id typed into the state) is never turned into a slug.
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
        if (count($goneSlugs) !== count($gone)
            || count($this->teams->read($username, array_map(strval(...), array_values($goneSlugs)))) !== count($goneSlugs)) {
            throw new JmapMethodException('cannotCalculateChanges', 'A Team in this state is no longer readable; read Team/get again.');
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
