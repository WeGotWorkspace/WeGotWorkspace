<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * `Foo/query` of an admin type (#3230): the ids in the type's one fixed order (by username
 * or slug), paged with `position`/`limit`, with `total` (the paging rule of #3134). No filter,
 * no sort. The query state is the type's state; queryChanges is not offered
 * (`canCalculateChanges: false`), so a client runs the query again when the state moves.
 */
abstract class AdminDirectoryQueryMethod extends AdminDirectoryMethod
{
    use HandlesQueryArguments;

    protected function handleAsAdmin(string $username, array $args): array
    {
        $this->queryFilter($args, []);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $records = $this->type->records();
        $ids = array_map(static fn (array $record): string => (string) $record['id'], $records);

        return $this->queryResponse($username, $this->states->handOut($this->type, $records), $ids, $position, $limit);
    }
}
