<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use Illuminate\Support\Facades\Cache;

/**
 * States of the admin types (#3230), derived from the records.
 *
 * A record's digest covers all its properties; the state is a digest of the id → digest
 * map. The same list always has the same state, whatever path changed it, so a write here,
 * a Team admin's member change or a user's own name change all move it, and push wakes
 * every open admin page.
 *
 * A state handed to a client keeps its map in the app cache for {@see RETENTION_SECONDS},
 * so `/changes` is an exact diff: ids only in the old map are destroyed, ids only in the
 * new one created, ids whose digest differs updated. A state whose map is gone (expired,
 * cache cleared) is cannotCalculateChanges, and the client reads the list again. Nothing
 * here needs a table: the states are site-wide, and losing one costs one list read.
 */
final class AdminDirectoryStates
{
    public const int RETENTION_SECONDS = 7 * 24 * 3600;

    /**
     * The state of these records, without storing it (the push read).
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function stateOf(array $records): string
    {
        return $this->digestOfMap($this->objectDigests($records));
    }

    /**
     * The state of these records, stored so a later `/changes` can start from it.
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function handOut(AdminDirectoryType $type, array $records): string
    {
        return $this->store($type, $this->objectDigests($records));
    }

    /**
     * What changed between a stored state and these records, and the new state, or null
     * when the old state is unknown. With `$maxChanges`, at most that many ids come back
     * (created, then updated, then destroyed): the new state is then an intermediate one
     * that covers exactly those, and `hasMoreChanges` is true (RFC 8620 §5.2).
     *
     * @param  list<array<string, mixed>>  $records
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: string, hasMoreChanges: bool}|null
     */
    public function changesSince(AdminDirectoryType $type, string $sinceState, array $records, ?int $maxChanges = null): ?array
    {
        if (preg_match('/^[0-9a-f]{16}$/', $sinceState) !== 1) {
            return null;
        }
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
                'newState' => $this->store($type, $new),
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
            'newState' => $this->store($type, $between),
            'hasMoreChanges' => true,
        ];
    }

    /**
     * @param  array<string, string>  $objects
     */
    private function store(AdminDirectoryType $type, array $objects): string
    {
        ksort($objects, SORT_STRING);
        $state = $this->digestOfMap($objects);
        $key = $this->key($type, $state);
        // Re-put an existing state too: a state in use keeps its map.
        Cache::put($key, $objects, self::RETENTION_SECONDS);

        return $state;
    }

    private function key(AdminDirectoryType $type, string $state): string
    {
        return 'wgw:jmap-admin-state:'.$type->name().':'.$state;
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
