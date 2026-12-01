<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Collab\CollabSidecarPaths;
use App\Services\Collab\DocCollabDocumentService;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;

/**
 * The REST side of version history (Epic #2399, spec § API): the list, the
 * content, named versions and the server-side restore. Callers check access
 * first ({@see VersionAccess}).
 */
final class VersionHistory
{
    public const PAGE_DEFAULT = 50;

    public const PAGE_MAX = 200;

    /** Cursor for "the sealed versions from the newest", used when the head fills the first page. */
    private const START_CURSOR = 'start';

    private const RESTORE_LOCK_WAIT_SECONDS = 10;

    public function __construct(
        private readonly VersionStore $store,
        private readonly VersionContent $content,
        private readonly VersionRecorder $recorder,
        private readonly VersionLocks $locks,
        private readonly FileNodeIndexService $fileNodes,
        private readonly WgwStorage $storage,
        private readonly StoragePaths $paths,
    ) {}

    /**
     * Newest `effective_time` first; the open head leads the first page.
     * `before` is an opaque cursor on (`effective_time`, `version_id`).
     *
     * @return array{versions: list<FileVersion>, nextBefore: string|null}
     */
    public function page(JmapFileNode $node, ?string $before, int $limit): array
    {
        $documentId = (string) $node->node_id;
        $versions = [];
        $query = FileVersion::query()->where('document_id', $documentId)->whereNotNull('seq');
        if ($before === null) {
            $head = $this->store->openHead($documentId);
            if ($head !== null) {
                $versions[] = $head;
            }
        } elseif ($before !== self::START_CURSOR) {
            [$time, $versionId] = self::decodeCursor($before);
            $query->where(function ($q) use ($time, $versionId): void {
                $q->where('effective_time', '<', $time)
                    ->orWhere(fn ($same) => $same->where('effective_time', $time)->where('version_id', '<', $versionId));
            });
        }
        if (count($versions) >= $limit) {
            // The head alone fills the page: the cursor starts the sealed list.
            return ['versions' => $versions, 'nextBefore' => (clone $query)->exists() ? self::START_CURSOR : null];
        }
        $rows = $query->orderByDesc('effective_time')->orderByDesc('version_id')
            ->limit($limit - count($versions) + 1)->get()->all();
        $more = count($rows) > $limit - count($versions);
        $rows = array_slice($rows, 0, $limit - count($versions));
        $versions = [...$versions, ...$rows];
        $last = $rows === [] ? null : $rows[count($rows) - 1];

        return [
            'versions' => $versions,
            'nextBefore' => $more && $last !== null ? self::encodeCursor($last) : null,
        ];
    }

    /**
     * The full text. A head whose file changed outside WGW is stored as
     * `after_gap` first; wrong text is never returned.
     */
    public function text(FileVersion $version, JmapFileNode $node): string
    {
        try {
            return $this->content->of($version, $node);
        } catch (VersionCorrupt) {
            if ($version->isOpen()) {
                $this->recorder->settleDrift($node);
                try {
                    return $this->content->of($version->refresh(), $node);
                } catch (VersionCorrupt) {
                }
            }
            throw new ApiHttpException(409, 'This version cannot be read back.', 'version_corrupt');
        }
    }

    /** Seals the head under `$name` (or names the newest version when no head is open). */
    public function name(JmapFileNode $node, string $name): FileVersion
    {
        $version = $this->locks->with([(string) $node->node_id], function () use ($node, $name): ?FileVersion {
            $version = $this->recorder->sealCurrent($node);
            if ($version !== null) {
                $version->name = $name;
                $version->save();
            }

            return $version;
        });
        if ($version === null) {
            VersionAccess::notFound();
        }

        return $version;
    }

    public function rename(FileVersion $version, ?string $name): FileVersion
    {
        return $this->locks->with([(string) $version->document_id], function () use ($version, $name): FileVersion {
            $version->refresh();
            $version->name = $name;
            $version->save();

            return $version;
        });
    }

    /**
     * Server-side restore (spec § API): under the document's collab lock and
     * its version lock, seals the head as `before_restore`, writes the old
     * text through the outside-write path (an open editor applies it as an
     * outside write), and seals the result as `restored_from`.
     *
     * @return array{restored: FileVersion, beforeRestoreVersionId: string|null}
     */
    public function restore(FileVersion $source, JmapFileNode $node, string $username): array
    {
        $text = $this->text($source, $node);
        $sha256 = hash('sha256', $text);
        $key = (string) $node->storage_key;
        $sidecarKey = $this->paths->virtualToStorageKey(CollabSidecarPaths::sidecarVirtualPath($this->paths, '/'.$key));
        // Lock order (spec § Locking): the collab document lock, then the version lock.
        $documentLock = Cache::lock(DocCollabDocumentService::documentLockKey($sidecarKey), DocCollabDocumentService::DOCUMENT_LOCK_TTL_SECONDS);
        try {
            $documentLock->block(self::RESTORE_LOCK_WAIT_SECONDS);
        } catch (LockTimeoutException) {
            throw new ApiHttpException(503, 'The file is busy. Try again.', 'lock_unavailable');
        }
        try {
            return $this->locks->with([(string) $node->node_id], function () use ($source, $node, $text, $sha256, $key, $username): array {
                $current = $this->store->current((string) $node->node_id);
                $node->refresh();
                $disk = $this->storage->files();
                if ($current !== null && $current->content_sha256 === $sha256
                    && ! $node->hash_pending && $node->content_sha256 === $sha256) {
                    // The file already holds this text: nothing to write, nothing new to seal.
                    return ['restored' => $current, 'beforeRestoreVersionId' => null];
                }
                $actor = new WriteActor($username);
                $before = $this->fileNodes->recordBeforeContentWrite($key, $actor, FileVersion::LABEL_BEFORE_RESTORE);
                $disk->put($key, $text);
                $written = $this->fileNodes->recordContentWrite($key, $sha256, $actor, WriteKind::Outside, $text) ?? $node;
                // The text is on disk now: a recording failure (logged, `after_gap` next) does not undo it.
                $restored = $this->recorder->sealCurrent($written, FileVersion::LABEL_RESTORED_FROM);
                if ($restored === null) {
                    $current = $this->store->current((string) $node->node_id);
                    // Only a version that holds the restored text may stand in for it.
                    $restored = $current !== null && $current->content_sha256 === $sha256 ? $current : null;
                }
                if ($restored === null) {
                    // No version at all for a file that was just written: a server error, never "nothing written".
                    throw new \RuntimeException('The text was restored, but no version could be recorded.');
                }
                if ($restored->label === FileVersion::LABEL_RESTORED_FROM) {
                    $restored->restored_from_version_id = (string) $source->version_id;
                    $restored->save();
                }

                return ['restored' => $restored, 'beforeRestoreVersionId' => $before?->version_id];
            });
        } finally {
            $documentLock->release();
        }
    }

    private static function encodeCursor(FileVersion $version): string
    {
        $time = (string) $version->getRawOriginal('effective_time');

        return rtrim(strtr(base64_encode($time.'|'.$version->version_id), '+/', '-_'), '=');
    }

    /** @return array{0: string, 1: string} */
    private static function decodeCursor(string $cursor): array
    {
        $raw = base64_decode(strtr($cursor, '-_', '+/'), true);
        if (! is_string($raw) || preg_match('/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\|([0-9A-HJKMNP-TV-Z]{26})$/', $raw, $m) !== 1) {
            throw new ApiHttpException(400, 'before is not a cursor from this list.', 'bad_request');
        }

        return [$m[1], $m[2]];
    }
}
