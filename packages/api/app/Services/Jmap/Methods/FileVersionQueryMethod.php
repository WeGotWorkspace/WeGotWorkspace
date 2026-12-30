<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionHistory;

/**
 * FileVersion/query (#3225): the versions of one file, the open head first,
 * then newest `effectiveTime` first. `filter.nodeId` is required; the order
 * is fixed (no sort). Pages by `position`/`limit` with `total` (#3134). A
 * file whose history the caller may not see is `notFound`, whether or not it
 * exists. `queryState` is the FileVersion state; queryChanges is not
 * offered, the client runs the page again when the state moves. A page holds at
 * most {@see MAX_LIMIT} ids, like the REST route it replaced; a larger or absent
 * `limit` is cut to it and the answer's `limit` says so (RFC 8620 §5.5).
 */
final class FileVersionQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public const int MAX_LIMIT = 200;

    public function __construct(
        private readonly FileVersionJmap $versions,
        private readonly VersionAccess $access,
        private readonly VersionHistory $history,
    ) {}

    public static function name(): string
    {
        return 'FileVersion/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, ['nodeId']);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $limit = min($limit ?? self::MAX_LIMIT, self::MAX_LIMIT);
        $nodeId = $filter['nodeId'] ?? null;
        if (! FileVersionJmap::isNodeId($nodeId)) {
            throw new JmapMethodException('invalidArguments', 'filter.nodeId must be a FileNode id.', ['status' => 400, 'code' => 'bad_request']);
        }
        /** @var string $nodeId */
        $ids = $this->versions->run(fn (): array => $this->history->ids(
            $this->access->nodeFor($nodeId, $this->versions->principal($username)),
        ));

        return $this->queryResponse($username, $this->versions->state($username), $ids, $position, $limit);
    }
}
