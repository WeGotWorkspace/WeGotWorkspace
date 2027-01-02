<?php

declare(strict_types=1);

namespace App\Services\Jmap\Snapshots;

use App\Services\Jmap\JmapMethodException;
use Illuminate\Support\Facades\Cache;

/**
 * `/changes` and `/queryChanges` for a type whose list is computed on request
 * and has no change log of its own (#3228): the calendar scheduling inbox and
 * calendar subscriptions.
 *
 * Every answer that hands out a state keeps a snapshot of the list under it,
 * written by the list's own read (`remember()`), never by `/changes` or
 * `/queryChanges`, so a read that gave up on a moving state stores nothing:
 * the ids in result order, each with a hash of its record. A later
 * `/changes` from that state diffs the snapshot with the list now. A state
 * whose snapshot is gone (older than {@see self::TTL_SECONDS}, or from another
 * cache) is `cannotCalculateChanges`, and the client loads the list again
 * (RFC 8620 §5.2). Snapshots hold hashes and ids only, never record data.
 */
final class JmapSnapshotChanges
{
    public const TTL_SECONDS = 7 * 24 * 3600;

    /**
     * Remember the list under this state.
     *
     * @param  list<array<string, mixed>>  $records  in result order, each with an `id`
     */
    public static function remember(string $type, string $username, string $state, array $records): void
    {
        $snapshot = [];
        foreach ($records as $record) {
            $snapshot[] = [(string) $record['id'], self::recordHash($record)];
        }
        Cache::put(self::key($type, $username, $state), $snapshot, self::TTL_SECONDS);
    }

    /**
     * RFC 8620 §5.2 response body from `$sinceState` to `$state`.
     *
     * @param  list<array<string, mixed>>  $records  the list now, as remembered under `$state`
     * @return array<string, mixed>
     */
    public static function changes(string $type, string $username, string $sinceState, string $state, array $records): array
    {
        $body = ['accountId' => $username, 'oldState' => $sinceState, 'newState' => $state, 'hasMoreChanges' => false];
        if ($sinceState === $state) {
            return $body + ['created' => [], 'updated' => [], 'destroyed' => []];
        }
        $before = self::snapshot($type, $username, $sinceState);
        $old = array_column($before, 1, 0);
        $created = $updated = [];
        $now = [];
        foreach ($records as $record) {
            $id = (string) $record['id'];
            $now[$id] = true;
            if (! array_key_exists($id, $old)) {
                $created[] = $id;
            } elseif ($old[$id] !== self::recordHash($record)) {
                $updated[] = $id;
            }
        }
        $destroyed = array_values(array_filter(array_map('strval', array_keys($old)), static fn (string $id): bool => ! isset($now[$id])));

        return $body + ['created' => $created, 'updated' => $updated, 'destroyed' => $destroyed];
    }

    /**
     * RFC 8620 §5.6 response body for an unfiltered query in the list's own order.
     *
     * @param  list<array<string, mixed>>  $records
     * @return array<string, mixed>
     */
    public static function queryChanges(string $type, string $username, string $sinceQueryState, string $state, array $records): array
    {
        $body = ['accountId' => $username, 'oldQueryState' => $sinceQueryState, 'newQueryState' => $state, 'total' => count($records)];
        if ($sinceQueryState === $state) {
            return $body + ['removed' => [], 'added' => []];
        }
        $old = array_column(self::snapshot($type, $username, $sinceQueryState), 1, 0);
        $removed = [];
        $added = [];
        $now = [];
        foreach ($records as $index => $record) {
            $id = (string) $record['id'];
            $now[$id] = true;
            if (! array_key_exists($id, $old) || $old[$id] !== self::recordHash($record)) {
                if (array_key_exists($id, $old)) {
                    $removed[] = $id;
                }
                $added[] = ['id' => $id, 'index' => $index];
            }
        }
        foreach (array_keys($old) as $id) {
            if (! isset($now[(string) $id])) {
                $removed[] = (string) $id;
            }
        }

        return $body + ['removed' => $removed, 'added' => $added];
    }

    /** A state over records: the same records in the same order give the same state. */
    public static function stateOf(string $prefix, string $basis): string
    {
        return $prefix.substr(hash('sha256', $basis), 0, 32);
    }

    /**
     * @return list<array{0: string, 1: string}>
     */
    private static function snapshot(string $type, string $username, string $state): array
    {
        $snapshot = Cache::get(self::key($type, $username, $state));
        if (! is_array($snapshot)) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        /** @var list<array{0: string, 1: string}> $snapshot */
        return $snapshot;
    }

    /** @param  array<string, mixed>  $record */
    private static function recordHash(array $record): string
    {
        return substr(hash('sha256', json_encode($record, JSON_THROW_ON_ERROR)), 0, 16);
    }

    private static function key(string $type, string $username, string $state): string
    {
        return 'jmap-snapshot:'.$type.':'.hash('sha256', $username).':'.$state;
    }
}
