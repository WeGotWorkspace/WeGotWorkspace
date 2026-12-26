<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Collab\CollabSidecarMover;
use App\Services\Collab\DocYjsStateStore;
use App\Services\Search\BestEffortSearchIndexSync;
use App\Services\Search\SearchIndexerService;
use App\Services\Versions\VersionRecorder;
use App\Services\Versions\WriteActor;
use App\Services\Versions\WriteKind;
use App\Storage\ProjectArchivePaths;
use App\Storage\StorageKeyClass;
use App\Storage\WgwStorage;
use Illuminate\Support\Str;

/**
 * The FileNode node-identity index (#450, design: docs/files/jmap-filenode-design.md):
 * stable `fn-` ids over the path-addressed drive, with a global monotonic
 * change sequence and tombstones powering FileNode/changes. Maintained
 * best-effort from both write paths (DriveService and the DAV
 * FileNodeIndexPlugin) and reconciled lazily on reads plus via the
 * wgw:jmap:filenodes-reindex command ({@see FileNodeReindexer}) —
 * out-of-band writes are expected, not fatal (an out-of-band rename is
 * indistinguishable from delete+create and changes the node id; documented
 * deviation).
 *
 * Every seq bump also touches the Drive root markers of the key
 * ({@see FileNodeRootMarkers}); each public write is one marker batch, so a
 * write bumps each root once. The sequence itself is {@see FileNodeSequence};
 * guarded-write claims and resolved hashes are {@see FileNodeContentClaims}.
 */
final class FileNodeIndexService
{
    public function __construct(
        private readonly WgwStorage $storage,
        private readonly SearchIndexerService $search,
        private readonly BestEffortSearchIndexSync $searchSync,
        private readonly CollabSidecarMover $sidecars,
        private readonly DocYjsStateStore $sidecarLinks,
        private readonly FileNodeContentHasher $hasher,
        private readonly FileNodeRootMarkers $markers,
        private readonly FileNodeSequence $seq,
        private readonly FileNodeDepartures $departures,
        private readonly VersionRecorder $versions,
        private readonly FileNodeTags $tags = new FileNodeTags,
    ) {}

    // ---------------------------------------------------------------
    // Sequence + state

    public function currentSeq(): int
    {
        return $this->seq->current();
    }

    public function prunedSeq(): int
    {
        return $this->seq->pruned();
    }

    // ---------------------------------------------------------------
    // Visibility

    private function isHiddenKey(string $key): bool
    {
        return ! StorageKeyClass::classify($key)->isFileIndexed();
    }

    /** A key the index keeps a node for: rooted under users/ or groups/ and not hidden. */
    public function isIndexableKey(string $key): bool
    {
        return ! $this->isHiddenKey($key) && $this->isRootedKey($key);
    }

    private function syncSearch(string $key, bool $deleted = false): void
    {
        $this->searchSync->sync(
            'filenode',
            fn () => $deleted
                ? $this->search->deleteDavPath('files/'.$key)
                : $this->search->indexFileStorageKey($key),
            'files/'.$key,
        );
    }

    // ---------------------------------------------------------------
    // Lookups

    public function liveByNodeId(string $nodeId): ?JmapFileNode
    {
        return JmapFileNode::query()
            ->where('node_id', $nodeId)
            ->whereNull('deleted_at')
            ->first();
    }

    public function liveByKey(string $key): ?JmapFileNode
    {
        return JmapFileNode::query()
            ->where('storage_key', $key)
            ->whereNull('deleted_at')
            ->first();
    }

    /**
     * The live node at `$key`, file or folder, indexing one on disk that the
     * index has not seen yet (the lazy self-heal file reads use); null when
     * nothing is there. `$key` is a storage key: no leading slash.
     */
    public function liveOrDiscovered(string $key): ?JmapFileNode
    {
        return $this->liveByKey($key) ?? $this->recordCreate($key, null, null, WriteKind::Discovered);
    }

