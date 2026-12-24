<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeChangeFeed;
use App\Services\Jmap\FileNodes\FileNodeSyncState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;

/**
 * FileNode/changes over the global monotonic change sequence with
 * tombstones (design decision 1): rows with change_seq > sinceState,
 * filtered to the account's visible roots, split created/updated/destroyed
 * on created_seq and deleted_at. A sinceState below the tombstone-pruning
 * horizon (or above the counter) → cannotCalculateChanges. `maxChanges` ends
 * the answer early: hasMoreChanges is true and newState continues from there.
 */
final class FileNodeChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly FileNodeChangeFeed $changes,
        private readonly FileNodeAccountSupport $accounts,
        private readonly FileNodeSyncState $syncState,
    ) {}

    public static function name(): string
    {
        return 'FileNode/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::FILENODE;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    /**
     * The state is `<token>.<scopeHash>`, the token being the per-user encrypted sequence ({@see FileNodeSyncState}). A Team join or leave, or a
     * grant that was added, revoked, hidden or changed since `sinceState` answers
     * cannotCalculateChanges, so the client resyncs; so does a legacy or grant-only state.
     */
    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $since = $this->syncState->since($username, $sinceState);
        // Read before the rows: a write in between is then reported again, never skipped.
        $current = $this->syncState->current($username);

        $roots = $this->accounts->rootsFor($username);
        $delta = $this->changes->changesSince($since, $roots, is_int($args['maxChanges'] ?? null) ? $args['maxChanges'] : null);
        if ($delta === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        // The rows were read after $current: when they held a later change, a whole-sequence
        // state would skip what came with it (a folder that moved in and out between the two
        // reads). A state inside the sequence of the last event seen keeps the mid-walk rules.
        $stop = $delta['end'] ?? ($delta['last'] !== null && $delta['last']->seq > $this->syncState->seqOf($username, $current) ? $delta['last'] : null);

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => $stop === null ? $current : $this->syncState->atPage($username, $stop),
            'hasMoreChanges' => $delta['end'] !== null,
            'created' => $delta['created'],
            'updated' => $delta['updated'],
            'destroyed' => $delta['destroyed'],
        ];
    }
}
