<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/**
 * `Foo/get` of an admin type (#3230). A client pages the list with `Foo/query` and gets
 * the page's ids; `ids: null` works only while the whole list fits maxObjectsInGet.
 */
abstract class AdminDirectoryGetMethod extends AdminDirectoryMethod
{
    use HandlesGetArguments;

    protected function handleAsAdmin(string $username, array $args): array
    {
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        $records = $this->type->records();
        if ($ids === null) {
            $this->guardGetAllBound($records);
        }
        $state = $this->states->handOut($this->type, $records);

        $byId = [];
        foreach ($records as $record) {
            $byId[(string) $record['id']] = $record;
        }
        $list = [];
        $notFound = [];
        foreach ($ids ?? array_keys($byId) as $id) {
            $id = (string) $id;
            if (isset($byId[$id])) {
                $list[] = $projection->apply($this->wire($byId[$id]));
            } else {
                $notFound[] = $id;
            }
        }

        return [
            'accountId' => $username,
            'state' => $state,
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
