<?php

declare(strict_types=1);

namespace App\Services\Mail\Images;

use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;

/**
 * The disk cache of the mail image proxy (#401): one entry per URL (sha256), shared by all
 * users, so a sender sees one fetch however many people open the message. Files only, never the
 * database, under the data disk's `cache/mail-images` (outside the backup, which holds the
 * database and `.env`). Each entry is `<hash>.json` (type, validators, fresh until, ok or failed)
 * plus `<hash>.img`. A hit rewrites the JSON file, so its time is the last use; when the total
 * passes the cap, the least recently used entries go until it is under 90% of it. The running
 * total is kept under a lock and recounted from disk whenever entries are evicted, so it cannot
 * drift for long.
 */
final class MailImageCache
{
    public const DEFAULT_CAP_BYTES = 500 * 1024 * 1024;

    private const TOTAL_KEY = 'mail-image-cache:total';

    private const LOCK = 'mail-image-cache:write';

    public function __construct(
        private readonly Filesystem $disk,
        private readonly int $capBytes = self::DEFAULT_CAP_BYTES,
    ) {}

    public static function fromConfig(): self
    {
        $root = (string) config('wgw.mail_image_cache_path', '');
        if ($root === '') {
            $root = rtrim((string) config('filesystems.disks.wgw_data.root', storage_path('app/wgw-data')), '/').'/cache/mail-images';
        }

        return self::at($root, max(2 * MailImageProxy::MAX_BYTES, (int) config('wgw.mail_image_cache_bytes', self::DEFAULT_CAP_BYTES)));
    }

    public static function at(string $root, int $capBytes = self::DEFAULT_CAP_BYTES): self
    {
        return new self(Storage::build(['driver' => 'local', 'root' => $root, 'throw' => false]), $capBytes);
    }

    public static function key(string $url): string
    {
        return hash('sha256', $url);
    }

    /** @return array{type: string|null, etag: string|null, lastModified: string|null, freshUntil: int, ok: bool, size: int}|null */
    public function get(string $key, bool $use = true): ?array
    {
        $json = $this->disk->get($this->metaKey($key));
        $entry = is_string($json) ? json_decode($json, true) : null;
        if (! is_array($entry) || ! is_int($entry['freshUntil'] ?? null) || ! is_bool($entry['ok'] ?? null)) {
            return null;
        }
        if ($entry['ok'] && ! $this->disk->exists($this->imageKey($key))) {
            return null;
        }
        $found = [
            'type' => is_string($entry['type'] ?? null) ? $entry['type'] : null,
            'etag' => is_string($entry['etag'] ?? null) ? $entry['etag'] : null,
            'lastModified' => is_string($entry['lastModified'] ?? null) ? $entry['lastModified'] : null,
            'freshUntil' => $entry['freshUntil'],
            'ok' => $entry['ok'],
            'size' => (int) ($entry['size'] ?? 0),
        ];
        if ($use) {
            $this->writeMeta($key, $found);
        }

        return $found;
    }

    /** The image's path on disk, for the response. */
    public function imagePath(string $key): string
    {
        return $this->disk->path($this->imageKey($key));
    }

    public function putImage(string $key, string $bytes, string $type, ?string $etag, ?string $lastModified, int $freshUntil): void
    {
        if (strlen($bytes) > $this->capBytes) {
            return;
        }
        $old = $this->get($key, false);
        $this->disk->put($this->imageKey($key), $bytes);
        $this->writeMeta($key, ['type' => $type, 'etag' => $etag, 'lastModified' => $lastModified, 'freshUntil' => $freshUntil, 'ok' => true, 'size' => strlen($bytes)]);
        $this->grow(strlen($bytes) - ($old['size'] ?? 0));
    }

    /** A failure (or a refused body) is remembered until `$freshUntil`, without an image. */
    public function putFailure(string $key, int $freshUntil): void
    {
        $old = $this->get($key, false);
        $this->disk->delete($this->imageKey($key));
        $this->writeMeta($key, ['type' => null, 'etag' => null, 'lastModified' => null, 'freshUntil' => $freshUntil, 'ok' => false, 'size' => 0]);
        $this->grow(-($old['size'] ?? 0));
    }

    /** Keeps an entry (after a 304) fresh until `$freshUntil`. */
    public function refresh(string $key, int $freshUntil): void
    {
        $entry = $this->get($key, false);
        if ($entry !== null) {
            $this->writeMeta($key, [...$entry, 'freshUntil' => $freshUntil]);
        }
    }

    /** The bytes the cache holds now, counted from disk. */
    public function usedBytes(): int
    {
        return array_sum(array_column($this->entries(), 'size'));
    }

    private function grow(int $delta): void
    {
        try {
            Cache::lock(self::LOCK, 30)->block(3, function () use ($delta): void {
                $total = (int) Cache::get(self::TOTAL_KEY, -1);
                $total = $total < 0 ? $this->usedBytes() : $total + $delta;
                if ($total > $this->capBytes || $total < 0) {
                    $total = $this->evict();
                }
                Cache::forever(self::TOTAL_KEY, $total);
            });
        } catch (LockTimeoutException) {
            // Busy: the next write counts again; the total is recounted when it is unknown.
            Cache::forget(self::TOTAL_KEY);
        }
    }

    /** Least recently used first, until the total is under 90% of the cap. Returns the new total. */
    private function evict(): int
    {
        $entries = $this->entries();
        usort($entries, static fn (array $a, array $b): int => $a['usedAt'] <=> $b['usedAt']);
        $total = array_sum(array_column($entries, 'size'));
        $target = intdiv($this->capBytes * 9, 10);
        foreach ($entries as $entry) {
            if ($total <= $target) {
                break;
            }
            $this->disk->delete([$this->imageKey($entry['key']), $this->metaKey($entry['key'])]);
            $total -= $entry['size'];
        }

        return max(0, $total);
    }

    /** @return list<array{key: string, size: int, usedAt: int}> */
    private function entries(): array
    {
        $out = [];
        foreach ($this->disk->allFiles() as $file) {
            if (! str_ends_with($file, '.json')) {
                continue;
            }
            $key = basename($file, '.json');
            $image = $this->imageKey($key);
            $out[] = [
                'key' => $key,
                'size' => $this->disk->exists($image) ? $this->disk->size($image) : 0,
                'usedAt' => $this->disk->lastModified($file),
            ];
        }

        return $out;
    }

    /** @param  array<string, mixed>  $entry */
    private function writeMeta(string $key, array $entry): void
    {
        $this->disk->put($this->metaKey($key), (string) json_encode($entry, JSON_UNESCAPED_SLASHES));
    }

    private function imageKey(string $key): string
    {
        return substr($key, 0, 2).'/'.$key.'.img';
    }

    private function metaKey(string $key): string
    {
        return substr($key, 0, 2).'/'.$key.'.json';
    }
}
