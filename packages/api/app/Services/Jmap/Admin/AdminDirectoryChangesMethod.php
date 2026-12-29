<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;

/**
 * `Foo/changes` of an admin type (#3230): the diff between the stored map of `sinceState`
 * and the records now. `maxChanges` caps the answer; the rest comes with `hasMoreChanges`
 * from an intermediate state.
 */
abstract class AdminDirectoryChangesMethod extends AdminDirectoryMethod
{
    use ValidatesChangesArguments;

    protected function handleAsAdmin(string $username, array $args): array
    {
        $since = $this->sinceState($args);
        $maxChanges = $args['maxChanges'] ?? null;
        $changes = $this->states->changesSince($this->type, $since, $this->type->records(), is_int($maxChanges) ? $maxChanges : null);
        if ($changes === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return [
            'accountId' => $username,
            'oldState' => $since,
            'newState' => $changes['newState'],
            'hasMoreChanges' => $changes['hasMoreChanges'],
            'created' => $changes['created'],
            'updated' => $changes['updated'],
            'destroyed' => $changes['destroyed'],
        ];
    }
}
