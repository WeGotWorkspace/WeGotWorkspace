<?php

declare(strict_types=1);

namespace App\Services\LinkPreviews;

use App\Models\LinkPreviewImage;
use App\Storage\WgwStorage;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Content-addressed store for outside preview images and site icons (#2492).
 *
 * Only PNG, JPEG, WebP and GIF (and ICO for icons) are kept, when the magic
 * bytes and `getimagesizefromstring` agree. SVG never is. Images are not
 * re-encoded (GD is not in our Docker images), so they are served with
 * `nosniff` and a sandboxing CSP.
 *
 * The 1 GB cap holds on every write: the total comes from the table, never
 * from memory, and images are evicted until the new one fits. Images no sent
 * message embeds go first (oldest `last_used_at` first), so fetching many
 * previews never flushes the images in other people's messages while
 * unembedded ones are left. Sum, eviction and write run under one cache
 * lock, so concurrent writes cannot overshoot the cap. A single image larger
 * than the cap, a busy lock or a failed write skips the image; the preview
 * keeps its text.
 */
final class LinkPreviewImageStore
{
    public const CAP_BYTES = 1024 * 1024 * 1024;

    public const KIND_IMAGE = 'image';

    public const KIND_ICON = 'icon';

    public const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

    public const ICON_MAX_BYTES = 100 * 1024;

    /** `wgw:link-previews:prune` deletes images no message used for this long. */
    public const PRUNE_AFTER_DAYS = 180;

    public const WRITE_LOCK = 'link-preview-images:write';

    private const WRITE_LOCK_TTL_SECONDS = 30;

    private const WRITE_LOCK_WAIT_SECONDS = 3;

    /** @var array<string, array{min: int, max: int, bytes: int}> */
    private const LIMITS = [
        self::KIND_IMAGE => ['min' => 32, 'max' => 4096, 'bytes' => self::IMAGE_MAX_BYTES],
        self::KIND_ICON => ['min' => 16, 'max' => 256, 'bytes' => self::ICON_MAX_BYTES],
    ];

    /** @var array<string, int> sniffed media type => IMAGETYPE_* getimagesizefromstring must report */
    private const TYPES = [
        'image/png' => IMAGETYPE_PNG,
        'image/jpeg' => IMAGETYPE_JPEG,
        'image/gif' => IMAGETYPE_GIF,
        'image/webp' => IMAGETYPE_WEBP,
        'image/x-icon' => IMAGETYPE_ICO,
    ];

    public function __construct(
        private readonly WgwStorage $storage,
        private readonly int $capBytes = self::CAP_BYTES,
    ) {}

    /**
     * @return array{mime: string, width: int, height: int}|null
     */
    public static function inspect(string $bytes, string $kind): ?array
    {
        $limits = self::LIMITS[$kind] ?? null;
        if ($limits === null || $bytes === '' || strlen($bytes) > $limits['bytes']) {
            return null;
        }
        $mime = self::magicType($bytes);
        if ($mime === null || ($mime === 'image/x-icon' && $kind !== self::KIND_ICON)) {
            return null;
        }
        $size = @getimagesizefromstring($bytes);
        if (! is_array($size) || $size[2] !== self::TYPES[$mime]) {
            return null;
        }
        $width = (int) $size[0];
        $height = (int) $size[1];
        foreach ([$width, $height] as $side) {
            if ($side < $limits['min'] || $side > $limits['max']) {
                return null;
            }
        }

        return ['mime' => $mime, 'width' => $width, 'height' => $height];
    }

    /**
     * @return array{id: string, width: int, height: int}|null null when the bytes are refused or cannot be stored
     */
    public function store(string $bytes, string $kind): ?array
    {
        $meta = self::inspect($bytes, $kind);
        if ($meta === null) {
            return null;
        }
        $id = hash('sha256', $bytes);
        $existing = LinkPreviewImage::query()->find($id);
        if ($existing !== null && $this->storage->data()->exists(LinkPreviewImage::storageKey($id))) {
            $existing->last_used_at = now();
            $existing->save();

            return ['id' => $id, 'width' => $existing->width, 'height' => $existing->height];
        }
        $existing?->delete();

        $size = strlen($bytes);
        if ($size > $this->capBytes) {
            Log::warning('link_preview_image_skipped', ['reason' => 'cap', 'bytes' => $size]);

            return null;
        }

        $lock = Cache::lock(self::WRITE_LOCK, self::WRITE_LOCK_TTL_SECONDS);
        try {
            $lock->block(self::WRITE_LOCK_WAIT_SECONDS);
        } catch (LockTimeoutException) {
            Log::warning('link_preview_image_skipped', ['reason' => 'lock', 'bytes' => $size]);

            return null;
        }
        try {
            if (! $this->write($id, $bytes, $meta)) {
                return null;
            }
        } finally {
            $lock->release();
        }

        return ['id' => $id, 'width' => $meta['width'], 'height' => $meta['height']];
    }

    /**
     * Runs under the write lock.
     *
     * @param  array{mime: string, width: int, height: int}  $meta
     */
    private function write(string $id, string $bytes, array $meta): bool
    {
        if (LinkPreviewImage::query()->whereKey($id)->exists()) {
            return true; // another request stored the same bytes while this one waited
        }
        $size = strlen($bytes);
        if (! $this->makeRoom($size)) {
            Log::warning('link_preview_image_skipped', ['reason' => 'cap', 'bytes' => $size]);

            return false;
        }

        try {
            $this->storage->data()->put(LinkPreviewImage::storageKey($id), $bytes);
            LinkPreviewImage::query()->create([
                'id' => $id,
                'bytes' => $size,
                'mime' => $meta['mime'],
                'width' => $meta['width'],
                'height' => $meta['height'],
                'last_used_at' => now(),
            ]);
        } catch (\Throwable $exception) {
            // The preview keeps its text; a full disk is not a failed promise.
            Log::warning('link_preview_image_skipped', ['reason' => 'write', 'error' => $exception->getMessage()]);
            $this->deleteFileQuietly($id);

            return false;
        }

        return true;
    }

    public function find(string $id): ?LinkPreviewImage
    {
        if (preg_match('/^[0-9a-f]{64}$/', $id) !== 1) {
            return null;
        }

        return LinkPreviewImage::query()->find($id);
    }

    public function read(LinkPreviewImage $image): ?string
    {
        $key = LinkPreviewImage::storageKey($image->id);
        try {
            return $this->storage->data()->exists($key) ? $this->storage->data()->get($key) : null;
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * A sent message embeds these images: they count as used now, and as
     * embedded from now on.
     *
     * @param  list<string>  $ids
     */
    public function touch(array $ids): void
    {
        $ids = array_values(array_unique(array_filter($ids, static fn (string $id): bool => preg_match('/^[0-9a-f]{64}$/', $id) === 1)));
        if ($ids === []) {
            return;
        }
        $now = now();
        LinkPreviewImage::query()->whereIn('id', $ids)->update(['last_used_at' => $now]);
        LinkPreviewImage::query()->whereIn('id', $ids)->whereNull('embedded_at')->update(['embedded_at' => $now]);
    }

    /**
     * Deletes images unused for `$days` days. Returns how many went.
     */
    public function prune(int $days): int
    {
        $deleted = 0;
        LinkPreviewImage::query()
            ->where('last_used_at', '<', now()->subDays($days))
            ->orderBy('last_used_at')
            ->chunkById(200, function ($images) use (&$deleted): void {
                foreach ($images as $image) {
                    $this->evict($image);
                    $deleted++;
                }
            });

        return $deleted;
    }

    /**
     * Evicts images until `$size` more bytes fit under the cap: never
     * embedded ones first, then embedded ones, oldest `last_used_at` first
     * within each. False when even an empty store could not take them.
     */
    private function makeRoom(int $size): bool
    {
        $total = (int) LinkPreviewImage::query()->sum('bytes');
        while ($total + $size > $this->capBytes) {
            $oldest = LinkPreviewImage::query()
                ->orderByRaw('CASE WHEN embedded_at IS NULL THEN 0 ELSE 1 END')
                ->orderBy('last_used_at')
                ->orderBy('id')
                ->first();
            if ($oldest === null) {
                return false;
            }
            $this->evict($oldest);
            $total -= $oldest->bytes;
        }

        return true;
    }

    private function evict(LinkPreviewImage $image): void
    {
        $this->deleteFileQuietly($image->id);
        $image->delete();
    }

    private function deleteFileQuietly(string $id): void
    {
        try {
            $this->storage->data()->delete(LinkPreviewImage::storageKey($id));
        } catch (\Throwable $exception) {
            Log::error('link_preview_image_delete_failed', ['id' => $id, 'error' => $exception->getMessage()]);
        }
    }

    private static function magicType(string $bytes): ?string
    {
        return match (true) {
            str_starts_with($bytes, "\x89PNG\r\n\x1a\n") => 'image/png',
            str_starts_with($bytes, "\xFF\xD8\xFF") => 'image/jpeg',
            str_starts_with($bytes, 'GIF87a'), str_starts_with($bytes, 'GIF89a') => 'image/gif',
            strlen($bytes) >= 12 && str_starts_with($bytes, 'RIFF') && substr($bytes, 8, 4) === 'WEBP' => 'image/webp',
            str_starts_with($bytes, "\x00\x00\x01\x00") => 'image/x-icon',
            default => null,
        };
    }
}
