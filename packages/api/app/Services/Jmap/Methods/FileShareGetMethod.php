<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\FileShares\FileShareReader;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/**
 * FileShare/get (#3223): the shares the caller owns and the shares granted to the caller
 * ({@see FileShareReader}). Replaces `GET /files/shares`, `GET /files/shares/{id}` and
 * `GET /files/shared-with-me`. A share the caller neither owns nor holds a grant on is in
 * `notFound`, as the routes answered 404. The state is read before the objects.
 */
final class FileShareGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly FileShareReader $reader,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShare/get';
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
        $ids = $this->requestedIds($args);
        $projection = $this->getProjection($args);
        $snapshot = $this->state->current($username);
        // `ids: []` asks for the state alone (push catch-up): no share is read.
        $all = $ids === [] ? [] : $this->reader->all($username);

        $notFound = [];
        if ($ids === null) {
            $this->guardGetAllBound(array_values($all));
            $list = array_values($all);
        } else {
            $list = [];
            foreach ($ids as $id) {
                if (isset($all[$id])) {
                    $list[] = $all[$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }
        $this->state->remember($username, $snapshot);

        return [
            'accountId' => $username,
            'state' => $snapshot->state,
            'list' => array_map($projection->apply(...), $list),
            'notFound' => $notFound,
        ];
    }
}
