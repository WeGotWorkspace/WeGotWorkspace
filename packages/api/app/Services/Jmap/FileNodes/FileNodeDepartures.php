<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNodeDeparture;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;

/**
 * Keys that moved nodes left (#2036). A move keeps the node id and only
 * rewrites the storage key, so without this record FileNode/changes cannot
 * tell that a node left the caller's sight, for example a Team Doc moved to
 * its owner's personal Trash. RFC 8620 §5.2 wants such a node in `destroyed`.
 */
final class FileNodeDepartures
{
    /**
     * One row per moved node, all at the seq of the move.
     *
     * @param  list<array{node_id: string, from_key: string}>  $moved
     */
    public function record(array $moved, int $seq): void
    {
        $now = now();
        $rows = array_map(
            static fn (array $node): array => [...$node, 'seq' => $seq, 'created_at' => $now],
            $moved,
        );
        foreach (array_chunk($rows, 500) as $chunk) {
            JmapFileNodeDeparture::query()->insert($chunk);
        }
    }

    /**
     * The key each of these nodes had at the cursor: the one its first later move left.
     * A node that did not move after the cursor is not in the result.
     *
     * @param  list<string>  $nodeIds
     * @return array<string, string>
     */
    public function keysAt(FileNodeChangeCursor $since, array $nodeIds): array
    {
        $keys = [];
        foreach (array_chunk($nodeIds, 500) as $chunk) {
            $rows = JmapFileNodeDeparture::query()
                ->whereIn('node_id', $chunk)
                ->where(fn (Builder $later) => $since->after($later, 'seq', 'node_id'))
                ->orderBy('seq')
                ->orderBy('id')
                ->get(['node_id', 'from_key']);
            foreach ($rows as $row) {
                $keys[(string) $row->node_id] ??= (string) $row->from_key;
            }
        }

        return $keys;
    }

    /**
     * Moves after the cursor of nodes that were, or are now, under one of the roots, in feed order.
     *
     * @param  list<string>  $roots
     * @return list<JmapFileNodeDeparture>
     */
    public function touching(array $roots, FileNodeChangeCursor $after, ?int $limit): array
    {
        $query = JmapFileNodeDeparture::query()
            ->from('jmap_file_node_departures as move')
            ->leftJoin('jmap_file_nodes as node', 'node.node_id', '=', 'move.node_id')
            ->where(fn (Builder $later) => $after->after($later, 'move.seq', 'move.node_id'))
            ->where(function (Builder $either) use ($roots): void {
                $either->where(fn (Builder $from) => FileNodeTreeScope::underRoots($from, $roots, 'move.from_key'))
                    ->orWhere(fn (Builder $now) => FileNodeTreeScope::underRoots($now, $roots, 'node.storage_key'));
            })
            ->orderBy('move.seq')
            ->orderBy('move.node_id');
        if ($limit !== null) {
            $query->limit($limit);
        }

        return array_values($query->get(['move.node_id', 'move.seq'])->all());
    }

    /**
     * Deletes departures older than $cutoff. Returns the highest pruned seq
     * (0 when none), so the caller can raise the pruning horizon.
     */
    public function pruneBefore(Carbon $cutoff): int
    {
        $stale = JmapFileNodeDeparture::query()->where('created_at', '<', $cutoff);
        $maxSeq = (int) (clone $stale)->max('seq');
        if ($maxSeq > 0) {
            $stale->delete();
        }

        return $maxSeq;
    }
}