    /**
     * Live file (not folder) ids for many storage keys in one query.
     *
     * @param  list<string>  $keys
     * @return array<string, string> storage key → node id; keys without a live file are left out
     */
    public function liveFileNodeIdsByKey(array $keys): array
    {
        if ($keys === []) {
            return [];
        }

        $ids = [];
        $rows = JmapFileNode::query()
            ->whereIn('storage_key', array_values(array_unique($keys)))
            ->whereNull('deleted_at')
            ->where('is_dir', false)
            ->get(['storage_key', 'node_id']);
        foreach ($rows as $row) {
            $ids[(string) $row->storage_key] = (string) $row->node_id;
        }

        return $ids;
    }

    /**
     * {@see liveByKey()} for many storage keys in one query: files and folders.
     *
     * @param  list<string>  $keys
     * @return array<string, string> storage key → node id; keys without a live node are left out
     */
    public function liveNodeIdsByKey(array $keys): array
    {
        if ($keys === []) {
            return [];
        }

        $ids = [];
        $rows = JmapFileNode::query()
            ->whereIn('storage_key', array_values(array_unique($keys)))
            ->whereNull('deleted_at')
            ->orderBy('id')
            ->get(['storage_key', 'node_id']);
        foreach ($rows as $row) {
            $ids[(string) $row->storage_key] ??= (string) $row->node_id;
        }

        return $ids;
    }

    /**
     * @return list<JmapFileNode>
     */
    public function liveChildren(string $parentNodeId): array
    {
        return array_values(JmapFileNode::query()
            ->where('parent_node_id', $parentNodeId)
            ->whereNull('deleted_at')
            ->orderBy('storage_key')
            ->get()
            ->all());
    }

    public function hasLiveChildren(string $parentNodeId): bool
    {
        return JmapFileNode::query()
            ->where('parent_node_id', $parentNodeId)
            ->whereNull('deleted_at')
            ->exists();
    }

    /**
     * All live rows under the visible roots, ordered by key.
     *
     * @param  list<string>  $roots
     * @param  list<string>  $columns  `storage_key` is always loaded
     * @return list<JmapFileNode>
     */
    public function liveVisible(array $roots, array $columns = ['*']): array
    {
        if ($columns !== ['*'] && ! in_array('storage_key', $columns, true)) {
            $columns[] = 'storage_key';
        }
        $query = JmapFileNode::query()->whereNull('deleted_at');
        FileNodeTreeScope::underRoots($query, $roots);

        // The archived Project tree keeps its nodes but no client lists it (#819).
        return array_values($query->orderBy('storage_key')->get($columns)
            ->reject(static fn (JmapFileNode $node): bool => ProjectArchivePaths::isUnder((string) $node->storage_key))
            ->all());
    }

    /**
     * Live row at `$key` plus live descendants (storage-key prefix).
     *
     * @return list<JmapFileNode>
     */
    public function liveSelfAndDescendants(string $key): array
    {
        $key = trim($key, '/');
        if ($key === '') {
            return [];
        }

        return array_values(JmapFileNode::query()
            ->whereNull('deleted_at')
            ->where(function ($query) use ($key): void {
                $query->where('storage_key', $key)
                    ->orWhereRaw("storage_key LIKE ? ESCAPE '!'", [$this->escapeLike($key).'/%']);
            })
            ->orderBy('storage_key')
            ->get()
            ->filter(static fn (JmapFileNode $row): bool => (string) $row->storage_key === $key
                || str_starts_with((string) $row->storage_key, $key.'/'))
            ->all());
    }

    // ---------------------------------------------------------------
    // Recording (called from DriveService, the DAV plugin, and FileNode/set)

    /**
     * Indexes a new key. `$sha256` is the hash a WGW write path computed
     * while streaming the bytes; without one the file was discovered on
     * disk and is hashed now (small files) or marked hash-pending.
     * Directories keep a null hash. `$kind` is `discovered` when nothing
     * was written (version history starts at the first write).
     */
    public function recordCreate(string $key, ?string $sha256, ?WriteActor $actor, WriteKind $kind): ?JmapFileNode
    {
        return $this->markers->batch(fn (): ?JmapFileNode => $this->createNode($key, $sha256, $actor, $kind));
    }

