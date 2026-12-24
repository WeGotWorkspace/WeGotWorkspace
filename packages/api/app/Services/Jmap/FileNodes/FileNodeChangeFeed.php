<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

use App\Models\JmapFileNode;
use App\Models\JmapFileNodeDeparture;
use Generator;
use Illuminate\Database\Eloquent\Builder;

/**
 * FileNode/changes from the node index: every node with a change after the caller's
 * cursor, in feed order, from two ordered streams.
 *
 * - The nodes under the caller's roots whose row changed. A node created after the cursor
 *   stands where it was created, so a page that ends between its creation and a later edit
 *   delivers it as created and the edit as an update.
 * - The nodes that moved out of or into the caller's sight (#2036, #2063). A move writes
 *   the row of the moved node only, so a moved folder brings its descendants through here.
 *
 * Every node is judged by how it is now against how it was at the cursor. That makes a page
 * a true answer for the state it starts from, whatever happens between two pages.
 */
final class FileNodeChangeFeed
{
    private const CHUNK = 500;

    public function __construct(
        private readonly FileNodeSequence $seq,
        private readonly FileNodeDepartures $departures,
    ) {}

    /**
     * At most `$max` changes after `$since`; null is all of them. `end` is the place to
     * continue from, or null when nothing is left. `last` is the last event the read saw,
     * also when it read to the end.
     *
     * @param  list<string>  $roots
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, end: FileNodeChangeCursor|null, last: FileNodeChangeCursor|null}|null
     *                                                                                                                                                            null when the cursor predates the pruning horizon or is ahead of
     *                                                                                                                                                            the counter (cannotCalculateChanges).
     */
    public function changesSince(FileNodeChangeCursor $since, array $roots, ?int $max = null): ?array
    {
        // A cursor inside a sequence still needs the rest of that sequence.
        $knownThrough = $since->nodeId === null ? $since->seq : $since->seq - 1;
        if ($knownThrough < $this->seq->pruned() || $since->seq > $this->seq->current()) {
            return null;
        }

        $delta = ['created' => [], 'updated' => [], 'destroyed' => []];
        $seen = [];
        $count = 0;
        $end = null;
        foreach ($this->inFeedOrder($this->changedRows($since, $roots, $max), $this->moves($since, $roots, $max)) as $event) {
            if ($max !== null && $count >= $max) {
                return [...$delta, 'end' => $end, 'last' => $end];
            }
            $end = new FileNodeChangeCursor($event['seq'], $event['nodeId']);
            if (isset($seen[$event['nodeId']])) {
                continue;
            }
            $seen[$event['nodeId']] = true;
            $change = $this->judge($event['nodeId'], $event['node'], $event['keyAtSince'], $since, $roots);
            if ($change !== null) {
                $delta[$change][] = $event['nodeId'];
                $count++;
            }
        }

        return [...$delta, 'end' => null, 'last' => $end];
    }

    /**
     * @param  string|null  $keyAtSince  the key at the cursor, when the node moved after it
     * @param  list<string>  $roots
     * @return 'created'|'updated'|'destroyed'|null
     */
    private function judge(string $nodeId, ?JmapFileNode $node, ?string $keyAtSince, FileNodeChangeCursor $since, array $roots): ?string
    {
        $wasVisible = $keyAtSince !== null && FileNodeVisibility::isVisibleKey($keyAtSince, $roots);
        if ($node === null) {
            // The row itself is gone: the caller cannot see it either.
            return $wasVisible ? 'destroyed' : null;
        }
        $key = (string) $node->storage_key;
        $isVisible = FileNodeVisibility::isVisibleKey($key, $roots);
        $isShown = $isVisible && $node->deleted_at === null;
        if ($since->isBefore((int) $node->created_seq, $nodeId)) {
            // Created and gone again within the window: left out (RFC 8620 §5.2).
            return $isShown ? 'created' : null;
        }
        if (! $isShown) {
            // After a page the client's copy is what that page read, not the cursor: a node
            // that came into sight and left again between two pages is still there. A
            // destroyed for an id it never had does no harm. Every event of this feed
            // touches the caller's roots.
            return $wasVisible || $isVisible || $since->nodeId !== null ? 'destroyed' : null;
        }
        if ($since->isBefore((int) $node->change_seq, $nodeId)) {
            return 'updated';
        }

        // Only moved along with its folder. It is news when it came into sight, or out of a
        // dot folder no client lists. After a page it always is: that page may have left it
        // out because it was out of sight for a moment.
        $arrived = ! $wasVisible
            || $since->nodeId !== null
            || (! FileNodeVisibility::isListKey((string) $keyAtSince) && FileNodeVisibility::isListKey($key));

        return $arrived ? 'updated' : null;
    }

