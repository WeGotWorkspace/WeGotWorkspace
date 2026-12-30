<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

/**
 * A /get answer (RFC 8620 §5.1) picked from the whole list the caller may read: all of it for
 * `ids: null` (bounded by maxObjectsInGet), otherwise the requested ids in order, with the
 * rest `notFound`. For the Projects types (#3226), whose lists are small and read whole.
 */
trait AnswersGetFromList
{
    use HandlesGetArguments;

    /**
     * @param  list<array<string, mixed>>  $all  records with an `id`
     * @param  array<string, mixed>  $args
     * @param  array<string, mixed>  $extra  more response fields, after `accountId`
     * @return array<string, mixed>
     */
    private function answerFromList(string $username, array $all, array $args, string $state, array $extra = []): array
    {
        $ids = $this->requestedIds($args);
        $notFound = [];
        if ($ids === null) {
            $this->guardGetAllBound($all);
            $list = $all;
        } else {
            $byId = array_column($all, null, 'id');
            $list = [];
            foreach ($ids as $id) {
                if (isset($byId[$id])) {
                    $list[] = $byId[$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            ...$extra,
            'state' => $state,
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