    private function createNode(string $key, ?string $sha256, ?WriteActor $actor, WriteKind $kind): ?JmapFileNode
    {
        if ($this->isHiddenKey($key)) {
            return null;
        }
        $existing = $this->liveByKey($key);
        if ($existing !== null) {
            return $this->recordContentWrite($key, $sha256, $actor, $kind) ?? $existing;
        }

        $parent = $this->ensureParentIndexed($key);
        $disk = $this->storage->files();
        $isDir = $disk->directoryExists($key);
        if (! $isDir && ! $disk->fileExists($key)) {
            return null;
        }

        $sha256 ??= $isDir ? null : $this->hasher->discover($key);
        $seq = $this->seq->next();

        $node = JmapFileNode::query()->create([
            'node_id' => $this->mintNodeId(),
            'storage_key' => $key,
            'parent_node_id' => $parent?->node_id,
            'name' => basename($key),
            'is_dir' => $isDir,
            'size_bytes' => $isDir ? null : (int) ($disk->size($key) ?: 0),
            'content_sha256' => $sha256,
            'hash_pending' => false,
            'created_seq' => $seq,
            'change_seq' => $seq,
        ]);
        if (! $isDir && $sha256 === null) {
            $this->hasher->markPending($node);
            $node->saveQuietly();
        }
        $this->markers->touch($key);
        $this->syncSearch($key);
        $this->versions->afterWrite($node, $sha256, $actor, $kind);

        return $node;
    }

    /**
     * The chokepoint for content writes (#1500): `content_sha256` is always
     * the true sha256 of the file's bytes. Every WGW write path passes the
     * hash it computed while streaming the write; a missing hash never
     * nulls the stored value — the file is hashed now (small) or marked
     * hash-pending, as a discovered file would be.
     *
     * Version history records here too (Epic #2399), after the bytes and
     * the row changed; the caller ran {@see recordBeforeVersionedWrite} first.
     * `$content` spares the recorder a read when the caller holds the bytes.
     */
    public function recordContentWrite(string $key, ?string $sha256, ?WriteActor $actor, WriteKind $kind, ?string $content = null): ?JmapFileNode
    {
        return $this->markers->batch(fn (): ?JmapFileNode => $this->writeContent($key, $sha256, $actor, $kind, $content));
    }

    private function writeContent(string $key, ?string $sha256, ?WriteActor $actor, WriteKind $kind, ?string $content): ?JmapFileNode
    {
        if ($this->isHiddenKey($key)) {
            return null;
        }
        $row = $this->liveByKey($key);
        if ($row === null) {
            return $this->recordCreate($key, $sha256, $actor, $kind);
        }

        $disk = $this->storage->files();
        $row->size_bytes = $row->is_dir ? null : (int) ($disk->size($key) ?: 0);
        if (! $row->is_dir) {
            $sha256 ??= $this->hasher->discover($key);
            if ($sha256 !== null) {
                $row->content_sha256 = $sha256;
                $this->hasher->clearPending($row);
            } else {
                $this->hasher->markPending($row);
            }
        }
        $row->change_seq = $this->seq->next();
        $row->save();
        $this->markers->touch($key);
        $this->syncSearch($key);
        $this->versions->afterWrite($row, $sha256, $actor, $kind, $content);

        return $row;
    }

    /**
     * A change that is not content or location (a tag edit): bumps the node's
     * change_seq so FileNode/changes and live updates report it.
     */
    public function recordMetadataChange(JmapFileNode $node): JmapFileNode
    {
        return $this->markers->batch(function () use ($node): JmapFileNode {
            $node->change_seq = $this->seq->next();
            $node->save();
            $this->markers->touch((string) $node->storage_key);

            return $node;
        });
    }

    /**
     * DAV COPY: the destination has identical bytes, so the destination rows
     * for the whole subtree are inserted in one bulk statement that maps the
     * source storage_key prefix onto the destination and carries size_bytes
     * and content_sha256 (and a pending hash) across — no file is read.
     */
    public function recordCopy(string $fromKey, string $toKey, bool $recursive = true): ?JmapFileNode
    {
        return $this->markers->batch(fn (): ?JmapFileNode => $this->copySubtree($fromKey, $toKey, $recursive));
    }

