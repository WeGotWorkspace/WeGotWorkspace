<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Drive\DriveShareService;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/**
 * FileSharePath/get (#3223): the share dialog of one path, replacing
 * `GET /files/shares/at-path`. The id is the virtual path. The owner of the path gets the
 * whole dialog (direct, covering and nested shares, grant sources, effective grants,
 * member access, public shares); someone who may view it gets `myRights` with empty lists,
 * so Docs can enforce view, comment and edit. Anyone else, and a path that cannot be
 * shared, is in `notFound` (the route answered 403 or 400). `ids` is required.
 *
 * It has no state of its own: the FileShare state covers every share it is built from, so a
 * client reads it again when the `FileShare` push type moves.
 */
final class FileSharePathGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly DriveShareService $shares,
        private readonly FileNodeAccountSupport $accounts,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileSharePath/get';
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
        if ($ids === null) {
            throw new JmapMethodException('invalidArguments', 'ids is required: FileSharePath ids are paths.');
        }
        $projection = $this->getProjection($args);
        $snapshot = $this->state->current($username);
        $principal = $this->accounts->principalFor($username);

        $list = [];
        $notFound = [];
        foreach ($ids as $path) {
            try {
                $list[] = $projection->apply(['id' => $path, ...$this->shares->atPath($principal, $path)]);
            } catch (ApiHttpException $e) {
                if ($e->getStatusCode() >= 500) {
                    throw $e;
                }
                $notFound[] = $path;
            }
        }
        $this->state->remember($username, $snapshot);

        return [
            'accountId' => $username,
            'state' => $snapshot->state,
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
