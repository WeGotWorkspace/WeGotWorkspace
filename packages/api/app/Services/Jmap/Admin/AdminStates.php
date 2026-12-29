<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use Illuminate\Support\Facades\Cache;

/**
 * States of the admin types (Epic #3216), derived from the records.
 *
 * A record's digest covers all its properties; the state is a digest of the id → record-digest
 * map. The same list always has the same state, whatever path changed it, and every admin sees
 * the same state. A state handed to a client is kept in the cache with its map for
 * {@see RETENTION_SECONDS}, so `/changes` is an exact diff: ids only in the old map are
 * destroyed, ids only in the new one created, ids whose digest differs updated. A state the
 * cache no longer holds is cannotCalculateChanges, and the client reads the list again.
 */
final class AdminStates
{
    public const int RETENTION_SECONDS = 30 * 24 * 3600;

    /**
     * The state of these records, without keeping it (the push read).
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function stateOf(array $records): string
    {
        return $this->digestOfMap($this->objectDigests($records));
    }

    /**
     * The state of these records, kept so a later `/changes` can start from it.
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function handOut(AdminType $type, array $records): string
    {
        return $this->keep($type, $this->objectDigests($records));
    }

    /**
     * What changed between a kept state and these records, and the new state, or null when the
     * old state is unknown. With `$maxChanges`, at most that many ids come back (created, then
     * updated, then destroyed): the new state is then an intermediate one that covers exactly
     * those, and `hasMoreChanges` is true (RFC 8620 §5.2).
     *
     * @param  list<array<string, mixed>>  $records
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: string, hasMoreChanges: bool}|null
     */
    public function changesSince(AdminType $type, string $sinceState, array $records, ?int $maxChanges = null): ?array
    {
        $old = Cache::get($this->key($type, $sinceState));
        if (! is_array($old)) {
            return null;
        }
        /** @var array<string, string> $old */
        $new = $this->objectDigests($records);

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
                'newState' => $this->keep($type, $new),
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
            'newState' => $this->keep($type, $between),
            'hasMoreChanges' => true,
        ];
    }

    /**
     * @param  array<string, string>  $objects
     */
    private function keep(AdminType $type, array $objects): string
    {
        ksort($objects, SORT_STRING);
        $state = $this->digestOfMap($objects);
        Cache::put($this->key($type, $state), $objects, self::RETENTION_SECONDS);

        return $state;
    }

    private function key(AdminType $type, string $state): string
    {
        return 'jmap-admin-state:'.$type->name().':'.$state;
    }

    /**
     * @param  list<array<string, mixed>>  $records
     * @return array<string, string> id → digest, sorted by id
     */
    private function objectDigests(array $records): array
    {
        $objects = [];
        foreach ($records as $record) {
            ksort($record);
            $objects[(string) $record['id']] = substr(hash('sha256', json_encode($record, JSON_THROW_ON_ERROR)), 0, 16);
        }
        ksort($objects, SORT_STRING);

        return $objects;
    }

    /** @param  array<string, string>  $objects */
    private function digestOfMap(array $objects): string
    {
        return substr(hash('sha256', json_encode((object) $objects, JSON_THROW_ON_ERROR)), 0, 16);
    }
}