    private function copySubtree(string $fromKey, string $toKey, bool $recursive): ?JmapFileNode
    {
        if ($this->isHiddenKey($toKey)) {
            return null;
        }
        $source = $this->isHiddenKey($fromKey) ? [] : $this->liveSubtree($fromKey);
        if (! $recursive) {
            // Depth: 0 copies the collection itself, not what is inside.
            $source = array_values(array_filter($source, static fn (JmapFileNode $row): bool => (string) $row->storage_key === $fromKey));
        }
        if ($source === [] || (string) $source[0]->storage_key !== $fromKey) {
            return $this->recordCreate($toKey, null, null, WriteKind::Discovered);
        }
        // An overwritten destination was deleted by the COPY first.
        if ($this->liveByKey($toKey) !== null) {
            $this->recordDelete($toKey);
        }
        $parent = $this->ensureParentIndexed($toKey);
        $seq = $this->seq->next();
        $now = now();
        $idMap = [];
        $rows = [];
        $pending = [];
        foreach ($source as $row) {
            $sourceKey = (string) $row->storage_key;
            $newId = $this->mintNodeId();
            $idMap[(string) $row->node_id] = $newId;
            $destKey = $sourceKey === $fromKey ? $toKey : $toKey.substr($sourceKey, strlen($fromKey));
            $rows[] = [
                'node_id' => $newId,
                'storage_key' => $destKey,
                'parent_node_id' => $sourceKey === $fromKey
                    ? $parent?->node_id
                    : ($idMap[(string) $row->parent_node_id] ?? null),
                'name' => basename($destKey),
                'is_dir' => (bool) $row->is_dir,
                'size_bytes' => $row->size_bytes,
                'content_sha256' => $row->content_sha256,
                'hash_pending' => (bool) $row->hash_pending,
                'created_seq' => $seq,
                'change_seq' => $seq,
                'created_at' => $now,
                'updated_at' => $now,
            ];
            if ((bool) $row->hash_pending) {
                $pending[] = $destKey;
            }
        }
        // ~13 bound values per row: stay under SQLite's variable limit.
        foreach (array_chunk($rows, 500) as $chunk) {
            JmapFileNode::query()->insert($chunk);
        }
        $this->tags->copyWithinSpace($fromKey, $toKey, $idMap);
        foreach ($pending as $destKey) {
            $node = $this->liveByKey($destKey);
            if ($node !== null) {
                $this->hasher->markPending($node);
            }
        }
        $this->markers->touch($toKey, withDescendantShares: true);
        foreach ($rows as $row) {
            $this->syncSearch($row['storage_key']);
        }

        return $this->liveByKey($toKey);
    }

    /**
     * Re-keys the subtree while keeping every node_id — id stability across
     * rename/move. Only the moved node itself gets a change_seq bump
     * (descendants keep their ids AND their seq: their parent link is by id,
     * so nothing about them changed).
     */
    public function recordMove(string $fromKey, string $toKey): ?JmapFileNode
    {
        return $this->markers->batch(fn (): ?JmapFileNode => $this->moveNode($fromKey, $toKey));
    }

