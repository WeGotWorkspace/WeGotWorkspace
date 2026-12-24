<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Dav\Storage\DavPayloadCodec;
use App\Models\Card;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * One value per vCard, read from the parsed card into its own table, so a
 * query never searches raw `carddata` (#3036).
 *
 * Rows are keyed by the card's etag: `refresh()` finds the cards written
 * since, whichever code path wrote them, and reads them in batches, so a
 * reader never queries a partial index. CardKindIndex and CardTextIndex
 * are the two indexes.
 */
abstract class CardFactIndex
{
    private const BATCH = 200;

    /** The index table: `card_id` (primary), `etag` and the value column. */
    abstract protected function table(): string;

    abstract protected function column(): string;

    /** The value for one vCard; null when it has none or cannot be read. */
    abstract protected function valueOf(string $vcard): ?string;

    /**
     * Reads every card in the scope whose row is missing or older than its
     * etag, in batches.
     *
     * @return int how many cards were read
     */
    public function refresh(?int $addressBookId = null): int
    {
        $done = 0;
        while (true) {
            $stale = $this->db()->table('cards as c')
                ->leftJoin($this->table().' as k', 'k.card_id', '=', 'c.id')
                ->where(static function (Builder $query): void {
                    $query->whereNull('k.card_id')->orWhereRaw("k.etag != COALESCE(c.etag, '')");
                })
                ->when($addressBookId !== null, static fn (Builder $query) => $query->where('c.addressbookid', $addressBookId))
                ->orderBy('c.id')
                ->limit(self::BATCH)
                ->pluck('c.id')
                ->map(static fn ($id): int => (int) $id)
                ->all();
            if ($stale === []) {
                break;
            }
            $this->read(array_values($stale));
            $done += count($stale);
        }

        return $done;
    }

    /**
     * @return int how many cards' rows were removed
     */
    public function prune(): int
    {
        $db = $this->db();
        $table = $this->table();
        $ids = $db->table($table)
            ->whereNotExists(static fn (Builder $exists) => $exists->from('cards')->whereColumn('cards.id', $table.'.card_id'))
            ->pluck('card_id')
            ->all();
        foreach (array_chunk($ids, self::BATCH) as $chunk) {
            $db->table($table)->whereIn('card_id', $chunk)->delete();
        }

        return count($ids);
    }

    protected function db(): Connection
    {
        return DB::connection('wgw');
    }

    /**
     * @param  list<int>  $ids
     */
    private function read(array $ids): void
    {
        $db = $this->db();
        $rows = [];
        // Raw rows, decoded through the storage seam (#3037): index upkeep
        // hydrates no models, so it fires no model events.
        $codec = app(DavPayloadCodec::class);
        foreach (Card::query()->toBase()->whereIn('id', $ids)->get(['id', 'etag', 'carddata']) as $card) {
            $raw = (string) $codec->load(is_string($card->carddata) ? $card->carddata : null);
            $rows[] = [
                'card_id' => (int) $card->id,
                'etag' => is_string($card->etag) ? $card->etag : '',
                'value' => trim($raw) === '' ? null : $this->valueOf($raw),
            ];
        }
        if ($rows === []) {
            return;
        }

        $table = $this->table();
        $column = $this->column();
        $db->transaction(static function () use ($db, $rows, $table, $column): void {
            // Only cards still at the etag that was parsed: one written since
            // stays stale for the next refresh, so an older value never lands
            // under a newer etag.
            $current = $db->table('cards')->whereIn('id', array_column($rows, 'card_id'))->pluck('etag', 'id');
            $fresh = array_values(array_filter(
                $rows,
                static fn (array $row): bool => $current->has($row['card_id'])
                    && (is_string($current[$row['card_id']]) ? $current[$row['card_id']] : '') === $row['etag'],
            ));
            if ($fresh !== []) {
                $db->table($table)->upsert(
                    array_map(static fn (array $row): array => ['card_id' => $row['card_id'], 'etag' => $row['etag'], $column => $row['value']], $fresh),
                    ['card_id'],
                    ['etag', $column],
                );
            }
        }, 3);
    }
}
