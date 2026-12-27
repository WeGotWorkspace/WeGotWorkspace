<?php

declare(strict_types=1);

namespace App\Support\Cache;

use Illuminate\Cache\DatabaseStore;
use Illuminate\Cache\FileStore;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use SplFileObject;

/**
 * Deletes expired entries from a file or database cache store.
 *
 * Both stores delete an expired entry only when that same key is read again.
 * A key that is never read again (an availability week under an old
 * fingerprint, a link preview issued for one message, a URL pasted once)
 * otherwise stays on disk or in the `cache` table for good, with the text it
 * holds (#3038). Other drivers expire entries themselves: nothing to do.
 */
final class ExpiredCacheEntryPruner
{
    /** How long a file without a readable expiry may be mid-write. */
    public const UNREADABLE_GRACE_SECONDS = 3600;

    /**
     * @return array{deleted: int, kept: int}
     */
    public function prune(string $storeName): array
    {
        $store = Cache::store($storeName)->getStore();
        if ($store instanceof FileStore) {
            return $this->pruneFiles($store);
        }
        if ($store instanceof DatabaseStore) {
            return $this->pruneRows($store, $storeName);
        }

        return ['deleted' => 0, 'kept' => 0];
    }

    /**
     * @return array{deleted: int, kept: int}
     */
    private function pruneFiles(FileStore $store): array
    {
        $files = $store->getFilesystem();
        $directory = $store->getDirectory();
        if (! $files->isDirectory($directory)) {
            return ['deleted' => 0, 'kept' => 0];
        }

        $now = Carbon::now()->getTimestamp();
        $deleted = 0;
        $kept = 0;
        foreach ($files->allFiles($directory) as $file) {
            $path = $file->getPathname();
            // A file being written can be empty for a moment: an unreadable
            // file is kept while it is recent, and swept once it is old.
            $expiresAt = $this->expiresAt($path) ?? $this->unreadableExpiresAt($path);
            if ($expiresAt <= $now) {
                $files->delete($path);
                $deleted++;
            } else {
                $kept++;
            }
        }

        return ['deleted' => $deleted, 'kept' => $kept];
    }

    /**
     * @return array{deleted: int, kept: int}
     */
    private function pruneRows(DatabaseStore $store, string $storeName): array
    {
        $table = config('cache.stores.'.$storeName.'.table', 'cache');
        $query = $store->getConnection()->table(is_string($table) && $table !== '' ? $table : 'cache');
        $now = Carbon::now()->getTimestamp();

        return [
            'deleted' => (clone $query)->where('expiration', '<=', $now)->delete(),
            'kept' => (clone $query)->count(),
        ];
    }

    private function unreadableExpiresAt(string $path): int
    {
        $modified = @filemtime($path);

        return ($modified === false ? 0 : $modified) + self::UNREADABLE_GRACE_SECONDS;
    }

    /** The file store writes the expiry as the first ten bytes (Unix seconds). */
    private function expiresAt(string $path): ?int
    {
        try {
            $head = (new SplFileObject($path, 'r'))->fread(10);
        } catch (\RuntimeException) {
            return null;
        }

        return is_string($head) && strlen($head) === 10 && ctype_digit($head) ? (int) $head : null;
    }
}
