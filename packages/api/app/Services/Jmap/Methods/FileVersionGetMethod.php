<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Versions\FileVersionJmap;
use App\Services\Versions\VersionAccess;

/**
 * FileVersion/get (#3225): versions by id. `ids: null` is refused: history
 * spans every file the caller may edit, so a client lists one file with
 * FileVersion/query first. A version of a file whose history the caller may
 * not see is `notFound`, like one that does not exist ({@see VersionAccess}).
 */
final class FileVersionGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly FileVersionJmap $versions,
        private readonly VersionAccess $access,
    ) {}

    public static function name(): string
    {
        return 'FileVersion/get';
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
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        if ($ids === null) {
            throw new JmapMethodException('requestTooLarge', 'ids is required: list a file with FileVersion/query.');
        }
        $principal = $this->versions->principal($username);
        $rows = FileVersion::query()->whereIn('version_id', $ids)->get()->keyBy('version_id');
        $visible = [];
        $mayRead = [];
        foreach ($ids as $id) {
            $row = $rows->get($id);
            if (! $row instanceof FileVersion) {
                continue;
            }
            $documentId = (string) $row->document_id;
            $mayRead[$documentId] ??= $this->mayRead($documentId, $principal);
            if ($mayRead[$documentId]) {
                $visible[] = $row;
            }
        }
        $found = [];
        $list = [];
        foreach ($this->versions->records($visible) as $record) {
            $found[$record['id']] = true;
            $list[] = $projection->apply($record);
        }

        return [
            'accountId' => $username,
            'state' => $this->versions->state($username),
            'list' => $list,
            'notFound' => array_values(array_filter($ids, static fn (string $id): bool => ! isset($found[$id]))),
        ];
    }

    /** @param  array{username: string, role: string}  $principal */
    private function mayRead(string $documentId, array $principal): bool
    {
        try {
            $this->access->nodeFor($documentId, $principal);

            return true;
        } catch (ApiHttpException) {
            return false;
        }
    }
}
