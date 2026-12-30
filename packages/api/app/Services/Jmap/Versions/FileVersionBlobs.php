<?php

declare(strict_types=1);

namespace App\Services\Jmap\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Services\Jmap\Blobs\BlobContent;
use App\Services\Versions\VersionAccess;
use App\Services\Versions\VersionHistory;

/**
 * The text of a version as a JMAP blob (#3225): `fvb-{versionId}-{sha16}`,
 * downloaded through `/jmap/download` like any other blob. It replaces
 * `GET files/versions/{id}/content`.
 *
 * The sha part is the start of the version's `content_sha256`, so a blobId
 * of an open head stops resolving once the head holds other text (the same
 * rule as a FileNode's `fnb-` id). A sealed version never changes: its blob
 * is immutable and cached for good. Every download re-runs the history
 * check ({@see VersionAccess}): a caller who may not see the history, or a
 * version that cannot be read back, gets the plain 404 of a missing blob.
 */
final class FileVersionBlobs
{
    private const BLOB_ID = '/^fvb-([0-9A-HJKMNP-TV-Z]{26})-([0-9a-f]{16})$/';

    public function __construct(
        private readonly VersionAccess $access,
        private readonly VersionHistory $history,
    ) {}

    public static function blobId(FileVersion $version): string
    {
        return 'fvb-'.$version->version_id.'-'.substr((string) $version->content_sha256, 0, 16);
    }

    /** @param  array{username: string, role: string}  $principal */
    public function retrieve(array $principal, string $blobId): ?BlobContent
    {
        if (preg_match(self::BLOB_ID, $blobId, $m) !== 1) {
            return null;
        }
        try {
            [$version, $node] = $this->access->versionFor($m[1], $principal);
            if (self::blobId($version) !== $blobId) {
                return null;
            }
            $sealed = ! $version->isOpen();
            $text = $this->history->text($version, $node);
        } catch (ApiHttpException) {
            return null;
        }

        return new BlobContent('text/plain; charset=utf-8', static function () use ($text) {
            $stream = tmpfile();
            if ($stream === false) {
                return null;
            }
            fwrite($stream, $text);
            rewind($stream);

            return $stream;
            // Immutable only for a sealed version whose text is the id's: a head the read sealed is not.
        }, $sealed && str_starts_with(hash('sha256', $text), $m[2]));
    }
}
