<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\Snapshots\DigestMapChanges;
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
        return DigestMapChanges::stateOf($this->objectDigests($records));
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
        return DigestMapChanges::between(
            $old,
            $this->objectDigests($records),
            $maxChanges,
            fn (array $objects): string => $this->store($type, $objects),
        );
    }

    /**
     * @param  array<string, string>  $objects
     */
    private function store(AdminDirectoryType $type, array $objects): string
    {
        ksort($objects, SORT_STRING);
        $state = DigestMapChanges::stateOf($objects);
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
}
