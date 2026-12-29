<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/** `Foo/get` of an admin type (Epic #3216). */
abstract class AdminGetMethod extends AdminMethod
{
    use HandlesGetArguments;

    protected function answer(string $username, array $args): array
    {
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        $records = $this->type->records();
        if ($ids === null) {
            $this->guardGetAllBound($records);
        }
        $byId = [];
        foreach ($records as $record) {
            $byId[(string) $record['id']] = $record;
        }
        $list = [];
        $notFound = [];
        foreach ($ids ?? array_keys($byId) as $id) {
            $id = (string) $id;
            if (isset($byId[$id])) {
                $list[] = $projection->apply($byId[$id]);
            } else {
                $notFound[] = $id;
            }
        }

        return [
            'accountId' => $username,
            'state' => $this->states->handOut($this->type, $records),
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
