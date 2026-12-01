<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Storage\Local\LocalDiskFiles;
use App\Storage\WgwStorage;

/**
 * Version blobs on the wgw_data disk, under versions/<documentId>/ (spec §
 * Storage). Never on the Drive files disk. Three encodings, by suffix:
 *
 * - `.k`  a raw keyframe: a seal's file copy, kept raw while it is the newest;
 * - `.kz` a settled keyframe, raw-deflated;
 * - `.d`  a reverse delta: the edit script JSON, raw-deflated.
 *
 * A raw keyframe below the newest one is not settled yet: the deferred step
 * turns it into a delta, or settles it as `.kz`.
 */
final class VersionBlobs
{
    public const RAW_KEYFRAME = '.k';

    public const KEYFRAME = '.kz';

    public const DELTA = '.d';

    private const COPY_CHUNK_BYTES = 1_048_576;

    public function __construct(private readonly WgwStorage $storage) {}

    public static function key(string $documentId, string $versionId, string $suffix): string
    {
        return 'versions/'.$documentId.'/'.$versionId.$suffix;
    }

    /**
     * A key no blob of this version has used yet: a re-store never writes
     * over the blob the row still names, so a step that stops half way
     * leaves the old blob and row intact.
     */
    public static function freshKey(string $documentId, string $versionId, string $suffix): string
    {
        return 'versions/'.$documentId.'/'.$versionId.'-'.bin2hex(random_bytes(6)).$suffix;
    }

    public static function isRawKeyframe(?string $blobKey): bool
    {
        return $blobKey !== null && str_ends_with($blobKey, self::RAW_KEYFRAME);
    }

    /**
     * Copies a Drive file to a raw keyframe in chunks, hashing it and checking
     * for text on the way. A file that is not text is not stored.
     *
     * @return array{sha256: string, size: int, text: bool}|null null when the file is gone
     */
    public function copyFromDrive(string $fileKey, string $blobKey): ?array
    {
        $in = $this->storage->files()->readStream($fileKey);
        if (! is_resource($in)) {
            return null;
        }
        try {
            $tmp = LocalDiskFiles::tempStream();
        } catch (\RuntimeException $e) {
            fclose($in);
            throw $e;
        }
        try {
            $hash = hash_init('sha256');
            $scan = new Utf8TextScan;
            $size = 0;
            while (! feof($in)) {
                $chunk = fread($in, self::COPY_CHUNK_BYTES);
                if ($chunk === false) {
                    throw new \RuntimeException('Could not read a file for a version copy.');
                }
                $scan->feed($chunk);
                if ($scan->failed()) {
                    return ['sha256' => '', 'size' => 0, 'text' => false];
                }
                hash_update($hash, $chunk);
                $size += strlen($chunk);
                fwrite($tmp, $chunk);
            }
            if (! $scan->isText()) {
                return ['sha256' => '', 'size' => 0, 'text' => false];
            }
            rewind($tmp);
            $this->storage->data()->writeStream($blobKey, $tmp);

            return ['sha256' => hash_final($hash), 'size' => $size, 'text' => true];
        } finally {
            fclose($in);
            fclose($tmp);
        }
    }

    public function putRawKeyframe(string $blobKey, string $content): int
    {
        $this->storage->data()->put($blobKey, $content);

        return strlen($content);
    }

    public function putKeyframe(string $blobKey, string $content): int
    {
        $deflated = gzdeflate($content, 6);
        if ($deflated === false) {
            throw new \RuntimeException('Could not deflate a keyframe.');
        }
        $this->storage->data()->put($blobKey, $deflated);

        return strlen($deflated);
    }

    /** @param  array<string, mixed>  $script */
    public function putDelta(string $blobKey, array $script): int
    {
        $encoded = EditScript::encode($script);
        $this->storage->data()->put($blobKey, $encoded);

        return strlen($encoded);
    }

    /** @throws VersionCorrupt */
    public function readKeyframe(string $blobKey): string
    {
        $bytes = $this->readBytes($blobKey);
        if (self::isRawKeyframe($blobKey)) {
            return $bytes;
        }
        $content = @gzinflate($bytes);
        if ($content === false) {
            throw new VersionCorrupt('A keyframe does not inflate.');
        }

        return $content;
    }

    /** @throws VersionCorrupt */
    public function readDelta(string $blobKey): mixed
    {
        try {
            return EditScript::decode($this->readBytes($blobKey));
        } catch (InvalidEditScript $e) {
            throw new VersionCorrupt($e->getMessage());
        }
    }

    /** @param  list<string|null>  $blobKeys */
    public function delete(array $blobKeys): void
    {
        $keys = array_values(array_filter($blobKeys, static fn (?string $key): bool => $key !== null && $key !== ''));
        if ($keys !== []) {
            $this->storage->data()->delete($keys);
        }
    }

    /** @throws VersionCorrupt */
    private function readBytes(string $blobKey): string
    {
        $disk = $this->storage->data();
        if (! $disk->fileExists($blobKey)) {
            throw new VersionCorrupt('A version blob is missing.');
        }
        $bytes = $disk->get($blobKey);
        if (! is_string($bytes)) {
            throw new VersionCorrupt('A version blob cannot be read.');
        }

        return $bytes;
    }
}
