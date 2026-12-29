<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationDelivery;
use App\Models\NotificationTombstone;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * The inbox change log behind the JMAP `Notification` state
 * (docs/architecture/notifications.md, "JMAP").
 *
 * The state is the principal's inbox marker. A write takes the next marker
 * value as its sequence: a changed row carries it in `modseq`, a deleted row
 * leaves a tombstone with it. {@see Notification} does that per row in its
 * model events; the writes here touch many rows of one principal under one
 * sequence, in one transaction.
 */
final class NotificationChangeLog
{
    /** Tombstones older than this are pruned; a state from before them is cannotCalculateChanges. */
    public const int TOMBSTONE_DAYS = 30;

    /** Changes per Notification/changes call when the client sends no maxChanges. */
    public const int DEFAULT_MAX_CHANGES = 500;

    public function __construct(private readonly NotificationInboxMarkers $markers) {}

    /**
     * Sets $values on the rows of $principal among $ids, under one sequence.
     * Ids that are not this principal's rows are skipped. Returns the ids
     * that changed.
     *
     * @param  list<string>  $ids
     * @param  array<string, mixed>  $values
     * @param  (callable(Builder<Notification>): void)|null  $only  narrows the rows to change
     * @return list<string>
     */
    public function update(string $principal, array $ids, array $values, ?callable $only = null): array
    {
        $principal = strtolower(trim($principal));
        if ($ids === []) {
            return [];
        }

        return DB::connection('wgw')->transaction(function () use ($principal, $ids, $values, $only): array {
            $query = Notification::query()->where('principal', $principal)->whereIn('id', $ids);
            if ($only !== null) {
                $only($query);
            }
            $changed = $this->idsOf($query->pluck('id')->all());
            if ($changed === []) {
                return [];
            }
            $seq = $this->markers->next($principal);
            Notification::query()->whereIn('id', $changed)->update([...$values, 'modseq' => $seq]);

            return $changed;
        });
    }

    /**
     * Deletes the rows of $principal among $ids and their deliveries, under
     * one sequence, leaving a tombstone per row. Ids that are not this
     * principal's rows are skipped. Returns the ids that went.
     *
     * @param  list<string>  $ids
     * @return list<string>
     */
    public function destroy(string $principal, array $ids): array
    {
        $principal = strtolower(trim($principal));
        if ($ids === []) {
            return [];
        }

        return DB::connection('wgw')->transaction(function () use ($principal, $ids): array {
            $rows = Notification::query()
                ->where('principal', $principal)
                ->whereIn('id', $ids)
                ->get(['id', 'created_modseq']);
            if ($rows->isEmpty()) {
                return [];
            }
            $seq = $this->markers->next($principal);
            $now = Carbon::now();
            $gone = $this->idsOf($rows->pluck('id')->all());
            NotificationTombstone::query()->insert(array_values($rows->map(static fn (Notification $row): array => [
                'id' => (string) $row->id,
                'principal' => $principal,
                'modseq' => $seq,
                'created_modseq' => (int) $row->created_modseq,
                'destroyed_at' => $now,
            ])->all()));
            NotificationDelivery::query()->whereIn('notification_id', $gone)->delete();
            Notification::query()->whereIn('id', $gone)->delete();

            return $gone;
        });
    }

    /**
     * {@see destroy()} for the rows of many principals.
     *
     * @param  array<string, list<string>>  $idsByPrincipal
     * @return int how many rows went
     */
    public function destroyByPrincipal(array $idsByPrincipal): int
    {
        $count = 0;
        foreach ($idsByPrincipal as $principal => $ids) {
            $count += count($this->destroy((string) $principal, $ids));
        }

        return $count;
    }

