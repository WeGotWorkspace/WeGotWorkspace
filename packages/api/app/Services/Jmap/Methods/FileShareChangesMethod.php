<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;

/**
 * FileShare/changes (#3223): the versions kept with `sinceState` against the current ones.
 * A share that left the caller's view (revoked, expired, its grant removed or hidden) is
 * `destroyed`; one that came into view is `created`. A state that is not kept any more
 * answers `cannotCalculateChanges`. `hasMoreChanges` is false.
 */
final class FileShareChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly FileShareState $state) {}

    public static function name(): string
    {
        return 'FileShare/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $since = $this->state->versionsAt($username, $sinceState);
        if ($since === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }
        $current = $this->state->current($username);

        $created = [];
        $updated = [];
        foreach ($current->versions as $id => $version) {
            $id = (string) $id;
            if (! array_key_exists($id, $since)) {
                $created[] = $id;
            } elseif ($since[$id] !== $version) {
                $updated[] = $id;
            }
        }
        $destroyed = [];
        foreach (array_keys($since) as $id) {
            if (! array_key_exists($id, $current->versions)) {
                $destroyed[] = (string) $id;
            }
        }
        $this->state->remember($username, $current);

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => $current->state,
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }
}
