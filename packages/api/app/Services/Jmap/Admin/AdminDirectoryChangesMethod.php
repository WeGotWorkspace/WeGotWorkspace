<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Snapshots\DigestMapChanges;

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

        return DigestMapChanges::response(
            $username,
            $since,
            $this->states->changesSince($this->type, $since, $this->type->records(), DigestMapChanges::maxChanges($args)),
        );
    }
}