    /**
     * What changed in $principal's inbox after $since, at most about $max ids
     * (one write of many rows is never split). Null when $since is not a state
     * this log can answer (ahead of the marker, or older than the pruned
     * tombstones).
     *
     * A row created after $since is reported as created, at the sequence it
     * was created at, also when it changed again later: a page that ends in
     * between still hands it over. A row created and deleted after $since is
     * not reported at all.
     *
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>, newState: int, hasMoreChanges: bool}|null
     */
    public function changes(string $principal, int $since, int $max = self::DEFAULT_MAX_CHANGES): ?array
    {
        $principal = strtolower(trim($principal));
        // Read the state before the rows: a write that commits in between is
        // then reported again next time, never skipped.
        $current = $this->markers->markerFor($principal);
        if ($since > $current || $since < $this->markers->prunedFor($principal)) {
            return null;
        }

        /** @var list<array{seq: int, id: string, kind: 'created'|'updated'|'destroyed'}> $events */
        $events = [];
        $rows = Notification::query()
            ->where('principal', $principal)
            ->where('modseq', '>', $since)
            ->get(['id', 'modseq', 'created_modseq']);
        foreach ($rows as $row) {
            $created = (int) $row->created_modseq > $since;
            $seq = $created ? (int) $row->created_modseq : (int) $row->modseq;
            if ($seq <= $current) {
                $events[] = ['seq' => $seq, 'id' => (string) $row->id, 'kind' => $created ? 'created' : 'updated'];
            }
        }
        $tombstones = NotificationTombstone::query()
            ->where('principal', $principal)
            ->where('modseq', '>', $since)
            ->where('modseq', '<=', $current)
            ->where('created_modseq', '<=', $since)
            ->get(['id', 'modseq']);
        foreach ($tombstones as $tombstone) {
            $events[] = ['seq' => (int) $tombstone->modseq, 'id' => (string) $tombstone->id, 'kind' => 'destroyed'];
        }
        usort($events, static fn (array $a, array $b): int => [$a['seq'], $a['id']] <=> [$b['seq'], $b['id']]);

        $out = ['created' => [], 'updated' => [], 'destroyed' => []];
        $newState = $current;
        $taken = 0;
        foreach ($events as $index => $event) {
            $startsSeq = $index === 0 || $events[$index - 1]['seq'] !== $event['seq'];
            if ($startsSeq && $taken > 0 && $taken + $this->seqSize($events, $index) > $max) {
                $newState = $events[$index - 1]['seq'];

                return [...$out, 'newState' => $newState, 'hasMoreChanges' => true];
            }
            $out[$event['kind']][] = $event['id'];
            $taken++;
        }

        return [...$out, 'newState' => $newState, 'hasMoreChanges' => false];
    }

    /**
     * Deletes tombstones older than {@see TOMBSTONE_DAYS} and raises each
     * principal's horizon past them. Returns how many went.
     */
    public function pruneTombstones(): int
    {
        $cutoff = Carbon::now()->subDays(self::TOMBSTONE_DAYS);
        $horizons = NotificationTombstone::query()
            ->where('destroyed_at', '<', $cutoff)
            ->groupBy('principal')
            ->selectRaw('principal, max(modseq) as seq')
            ->get();
        foreach ($horizons as $horizon) {
            $this->markers->raisePruned((string) $horizon->principal, (int) $horizon->getAttribute('seq'));
        }

        return NotificationTombstone::query()->where('destroyed_at', '<', $cutoff)->delete();
    }

    /**
     * How many events share the sequence of $events[$from].
     *
     * @param  list<array{seq: int, id: string, kind: string}>  $events
     */
    private function seqSize(array $events, int $from): int
    {
        $size = 0;
        for ($i = $from; $i < count($events) && $events[$i]['seq'] === $events[$from]['seq']; $i++) {
            $size++;
        }

        return $size;
    }

    /**
     * @param  array<mixed>  $ids
     * @return list<string>
     */
    private function idsOf(array $ids): array
    {
        return array_values(array_map(static fn (mixed $id): string => (string) $id, $ids));
    }
}
