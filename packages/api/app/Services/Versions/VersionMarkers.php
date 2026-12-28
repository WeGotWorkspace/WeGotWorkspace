<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\JmapFileNodeRootMarker;
use App\Observers\FileVersionObserver;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\FileNodes\FileNodeRootMarkers;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * A change counter per Drive root for version history (#3225): the
 * `FileVersion` state is built from it, so a write wakes the people who can
 * see that root and nobody else.
 *
 * The counters live in `jmap_file_node_root_markers` under their own key
 * (`versions:` plus the root), so no table is added: a FileNode marker and a
 * version marker never share a row. The roots of a document are the roots
 * {@see FileNodeRootMarkers::rootsForKey()} gives for its storage key.
 *
 * Every write of a `file_versions` row touches its document
 * ({@see FileVersionObserver}, and the bulk deletes call
 * {@see touch()} themselves). Bound as a scoped singleton: inside
 * {@see batch()} each root is bumped once when the outermost batch ends.
 * A failed bump is logged, never thrown: the doorbell must not fail a save.
 */
final class VersionMarkers
{
    private const KEY_PREFIX = 'versions:';

    private int $depth = 0;

    /** @var array<string, true> roots waiting for a bump */
    private array $pending = [];

    /** @var array<string, list<string>> document id → roots, for this request */
    private array $rootsByDocument = [];

    public function __construct(
        private readonly FileNodeIndexService $fileNodes,
        private readonly FileNodeRootMarkers $rootMarkers,
    ) {}

    /**
     * @template T
     *
     * @param  callable(): T  $operation
     * @return T
     */
    public function batch(callable $operation): mixed
    {
        $this->depth++;
        try {
            return $operation();
        } finally {
            $this->depth--;
            if ($this->depth === 0) {
                $this->flush();
            }
        }
    }

    /** Records a write to the history of `$documentId` (a FileNode id). */
    public function touch(string $documentId): void
    {
        try {
            foreach ($this->rootsOf($documentId) as $root) {
                $this->pending[$root] = true;
            }
        } catch (\Throwable $e) {
            Log::error('file_version_marker_lookup_failed', ['error' => $e->getMessage()]);
        }
        if ($this->depth === 0) {
            $this->flush();
        }
    }

    /**
     * Markers for the given roots; a root without a row is 0.
     *
     * @param  list<string>  $roots
     * @return array<string, int>
     */
    public function markersFor(array $roots): array
    {
        $markers = [];
        $byHash = [];
        foreach ($roots as $root) {
            $markers[$root] = 0;
            $byHash[self::hash($root)] = $root;
        }
        if ($byHash === []) {
            return [];
        }
        foreach (JmapFileNodeRootMarker::query()->whereIn('root_hash', array_keys($byHash))->get(['root_hash', 'marker']) as $row) {
            $root = $byHash[(string) $row->root_hash] ?? null;
            if ($root !== null) {
                $markers[$root] = (int) $row->marker;
            }
        }

        return $markers;
    }

    /** @return list<string> */
    private function rootsOf(string $documentId): array
    {
        if (array_key_exists($documentId, $this->rootsByDocument)) {
            return $this->rootsByDocument[$documentId];
        }
        // Only a live file shows history ({@see VersionAccess::nodeFor()}): a gone one wakes nobody.
        $key = $this->fileNodes->liveByNodeId($documentId)?->storage_key;
        $roots = is_string($key) && $key !== '' ? $this->rootMarkers->rootsForKey($key) : [];

        return $this->rootsByDocument[$documentId] = $roots;
    }

    private function flush(): void
    {
        if ($this->pending === []) {
            return;
        }
        $roots = array_keys($this->pending);
        $this->pending = [];
        sort($roots, SORT_STRING);
        $rows = array_map(static fn (string $root): array => [
            'root_hash' => self::hash($root),
            'root_key' => self::KEY_PREFIX.$root,
            'marker' => 1,
        ], $roots);
        try {
            JmapFileNodeRootMarker::query()->upsert($rows, ['root_hash'], ['marker' => DB::raw('marker + 1')]);
        } catch (\Throwable $e) {
            Log::error('file_version_marker_bump_failed', ['roots' => count($roots), 'error' => $e->getMessage()]);
        }
    }

    private static function hash(string $root): string
    {
        return hash('sha256', self::KEY_PREFIX.$root);
    }
}
