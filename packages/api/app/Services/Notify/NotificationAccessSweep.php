<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationDelivery;
use App\Services\Drive\DriveShareAuthorizer;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Storage\StoragePaths;

/**
 * When access to a shared path is taken away, the notifications about files there leave the
 * bell of everyone who can no longer read them (Epic #2840): a title and a comment excerpt of a
 * file you lost are not yours to keep. Colleagues and people from outside alike.
 *
 * Rows point at their file by node id (#3034); rows written before that still carry its path.
 */
final class NotificationAccessSweep
{
    /** Domains whose rows are about a file, by `data.nodeId` or, on older rows, `data.path`. */
    private const FILE_DOMAINS = ['docs', 'sheets'];

    /** Node ids per query: a revoked folder can hold many files. */
    private const NODE_CHUNK = 500;

    public function __construct(
        private readonly DriveShareAuthorizer $authorizer,
        private readonly NotificationInboxMarkers $markers,
        private readonly FileNodeIndexService $fileNodes,
        private readonly StoragePaths $paths,
    ) {}

    /**
     * Deletes the rows about $virtualPath, or a file below it, whose reader may no longer view
     * that file. Returns how many went.
     */
    public function afterAccessLoss(string $virtualPath): int
    {
        $root = '/'.trim($virtualPath, '/');
        if ($root === '/') {
            return 0;
        }
        /** @var array<string, array<string, list<string>>> $candidates reader => path => row ids */
        $candidates = [];
        foreach ($this->rowsByPath($root) as [$id, $reader, $path]) {
            $candidates[$reader][$path][] = $id;
        }
        foreach ($this->rowsByNode($root) as [$id, $reader, $path]) {
            $candidates[$reader][$path][] = $id;
        }

        $gone = [];
        $principals = [];
        foreach ($candidates as $reader => $byPath) {
            $reader = (string) $reader;
            $may = $this->authorizer->mayViewMany(array_map('strval', array_keys($byPath)), ['username' => $reader, 'role' => 'user']);
            foreach ($byPath as $path => $ids) {
                if (! ($may[(string) $path] ?? false)) {
                    array_push($gone, ...$ids);
                    $principals[$reader] = true;
                }
            }
        }
        $gone = array_values(array_unique($gone));
        if ($gone === []) {
            return 0;
        }
        NotificationDelivery::query()->whereIn('notification_id', $gone)->delete();

        $deleted = Notification::query()->whereIn('id', $gone)->delete();
        // A mass delete skips the model event that moves the marker; an open bell refetches on it.
        foreach (array_keys($principals) as $principal) {
            $this->markers->bump((string) $principal);
        }

        return $deleted;
    }

    /**
     * Rows written before #3034, about $root or a file below it by their stored path.
     *
     * @return list<array{0: string, 1: string, 2: string}> row id, reader, path
     */
    private function rowsByPath(string $root): array
    {
        // LIKE is a coarse filter (_ and % are wildcards); the prefix check below decides.
        $rows = Notification::query()
            ->whereIn('domain', self::FILE_DOMAINS)
            ->where(function ($query) use ($root): void {
                $query->where('data->path', $root)
                    ->orWhere('data->path', 'like', $root.'/%');
            })
            ->get(['id', 'principal', 'data']);

        $out = [];
        foreach ($rows as $row) {
            $path = is_array($row->data) ? ($row->data['path'] ?? null) : null;
            if (is_string($path) && ($path === $root || str_starts_with($path, $root.'/'))) {
                $out[] = [(string) $row->id, strtolower((string) $row->principal), $path];
            }
        }

        return $out;
    }

    /**
     * Rows about the node at $root or one below it, with that node's current path.
     *
     * @return list<array{0: string, 1: string, 2: string}> row id, reader, path
     */
    private function rowsByNode(string $root): array
    {
        $paths = [];
        foreach ($this->fileNodes->liveSelfAndDescendants($this->paths->virtualToStorageKey($root)) as $node) {
            $paths[(string) $node->node_id] = '/'.$node->storage_key;
        }
        $out = [];
        foreach (array_chunk(array_keys($paths), self::NODE_CHUNK) as $chunk) {
            $rows = Notification::query()
                ->whereIn('domain', self::FILE_DOMAINS)
                ->whereIn('data->nodeId', $chunk)
                ->get(['id', 'principal', 'data']);
            foreach ($rows as $row) {
                $nodeId = is_array($row->data) ? ($row->data['nodeId'] ?? null) : null;
                if (is_string($nodeId) && isset($paths[$nodeId])) {
                    $out[] = [(string) $row->id, strtolower((string) $row->principal), $paths[$nodeId]];
                }
            }
        }

        return $out;
    }
}
