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
 * What the FileVersion JMAP methods read and write (Epic #2399, #3225): the
 * list order, the text, named versions and the server-side restore. Callers check access
 * first ({@see VersionAccess}).
 */
final class VersionHistory
{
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
     * Every version id of the document in list order (the open head, then
     * newest `effective_time` first), for `FileVersion/query` paging by
     * position (#3225). Ids only: a page loads its rows with FileVersion/get.
     *
     * @return list<string>
     */
    public function ids(JmapFileNode $node): array
    {
        $documentId = (string) $node->node_id;
        $ids = [];
        $head = $this->store->openHead($documentId);
        if ($head !== null) {
            $ids[] = (string) $head->version_id;
        }
        $sealed = FileVersion::query()->where('document_id', $documentId)->whereNotNull('seq')
            ->orderByDesc('effective_time')->orderByDesc('version_id')->pluck('version_id');
        foreach ($sealed as $id) {
            $ids[] = (string) $id;
        }

        return $ids;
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
}
