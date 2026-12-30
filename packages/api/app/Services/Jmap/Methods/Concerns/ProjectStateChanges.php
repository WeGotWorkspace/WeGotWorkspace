<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapMethodException;
use App\Services\Projects\ProjectJmapState;

/**
 * The /changes answer of `Project` and `ProjectCollaborator` (#3226): both types share one state
 * ({@see ProjectJmapState}), and each reports the entries of its own type.
 */
trait ProjectStateChanges
{
    /** @return array<string, mixed> */
    private function stateChanges(string $username, string $sinceState, ProjectJmapState $states, bool $collaborators): array
    {
        $since = JmapAccountStateCodec::decompose($sinceState);
        if ($since === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }
        $now = $states->versionsFor($username);
        $before = ProjectJmapState::ofType($since, $collaborators);
        $current = ProjectJmapState::ofType($now, $collaborators);

        $created = [];
        $updated = [];
        foreach ($current as $id => $version) {
            $id = (string) $id;
            if (! array_key_exists($id, $before)) {
                $created[] = $id;
            } elseif ($before[$id] !== $version) {
                $updated[] = $id;
            }
        }
        $destroyed = [];
        foreach (array_keys($before) as $id) {
            if (! array_key_exists($id, $current)) {
                $destroyed[] = (string) $id;
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => JmapAccountStateCodec::compose($now),
            'hasMoreChanges' => false,
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
        ];
    }
}
