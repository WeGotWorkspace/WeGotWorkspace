<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNode;

/**
 * FileNode/changes from the node index: rows whose change_seq passed the
 * caller's state, plus departures for nodes that moved in or out of sight.
 */
final class FileNodeChangeFeed
{
    public function __construct(
        private readonly FileNodeSequence $seq,
        private readonly FileNodeDepartures $departures,
    ) {}

    /**
     * @param  list<string>  $roots
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>}|null
     *                                                                                           null when the sinceState predates the pruning horizon or the
     *                                                                                           counter (cannotCalculateChanges).
     */
    public function changesSince(int $since, array $roots): ?array
    {
        if ($since < $this->seq->pruned() || $since > $this->seq->current()) {
            return null;
        }

        $rows = JmapFileNode::query()
            ->where('change_seq', '>', $since)
            ->orderBy('change_seq')
            ->get();

        $created = [];
        $updated = [];
        $destroyed = [];
        foreach ($rows as $row) {
            if (! FileNodeVisibility::isVisibleKey((string) $row->storage_key, $roots)) {
                continue;
            }
            $nodeId = (string) $row->node_id;
            if ($row->deleted_at !== null) {
                // Created and destroyed within the window → omit (RFC 8620 §5.2).
                if ((int) $row->created_seq > $since) {
                    continue;
                }
                $destroyed[] = $nodeId;
            } elseif ((int) $row->created_seq > $since) {
                $created[] = $nodeId;
            } else {
                $updated[] = $nodeId;
            }
        }
        // Nodes that moved out of sight are destroyed for this caller (#2036); nodes that moved
        // into sight, with every descendant of a moved folder, are updated (#2063).
        $moved = $this->departures->movedSince(
            $since,
            fn (string $key): bool => FileNodeVisibility::isVisibleKey($key, $roots),
        );
        array_push($destroyed, ...$moved['destroyed']);
        array_push($updated, ...$moved['arrived']);

        return [
            'created' => array_values(array_unique($created)),
            'updated' => array_values(array_unique($updated)),
            'destroyed' => array_values(array_unique($destroyed)),
        ];
    }
}