    private function moveNode(string $fromKey, string $toKey): ?JmapFileNode
    {
        if ($this->isHiddenKey($fromKey)) {
            $this->syncSearch($fromKey, deleted: true);

            return $this->isHiddenKey($toKey) ? null : $this->recordCreate($toKey, null, null, WriteKind::Discovered);
        }
        if ($this->isHiddenKey($toKey)) {
            $this->recordDelete($fromKey);

            return null;
        }
        $row = $this->liveByKey($fromKey);
        if ($row === null) {
            $this->syncSearch($fromKey, deleted: true);

            return $this->recordCreate($toKey, null, null, WriteKind::Discovered);
        }
        // A DAV MOVE over an existing file: the overwritten node is gone. Its
        // history was adopted first ({@see VersionMoves}); it is tombstoned here.
        $overwritten = $this->liveByKey($toKey);
        if ($overwritten !== null && (string) $overwritten->node_id !== (string) $row->node_id) {
            $this->deleteNode($toKey);
        }

        $newParent = $this->ensureParentIndexed($toKey);
        $moved = [['node_id' => (string) $row->node_id, 'from_key' => $fromKey]];

        $fromPrefix = $fromKey.'/';
        $descendants = JmapFileNode::query()
            ->whereNull('deleted_at')
            ->whereRaw("storage_key LIKE ? ESCAPE '!'", [$this->escapeLike($fromPrefix).'%'])
            ->get();
        foreach ($descendants as $descendant) {
            if (! str_starts_with((string) $descendant->storage_key, $fromPrefix)) {
                continue;
            }
            $moved[] = ['node_id' => (string) $descendant->node_id, 'from_key' => (string) $descendant->storage_key];
            $descendant->storage_key = $toKey.'/'.substr((string) $descendant->storage_key, strlen($fromPrefix));
            $descendant->save();
        }

        $seq = $this->seq->next();
        $this->tags->dropOnSpaceChange($fromKey, $toKey, array_column($moved, 'node_id'), (string) $row->node_id, $seq);

        $isDir = (bool) $row->is_dir;
        $row->storage_key = $toKey;
        $row->name = basename($toKey);
        $row->parent_node_id = $newParent?->node_id;
        $row->change_seq = $seq;
        $row->save();
        if ($fromKey !== $toKey) {
            $this->departures->record($moved, $seq);
        }
        // Old and new root sets, including share roots inside a moved folder.
        $this->markers->touch($fromKey, withDescendantShares: true);
        $this->markers->touch($toKey, withDescendantShares: true);

        $this->syncSearch($fromKey, deleted: true);
        $this->syncSearch($toKey);
        if ($isDir) {
            foreach ($this->liveSelfAndDescendants($toKey) as $descendant) {
                $key = (string) $descendant->storage_key;
                if ($key !== $toKey) {
                    $this->syncSearch($key);
                }
            }
        }

        return $row;
    }

    public function recordDelete(string $key): void
    {
        $this->markers->batch(fn () => $this->deleteNode($key));
    }

    private function deleteNode(string $key): void
    {
        $row = $this->liveByKey($key);
        if ($row === null) {
            $this->syncSearch($key, deleted: true);

            return;
        }

        $keys = JmapFileNode::query()
            ->whereNull('deleted_at')
            ->where(function ($query) use ($key, $row): void {
                $query->whereRaw("storage_key LIKE ? ESCAPE '!'", [$this->escapeLike($key.'/').'%'])
                    ->orWhere('node_id', $row->node_id);
            })
            ->get();
        foreach ($keys as $node) {
            if ((string) $node->node_id !== (string) $row->node_id && ! str_starts_with((string) $node->storage_key, $key.'/')) {
                continue;
            }
            $node->deleted_at = now();
            $node->change_seq = $this->seq->next();
            $node->save();
            $this->tags->dropFor([(string) $node->node_id]);
        }
        $this->markers->touch($key, withDescendantShares: true);
        $this->syncSearch($key, deleted: true);
    }

    /**
     * Document move on a write route: the Yjs sidecar follows the bytes,
     * including a rename inside the same principal. Reindex and attachment
     * folder moves stay on {@see recordMove} so they do not touch sidecars.
     */
    public function recordMoveWithSidecar(string $fromKey, string $toKey): ?JmapFileNode
    {
        $this->sidecars->moveWithDocument($fromKey, $toKey);
        $this->sidecarLinks->moveWithDocument($fromKey, $toKey);

        return $this->recordMove($fromKey, $toKey);
    }

    /**
     * #1517: before a FileNode/set content write. Like a WebDAV PUT, it is an
     * outside write to a Docs document, detected on the next yjs read. It is
     * also the version pre-write hook for an outside overwrite.
     */
    public function recordBeforeContentWrite(string $key, ?WriteActor $actor, ?string $label = null): ?FileVersion
    {
        $this->sidecarLinks->recordBeforeExternalWrite($key);

        return $this->recordBeforeVersionedWrite($key, $actor, WriteKind::Outside, $label);
    }