    /**
     * Rows under the roots that changed after the cursor.
     *
     * @param  list<string>  $roots
     * @return Generator<int, array{seq: int, nodeId: string, node: JmapFileNode|null, keyAtSince: string|null}>
     */
    private function changedRows(FileNodeChangeCursor $since, array $roots, ?int $max): Generator
    {
        [$isNew, $bindings] = $since->nodeId === null
            ? ['created_seq > ?', [$since->seq]]
            : ['(created_seq > ? OR (created_seq = ? AND node_id > ?))', [$since->seq, $since->seq, $since->nodeId]];
        $place = "CASE WHEN {$isNew} THEN created_seq ELSE change_seq END";

        $last = null;
        do {
            $query = JmapFileNode::query()
                ->select(['node_id', 'storage_key', 'created_seq', 'change_seq', 'deleted_at'])
                ->selectRaw("{$place} AS place", $bindings)
                ->where(fn (Builder $changed) => $since->after($changed, 'change_seq', 'node_id'))
                ->orderBy('place')->orderBy('node_id');
            FileNodeTreeScope::underRoots($query, $roots);
            if ($last !== null) {
                $query->whereRaw("({$place} > ? OR ({$place} = ? AND node_id > ?))", [...$bindings, $last->seq, ...$bindings, $last->seq, $last->nodeId]);
            }
            $rows = $query->when($max !== null, fn (Builder $page): Builder => $page->limit(self::CHUNK))->get();
            $keys = $this->departures->keysAt($since, array_values(array_map(strval(...), $rows->pluck('node_id')->all())));
            foreach ($rows as $row) {
                $last = new FileNodeChangeCursor((int) $row->getAttribute('place'), (string) $row->node_id);
                yield ['seq' => $last->seq, 'nodeId' => (string) $row->node_id, 'node' => $row, 'keyAtSince' => $keys[(string) $row->node_id] ?? null];
            }
        } while ($max !== null && $rows->count() === self::CHUNK);
    }

    /**
     * Moves after the cursor that started or ended under the roots.
     *
     * @param  list<string>  $roots
     * @return Generator<int, array{seq: int, nodeId: string, node: JmapFileNode|null, keyAtSince: string|null}>
     */
    private function moves(FileNodeChangeCursor $since, array $roots, ?int $max): Generator
    {
        $last = $since;
        do {
            $moves = $this->departures->touching($roots, $last, $max === null ? null : self::CHUNK);
            $ids = array_values(array_unique(array_map(static fn (JmapFileNodeDeparture $move): string => (string) $move->node_id, $moves)));
            $keys = $this->departures->keysAt($since, $ids);
            $nodes = [];
            foreach (array_chunk($ids, self::CHUNK) as $chunk) {
                foreach (JmapFileNode::query()->whereIn('node_id', $chunk)->get(['node_id', 'storage_key', 'created_seq', 'change_seq', 'deleted_at']) as $node) {
                    $nodes[(string) $node->node_id] = $node;
                }
            }
            foreach ($moves as $move) {
                $nodeId = (string) $move->node_id;
                $last = new FileNodeChangeCursor((int) $move->seq, $nodeId);
                yield ['seq' => $last->seq, 'nodeId' => $nodeId, 'node' => $nodes[$nodeId] ?? null, 'keyAtSince' => $keys[$nodeId] ?? null];
            }
        } while ($max !== null && count($moves) === self::CHUNK);
    }

    /**
     * Merges two streams that are each in feed order.
     *
     * @param  Generator<int, array{seq: int, nodeId: string, node: JmapFileNode|null, keyAtSince: string|null}>  $a
     * @param  Generator<int, array{seq: int, nodeId: string, node: JmapFileNode|null, keyAtSince: string|null}>  $b
     * @return Generator<int, array{seq: int, nodeId: string, node: JmapFileNode|null, keyAtSince: string|null}>
     */
    private function inFeedOrder(Generator $a, Generator $b): Generator
    {
        while ($a->valid() || $b->valid()) {
            $takeA = $a->valid() && (! $b->valid()
                || [$a->current()['seq'], $a->current()['nodeId']] <= [$b->current()['seq'], $b->current()['nodeId']]);
            $next = $takeA ? $a : $b;
            yield $next->current();
            $next->next();
        }
    }
}
