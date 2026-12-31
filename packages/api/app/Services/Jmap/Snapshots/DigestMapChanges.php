<?php

declare(strict_types=1);

namespace App\Services\Jmap\Snapshots;

use App\Services\Jmap\JmapMethodException;

/**
 * `/changes` over a stored id → record-digest map, for types whose state is a digest of
 * that map (account security #3229, admin directory #3230). The callers own where a map
 * is kept (a table, the app cache); the diff, the `maxChanges` cut and the answer are here.
 */
final class DigestMapChanges
{
    /**
     * The state of an id → digest map.
     *
     * @param  array<string, string>  $objects
     */
    public static function stateOf(array $objects): string
    {
        return substr(hash('sha256', json_encode((object) $objects, JSON_THROW_ON_ERROR)), 0, 16);
    }

    /**
     * What changed from `$old` to `$new`. With `$maxChanges`, at most that many ids come
     * back (created, then updated, then destroyed): the new state is then an intermediate
     * one that covers exactly those, and `hasMoreChanges` is true (RFC 8620 §5.2).
     *
     * @param  array<string, string>  $old
     * @param  array<string, string>  $new
     * @param  callable(array<string, string>): string  $store  keeps a map, returns its state
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: string, hasMoreChanges: bool}
     */
    public static function between(array $old, array $new, ?int $maxChanges, callable $store): array
    {
        $created = [];
        $updated = [];
        foreach ($new as $id => $digest) {
            if (! array_key_exists($id, $old)) {
                $created[] = (string) $id;
            } elseif ($old[$id] !== $digest) {
                $updated[] = (string) $id;
            }
        }
        $destroyed = array_map(strval(...), array_keys(array_diff_key($old, $new)));

        if ($maxChanges === null || count($created) + count($updated) + count($destroyed) <= $maxChanges) {
            return [
                'created' => $created,
                'updated' => $updated,
                'destroyed' => $destroyed,
                'newState' => $store($new),
                'hasMoreChanges' => false,
            ];
        }

        $created = array_slice($created, 0, $maxChanges);
        $updated = array_slice($updated, 0, $maxChanges - count($created));
        $destroyed = array_slice($destroyed, 0, $maxChanges - count($created) - count($updated));
        $between = $old;
        foreach ([...$created, ...$updated] as $id) {
            $between[$id] = $new[$id];
        }
        foreach ($destroyed as $id) {
            unset($between[$id]);
        }

        return [
            'created' => $created,
            'updated' => $updated,
            'destroyed' => $destroyed,
            'newState' => $store($between),
            'hasMoreChanges' => true,
        ];
    }

    /**
     * The `maxChanges` argument of a `/changes` call, when it is an integer.
     *
     * @param  array<string, mixed>  $args
     */
    public static function maxChanges(array $args): ?int
    {
        $maxChanges = $args['maxChanges'] ?? null;

        return is_int($maxChanges) ? $maxChanges : null;
    }

    /**
     * The RFC 8620 §5.2 answer; an unknown state is cannotCalculateChanges.
     *
     * @param  array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: string, hasMoreChanges: bool}|null  $changes
     * @return array<string, mixed>
     */
    public static function response(string $accountId, string $sinceState, ?array $changes): array
    {
        if ($changes === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return [
            'accountId' => $accountId,
            'oldState' => $sinceState,
            'newState' => $changes['newState'],
            'hasMoreChanges' => $changes['hasMoreChanges'],
            'created' => $changes['created'],
            'updated' => $changes['updated'],
            'destroyed' => $changes['destroyed'],
        ];
    }
}
