<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Models\AccountSecurityState;

/**
 * States of the account-security types (#3229), derived from the records.
 *
 * A record's digest covers every property except its volatile ones; the state is
 * a digest of the id → record-digest map. The same list always has the same
 * state, whatever path changed it, and a revoke elsewhere (sign-out
 * everywhere, a password change, an expiry) moves it too.
 *
 * A state handed to a client is stored with its map, so `/changes` is an
 * exact diff: ids only in the old map are destroyed, ids only in the new one
 * created, ids whose digest differs updated. A state not stored, or pruned
 * after {@see RETENTION_SECONDS}, is cannotCalculateChanges.
 */
final class AccountSecurityStates
{
    public const int RETENTION_SECONDS = 30 * 24 * 3600;

    /**
     * The state of these records, without storing it (the push read).
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function stateOf(AccountSecurityType $type, array $records): string
    {
        return $this->digestOfMap($this->objectDigests($type, $records));
    }

    /**
     * The state of these records, stored so a later `/changes` can start from it.
     *
     * @param  list<array<string, mixed>>  $records
     */
    public function handOut(AccountSecurityType $type, string $username, array $records): string
    {
        return $this->store($type, $username, $this->objectDigests($type, $records));
    }

    /**
     * Stores an id → digest map as a state and returns it.
     *
     * @param  array<string, string>  $objects
     */
    private function store(AccountSecurityType $type, string $username, array $objects): string
    {
        ksort($objects, SORT_STRING);
        $state = $this->digestOfMap($objects);
        $now = time();
        AccountSecurityState::query()->upsert(
            [[
                'username' => $username,
                'type' => $type->name(),
                'state' => $state,
                'objects' => json_encode((object) $objects, JSON_THROW_ON_ERROR),
                'created_at' => $now,
            ]],
            ['username', 'type', 'state'],
            ['created_at'],
        );
        AccountSecurityState::query()
            ->where('username', $username)
            ->where('type', $type->name())
            ->where('created_at', '<', $now - self::RETENTION_SECONDS)
            ->delete();

        return $state;
    }

    /**
     * What changed between a stored state and these records, and the new state,
     * or null when the old state is unknown. With `$maxChanges`, at most that
     * many ids come back (created, then updated, then destroyed): the new state
     * is then an intermediate one that covers exactly those, and
     * `hasMoreChanges` is true (RFC 8620 §5.2).
     *
     * @param  list<array<string, mixed>>  $records
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: string, hasMoreChanges: bool}|null
     */
    public function changesSince(
        AccountSecurityType $type,
        string $username,
        string $sinceState,
        array $records,
        ?int $maxChanges = null,
    ): ?array {
        $row = AccountSecurityState::query()
            ->where('username', $username)
            ->where('type', $type->name())
            ->where('state', $sinceState)
            ->where('created_at', '>=', time() - self::RETENTION_SECONDS)
            ->first();
        if ($row === null) {
            return null;
        }
        $decoded = json_decode((string) $row->objects, true);
        /** @var array<string, string> $old */
        $old = is_array($decoded) ? $decoded : [];
        $new = $this->objectDigests($type, $records);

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
                'newState' => $this->store($type, $username, $new),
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
            'newState' => $this->store($type, $username, $between),
            'hasMoreChanges' => true,
        ];
    }

    /**
     * @param  list<array<string, mixed>>  $records
     * @return array<string, string> id → digest, sorted by id
     */
    private function objectDigests(AccountSecurityType $type, array $records): array
    {
        $skip = array_flip($type->volatileProperties());
        $objects = [];
        foreach ($records as $record) {
            $stable = array_diff_key($record, $skip);
            ksort($stable);
            $objects[(string) $record['id']] = substr(hash('sha256', json_encode($stable, JSON_THROW_ON_ERROR)), 0, 16);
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