    /**
     * The version pre-write hook alone (Epic #2399): seals and the drift check
     * before the bytes change. It never sets the Docs outside-write marker,
     * so the collab PUT and MCP writes call this one.
     */
    public function recordBeforeVersionedWrite(string $key, ?WriteActor $actor, WriteKind $kind, ?string $label = null): ?FileVersion
    {
        $node = $this->isHiddenKey($key) ? null : $this->liveByKey($key);

        return $node === null ? null : $this->versions->beforeWrite($node, $actor, $kind, $label);
    }

    /**
     * #1517: a file replacing a document at the same path keeps the Docs
     * state there. Runs the destroy, then puts the sidecar and row back. The
     * version history waits for the new node at that path, which adopts it.
     */
    public function replaceKeepingDocsState(string $key, callable $destroy, ?WriteActor $actor, bool $sealFirst): void
    {
        $existing = $this->liveByKey($key);
        if ($existing !== null) {
            $this->versions->holdForReplace($existing, $actor, $sealFirst);
        }
        $held = $this->sidecarLinks->holdForReplace($key);
        $destroy();
        if ($held !== null) {
            $this->sidecarLinks->restoreAfterReplace($key, $held);
        }
    }

    /**
     * Document delete on a write route. {@see recordDelete} stays sidecar-free
     * so a reindex of an already-missing file leaves an orphan sidecar in place.
     */
    public function recordDeleteWithSidecar(string $key): void
    {
        $this->sidecars->deleteWithDocument($key);
        $this->sidecarLinks->deleteWithDocument($key);
        $this->recordDelete($key);
    }

    // ---------------------------------------------------------------
    // Reconciliation (lazy self-heal + backfill)

    /**
     * Makes sure the account's root nodes exist, then reconciles the given
     * directory's direct children against the disk. Minted rows appear as
     * created in /changes (correct: newly discovered), vanished rows are
     * tombstoned.
     *
     * @param  list<string>  $groupSlugs
     */
    public function ensureRootsIndexed(string $username, array $groupSlugs): void
    {
        $this->markers->batch(fn () => $this->indexMissingRoots($username, $groupSlugs));
    }

    /**
     * @param  list<string>  $groupSlugs
     */
    private function indexMissingRoots(string $username, array $groupSlugs): void
    {
        foreach (FileNodeVisibility::roots($username, $groupSlugs) as $root) {
            if ($this->liveByKey($root) !== null) {
                continue;
            }
            $disk = $this->storage->files();
            if (! $disk->directoryExists($root)) {
                // Personal homes are created lazily on first DAV access;
                // mirror that here so the root node always exists.
                if (str_starts_with($root, 'users/')) {
                    $disk->makeDirectory($root);
                } else {
                    continue;
                }
            }
            $seq = $this->seq->next();
            $this->markers->touch($root);
            JmapFileNode::query()->create([
                'node_id' => $this->mintNodeId(),
                'storage_key' => $root,
                'parent_node_id' => null,
                'name' => basename($root),
                'is_dir' => true,
                'created_seq' => $seq,
                'change_seq' => $seq,
            ]);
        }
    }

    /** @return list<JmapFileNode> the directory's live children once reconciled */
    public function reconcileDirectory(JmapFileNode $dirNode): array
    {
        return $this->markers->batch(fn (): array => $this->reconcileChildren($dirNode));
    }

    /** @return list<JmapFileNode> */
    private function reconcileChildren(JmapFileNode $dir): array
    {
        $dirNode = $this->liveByNodeId((string) $dir->node_id);
        if ($dirNode === null || ! $dirNode->is_dir) {
            return [];
        }

        $onDisk = [];
        foreach ($this->storage->files()->listContents((string) $dirNode->storage_key) as $entry) {
            $onDisk[$entry->path()] = true;
        }
        $children = $this->liveChildren((string) $dirNode->node_id);
        $childKeys = array_map(fn (JmapFileNode $child): string => (string) $child->storage_key, $children);
        $unknown = array_values(array_filter(
            array_diff(array_map('strval', array_keys($onDisk)), $childKeys),
            fn (string $key): bool => ! $this->isHiddenKey($key),
        ));
        $indexed = $unknown === [] ? [] : JmapFileNode::query()
            ->whereIn('storage_key', $unknown)->whereNull('deleted_at')->pluck('storage_key')->all();
        $missing = array_diff($unknown, $indexed);
        foreach ($missing as $childKey) {
            // The default MySQL collation matches keys case- and accent-insensitively, so it decides.
            if ($this->liveByKey($childKey) === null) {
                $this->recordCreate($childKey, null, null, WriteKind::Discovered);
            }
        }

        $gone = array_filter($children, fn (JmapFileNode $child): bool => ! array_key_exists((string) $child->storage_key, $onDisk));
        foreach ($gone as $child) {
            $this->recordDelete((string) $child->storage_key);
        }

        return $missing === [] && $gone === [] ? $children : $this->liveChildren((string) $dirNode->node_id);
    }

