<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryMethod;
use App\Services\Jmap\Admin\AdminDirectoryQueryMethod;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * `Foo/query` of a federation type (#3232): as {@see AdminDirectoryQueryMethod}, and a filter
 * condition is a property the record must equal (`partnerId` for people and invitations).
 */
abstract class FederationQueryMethod extends AdminDirectoryMethod
{
    use HandlesQueryArguments;

    protected function handleAsAdmin(string $username, array $args): array
    {
        $conditions = $this->type instanceof FederationType ? $this->type->filterConditions() : [];
        $filter = $this->queryFilter($args, $conditions);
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
