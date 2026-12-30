<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Models\JmapFileNode;
use App\Services\Collab\CollabSidecarMover;
use App\Services\Collab\CollabSidecarPaths;
use App\Services\Collab\DocYjsStateStore;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Log;

/**
 * Keeps a Docs or Sheets log with its base when the file node under a path
 * changes (#2446, spec § Edge cases). The base sidecar and link row are keyed
 * by path; the log by node id. A rename, move or trash keeps the node, so it
 * needs nothing here. The steps here are:
 *
 * - a DAV COPY of a directory: DAV skips the hidden base sidecars, so they
 *   are copied here, and the destination node gets a copy of the log;
 * - a JMAP same-file replace: the log waits for the node that ends at the
 *   path, which takes it over (moved after an owner's hard delete, copied
 *   when a grantee's replace trashed the old node, which keeps its own);
 * - a save swap (`doc` → `doc~`, temp → `doc`): the base sidecar and link
 *   row move back to `doc`, and the log onto the node that ends there;
 * - a hard delete that nothing adopts: the log and archives go.
 *
 * A log only ever lands on a node with a base sidecar at its path: entries
 * without their base cannot be applied. Every step is best effort, like the
 * rest of the path bookkeeping, and logs at error when it fails.
 */
final class CollabLogNodes
{
    /** @var array<string, string> document key → node id held across a replace */
    private array $held = [];

    public function __construct(
        private readonly CollabUpdateLog $log,
        private readonly DocYjsStateStore $links,
        private readonly CollabSidecarMover $sidecars,
        private readonly WgwStorage $storage,
        private readonly StoragePaths $paths,
    ) {}

    /**
     * After the index recorded a DAV COPY.
     *
     * @param  list<JmapFileNode>  $source  the copied source rows
     * @param  array<string, string>  $idMap  source node id → destination node id
     */
    public function afterCopy(array $source, array $idMap, string $fromKey, string $toKey): void
    {
        $this->attempt('copy', function () use ($source, $idMap, $fromKey, $toKey): void {
            foreach ($source as $row) {
                $sourceId = (string) $row->node_id;
                if ($row->is_dir || ! isset($idMap[$sourceId])) {
                    continue;
                }
                $sourceKey = (string) $row->storage_key;
                $destKey = $sourceKey === $fromKey ? $toKey : $toKey.substr($sourceKey, strlen($fromKey));
                if ($sourceKey !== $fromKey && ! $this->hasBase($destKey) && $this->hasBase($sourceKey)) {
                    // DAV listings hide sidecars, so a directory copy leaves them behind.
                    $this->storage->files()->copy($this->sidecarKey($sourceKey), $this->sidecarKey($destKey));
                }
                if (! $this->hasBase($destKey)) {
                    continue;
                }
                $this->links->copyWithDocument($sourceKey, $destKey);
                $this->log->copy($sourceId, $idMap[$sourceId]);
            }
        });
    }

    /** Before a JMAP same-file replace destroys the node at `$key`. */
    public function holdForReplace(string $key, ?JmapFileNode $existing): void
    {
        if ($existing !== null && ! $existing->is_dir && $this->log->exists((string) $existing->node_id)) {
            $this->held[$key] = (string) $existing->node_id;
        }
    }

    /** A node was recorded at its key: it takes over a log held there. */
    public function adoptHeld(?JmapFileNode $node): void
    {
        if ($node === null || $node->is_dir) {
            return;
        }
        $key = (string) $node->storage_key;
        $heldId = $this->held[$key] ?? null;
        if ($heldId === null || $heldId === (string) $node->node_id) {
            return;
        }
        unset($this->held[$key]);
        $this->attempt('replace', function () use ($heldId, $node, $key): void {
            if (! $this->hasBase($key)) {
                return;
            }
            $stillLive = JmapFileNode::query()->where('node_id', $heldId)->whereNull('deleted_at')->exists();
            // A grantee's replace trashed the old node with its sidecar: it keeps its log.
            $stillLive
                ? $this->log->copy($heldId, (string) $node->node_id)
                : $this->log->move($heldId, (string) $node->node_id);
        });
    }

    /**
     * Save swap, after the index re-keyed: `$swapped` is the document that
     * was renamed away (now at its temp name), `$moved` the node now at
     * `$toKey`. Its base sidecar and link row come back to `$toKey`, and its
     * log moves onto `$moved`.
     */
    public function adoptSwap(?JmapFileNode $swapped, ?JmapFileNode $moved, string $toKey): void
    {
        if ($swapped === null || $moved === null || (string) $swapped->node_id === (string) $moved->node_id) {
            return;
        }
        $this->attempt('swap', function () use ($swapped, $moved, $toKey): void {
            $awayKey = (string) $swapped->storage_key;
            if (! $this->hasBase($awayKey) || $this->hasBase($toKey)) {
                return;
            }
            $this->sidecars->moveWithDocument($awayKey, $toKey);
            $this->links->moveWithDocument($awayKey, $toKey);
            $this->log->move((string) $swapped->node_id, (string) $moved->node_id);
        });
    }

    /**
     * A hard delete: the log and archives of these nodes go, unless a
     * replace holds them for the node that comes next.
     *
     * @param  list<string>  $nodeIds
     */
    public function forget(array $nodeIds): void
    {
        $held = array_values($this->held);
        $ids = array_values(array_filter($nodeIds, static fn (string $id): bool => ! in_array($id, $held, true)));
        $this->attempt('purge', fn () => $this->log->purge($ids));
    }

    /** A long-lived worker starts every request without holds of the last one. */
    public function forgetHeld(): void
    {
        $this->held = [];
    }

    private function hasBase(string $documentKey): bool
    {
        if (CollabSidecarPaths::isSidecarName(basename($documentKey))) {
            return false;
        }

        return $this->storage->files()->fileExists($this->sidecarKey($documentKey));
    }

    private function sidecarKey(string $documentKey): string
    {
        return $this->paths->virtualToStorageKey(CollabSidecarPaths::sidecarVirtualPath($this->paths, '/'.$documentKey));
    }

    private function attempt(string $step, callable $operation): void
    {
        try {
            $operation();
        } catch (\Throwable $e) {
            Log::error('collab_log_sync_failed', ['step' => $step, 'error' => $e->getMessage()]);
        }
    }
}