    public function pruneTombstones(int $retentionDays): int
    {
        $cutoff = now()->subDays(max(1, $retentionDays));
        $this->seq->raisePruned($this->departures->pruneBefore($cutoff));
        $stale = JmapFileNode::query()
            ->whereNotNull('deleted_at')
            ->where('deleted_at', '<', $cutoff)
            ->get();
        if ($stale->isEmpty()) {
            return 0;
        }

        $maxSeq = (int) $stale->max('change_seq');
        $this->seq->raisePruned($maxSeq);
        JmapFileNode::query()->whereIn('id', $stale->pluck('id'))->delete();
        // A tombstone keeps its version history until it is pruned (trash emptied or expired).
        $this->versions->forgetDocuments(array_values(array_map('strval', $stale->pluck('node_id')->all())));

        return $stale->count();
    }

    // ---------------------------------------------------------------
    // Helpers

    /**
     * Live row at $key plus live descendants, parents before children.
     * `!` is the LIKE escape: portable to SQLite (no default escape) and
     * MySQL (a backslash ESCAPE clause is a syntax error there).
     *
     * @return list<JmapFileNode>
     */
    private function liveSubtree(string $key): array
    {
        $pattern = $this->escapeLike($key).'/%';

        // LIKE ignores case on SQLite and on _ci collations: keep only the
        // exact key and keys under "$key/" by byte comparison.
        return array_values(JmapFileNode::query()
            ->whereNull('deleted_at')
            ->where(function ($query) use ($key, $pattern): void {
                $query->where('storage_key', $key)
                    ->orWhereRaw("storage_key LIKE ? ESCAPE '!'", [$pattern]);
            })
            ->orderBy('storage_key')
            ->get()
            ->filter(static fn (JmapFileNode $row): bool => (string) $row->storage_key === $key
                || str_starts_with((string) $row->storage_key, $key.'/'))
            ->all());
    }

    private function ensureParentIndexed(string $key): ?JmapFileNode
    {
        $parentKey = dirname($key);
        if ($parentKey === '.' || $parentKey === '' || $parentKey === '/') {
            return null;
        }
        $parent = $this->liveByKey($parentKey);
        if ($parent !== null) {
            return $parent;
        }
        // Walk upward: mint missing ancestors (bounded by path depth).
        if (! $this->isRootedKey($parentKey)) {
            return null;
        }
        if ($this->storage->files()->directoryExists($parentKey)) {
            $grand = $this->ensureParentIndexed($parentKey);
            $seq = $this->seq->next();
            $this->markers->touch($parentKey);

            return JmapFileNode::query()->create([
                'node_id' => $this->mintNodeId(),
                'storage_key' => $parentKey,
                'parent_node_id' => $grand?->node_id,
                'name' => basename($parentKey),
                'is_dir' => true,
                'created_seq' => $seq,
                'change_seq' => $seq,
            ]);
        }

        return null;
    }

    /**
     * Keys outside users/... and groups/... (e.g. temp areas) are never nodes.
     */
    private function isRootedKey(string $key): bool
    {
        if (preg_match('#^(users|groups)/[^/]+#', $key) !== 1) {
            return false;
        }

        return true;
    }

    private function mintNodeId(): string
    {
        return 'fn-'.Str::lower(Str::replace('-', '', Str::uuid()->toString()));
    }

    private function escapeLike(string $value): string
    {
        return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $value);
    }
}
