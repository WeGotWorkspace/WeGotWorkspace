<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * `Foo/query` of an admin type (Epic #3216): the ids in the type's one fixed order, paged with
 * `position`/`limit`, with `total` (the paging rule of #3134). A filter condition is a property
 * the record must equal; no sort. The query state is the type's state; queryChanges always
 * answers cannotCalculateChanges, so a client runs the query again when the state moves.
 */
abstract class AdminQueryMethod extends AdminMethod
{
    use HandlesQueryArguments;

    protected function answer(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, $this->type->filterConditions());
        foreach ($filter as $property => $value) {
            if (! is_string($value)) {
                throw new JmapMethodException('invalidArguments', 'The filter condition '.$property.' is a string.');
            }
        }
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $records = $this->type->records();
        $ids = [];
        foreach ($records as $record) {
            foreach ($filter as $property => $value) {
                if ((string) ($record[$property] ?? '') !== $value) {
                    continue 2;
                }
            }
            $ids[] = (string) $record['id'];
        }

        return $this->queryResponse($username, $this->states->handOut($this->type, $records), $ids, $position, $limit);
    }
}
