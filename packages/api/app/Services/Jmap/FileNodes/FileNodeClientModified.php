<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapRequestContext;
use App\Storage\Local\LocalDiskFiles;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Log;

/**
 * The client's modification time on FileNode/set, a WGW extension to draft-14 behind
 * https://wegotworkspace.org/jmap/filenode-client-modified. With the capability in `using`,
 * `modified` on a create or update becomes the file's mtime on disk. Without it nothing
 * changes: a create reads `modified` only for onExists "newest", and an update refuses it.
 */
final class FileNodeClientModified
{
    /** A time further ahead than this is a wrong clock, so the server's time is stored. */
    private const MAX_AHEAD_SECONDS = 86_400;

    private const FORMAT = '/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/';

    public function __construct(
        private readonly WgwStorage $storage,
        private readonly LocalDiskFiles $localDisk,
        private readonly FileNodeContentHasher $hasher,
        private readonly JmapRequestContext $context,
    ) {}

    /**
     * @param  list<string>  $base
     * @return list<string>
     */
    public function supportedUpdateProps(array $base): array
    {
        return $this->enabled() ? [...$base, 'modified'] : $base;
    }

    /**
     * The modification time to store, in seconds, or null when the client sent none.
     *
     * @param  array<string, mixed>  $payload
     *
     * @throws FileNodeSetError
     */
    public function requested(array $payload): ?int
    {
        if (! $this->enabled() || ! array_key_exists('modified', $payload)) {
            return null;
        }
        $value = $payload['modified'];
        $time = is_string($value)
            && preg_match(self::FORMAT, $value, $parts) === 1
            && checkdate((int) $parts[2], (int) $parts[3], (int) $parts[1])
            ? strtotime($value) : false;
        if ($time === false) {
            throw new FileNodeSetError(['type' => 'invalidProperties', 'description' => 'modified must be a date and time with a time zone.', 'properties' => ['modified']]);
        }
        $now = time();

        return $time > $now + self::MAX_AHEAD_SECONDS ? $now : max(0, $time);
    }

    /** `{size}:{mtime}` of the file a write is about to replace, for {@see stamp()}. */
    public function versionOnDisk(string $key, ?int $modified): ?string
    {
        return $modified === null ? null : $this->hasher->basis($key);
    }

    /**
     * Stores the modification time. Call it after the bytes landed and before the index
     * records the write: version history remembers the mtime it saw.
     *
     * WebDAV ETags are built from size and mtime. New bytes that would keep both of
     * `$replacedVersion` get one second more, so an `If-Match` from before never passes.
     */
    public function stamp(string $key, ?int $modified, ?string $replacedVersion = null): void
    {
        $disk = $this->storage->files();
        if ($modified === null || ! $this->localDisk->isLocal($disk)) {
            return;
        }
        if ($replacedVersion !== null && $replacedVersion === (int) $disk->size($key).':'.$modified) {
            $modified++;
        }
        if (! @touch($this->localDisk->absolutePath($disk, $key), $modified)) {
            Log::error('filenode_client_modified_failed', ['key' => $key]);
        }
    }

    private function enabled(): bool
    {
        return $this->context->uses(JmapCapabilities::FILENODE_CLIENT_MODIFIED);
    }
}
