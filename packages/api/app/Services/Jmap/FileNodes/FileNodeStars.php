<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\DriveStarredItem;
use App\Models\JmapFileNode;
use App\Services\Drive\DriveStarService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapRequestContext;
use App\Storage\StoragePaths;

/**
 * The WGW stars extension to FileNode (#3222, {@see JmapCapabilities::FILENODE_STARS}).
 *
 * A star is the caller's own: `isStarred` on a node says whether this user starred it.
 * Stars stay keyed by virtual path in `drive_starred_items`, so a move or delete keeps
 * moving and removing them as before ({@see DriveStarService}). A star change bumps the
 * node's change sequence, so FileNode/changes and the push doorbell carry it to the
 * user's other tabs and devices; other viewers of the node see it in their changes too
 * and refetch an unchanged node, which is harmless.
 */
final class FileNodeStars
{
    public const PROPERTY = 'isStarred';

    public function __construct(
        private readonly JmapRequestContext $context,
        private readonly DriveStarService $stars,
        private readonly StoragePaths $paths,
        private readonly FileNodeIndexService $index,
        private readonly FileNodeAccountSupport $accounts,
    ) {}

    /** Whether this request listed the stars capability in `using`. */
    public function enabled(): bool
    {
        return $this->context->uses(JmapCapabilities::FILENODE_STARS);
    }

    /**
     * @param  list<string>  $base
     * @return list<string>
     */
    public function supportedUpdateProps(array $base): array
    {
        return $this->enabled() ? [...$base, self::PROPERTY] : $base;
    }

    /**
     * Node id → whether `$username` starred it, from one query for the whole page.
     *
     * @param  list<JmapFileNode>  $nodes
     * @return array<string, bool>
     */
    public function forNodes(string $username, array $nodes): array
    {
        $idByPath = [];
        foreach ($nodes as $node) {
            $idByPath[$this->virtualPath($node)] = (string) $node->node_id;
        }
        $starred = [];
        foreach ($idByPath as $id) {
            $starred[$id] = false;
        }
        if ($idByPath === []) {
            return $starred;
        }

        foreach (array_chunk(array_keys($idByPath), 500) as $chunk) {
            $rows = DriveStarredItem::query()
                ->where('username', $username)
                ->whereIn('path', $chunk)
                ->pluck('path');
            foreach ($rows as $path) {
                $normalized = $this->paths->normalizeVirtualPath((string) $path);
                if (isset($idByPath[$normalized])) {
                    $starred[$idByPath[$normalized]] = true;
                }
            }
        }

        return $starred;
    }

    /**
     * The requested star state from an update patch, or null when the patch does not name it.
     *
     * @param  array<string, mixed>  $patch
     *
     * @throws FileNodeSetError
     */
    public function requested(array $patch): ?bool
    {
        if (! array_key_exists(self::PROPERTY, $patch)) {
            return null;
        }
        if (! is_bool($patch[self::PROPERTY])) {
            throw new FileNodeSetError([
                'type' => 'invalidProperties',
                'description' => 'isStarred must be a boolean.',
                'properties' => [self::PROPERTY],
            ]);
        }

        return $patch[self::PROPERTY];
    }

    /**
     * Refuses a star change before anything in the patch is written. Anyone who may read
     * the node may star it for themselves; a guest has no stars (the REST route was members
     * only too), and a Drive root cannot be starred.
     *
     * @param  array{username: string, role: string}  $principal
     * @param  array<string, bool>  $rights  the caller's FileNode rights on the node
     *
     * @throws FileNodeSetError
     */
    public function assertMayStar(JmapFileNode $node, array $principal, array $rights, bool $starred): void
    {
        if (strtolower($principal['role']) === 'guest' || ! ($rights['mayRead'] ?? false)) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'No permission to star this node.']);
        }
        if ($node->parent_node_id === null && $starred) {
            throw new FileNodeSetError(['type' => 'forbidden', 'description' => 'A Drive root cannot be starred.']);
        }
    }

    /**
     * Stars or unstars `$node` for the caller, at its path after the rest of the patch
     * (a move in the same update moves the star with it). Call assertMayStar first.
     *
     * @param  array{username: string, role: string}  $principal
     */
    public function apply(JmapFileNode $node, array $principal, bool $starred): void
    {
        $this->stars->setStarred($principal['username'], $this->virtualPath($node), $starred);
        $this->index->recordMetadataChange($node);
    }

    /**
     * The visible live nodes `$username` starred, newest star first. A star on a path the
     * user can no longer see, or on a hidden or archived path, stays hidden.
     *
     * @param  list<string>  $roots
     * @return list<JmapFileNode>
     */
    public function starredNodes(string $username, array $roots): array
    {
        $nodes = [];
        foreach ($this->stars->listPaths($username, static fn (string $path): bool => true) as $path) {
            $node = $this->index->liveByKey($this->paths->virtualToStorageKey($path));
            if ($node === null) {
                continue;
            }
            $node = $this->accounts->visibleLiveNode((string) $node->node_id, $roots, $node);
            if ($node !== null) {
                $nodes[(string) $node->node_id] = $node;
            }
        }

        return array_values($nodes);
    }

    /**
     * The `isStarred` filter value, or null when the filter does not name it.
     *
     * @param  array<string, mixed>  $filter
     */
    public function filterValue(array $filter): ?bool
    {
        if (! array_key_exists(self::PROPERTY, $filter)) {
            return null;
        }
        if (! $this->enabled()) {
            throw new JmapMethodException('unsupportedFilter', 'isStarred needs '.JmapCapabilities::FILENODE_STARS.' in using.');
        }
        if (! is_bool($filter[self::PROPERTY])) {
            throw new JmapMethodException('invalidArguments', 'isStarred must be a boolean.');
        }

        return $filter[self::PROPERTY];
    }

    private function virtualPath(JmapFileNode $node): string
    {
        return $this->paths->normalizeVirtualPath('/'.ltrim((string) $node->storage_key, '/'));
    }
}
