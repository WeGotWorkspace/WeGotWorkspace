<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Dav\Storage\DavPayloadCodec;
use App\Models\Card;
use App\Services\Contacts\Conversion\VCardJsContactConverter;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * The RFC 9553 kind of each vCard, so the `kind` filter never searches raw
 * `carddata` (#3036).
 *
 * The kind is what VCardJsContactConverter reads: KIND or
 * X-ADDRESSBOOKSERVER-KIND, member lines (a group), or X-ABSHOWAS (an org).
 * A card without one, or one the converter refuses, gets a null kind and
 * counts as an individual. Rows are keyed by the card's etag, so `refresh()`
 * finds the cards written since, whichever code path wrote them.
 */
final class CardKindIndex
{
    private const BATCH = 200;

    public function __construct(
        private readonly VCardJsContactConverter $converter,
    ) {}

    /**
     * Reads every card in the scope whose kind is missing or older than its
     * etag, in batches, so a reader never queries a partial index.
     *
     * @return int how many cards were read
     */
    public function refresh(?int $addressBookId = null): int
    {
        $done = 0;
        while (true) {
            $stale = $this->db()->table('cards as c')
                ->leftJoin('card_kinds as k', 'k.card_id', '=', 'c.id')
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
     * @return array<string, string> card URI => kind, for cards in this book that name a kind
     */
    public function kindsByUri(int $addressBookId): array
    {
        $this->refresh($addressBookId);

        return $this->db()->table('cards as c')
            ->join('card_kinds as k', 'k.card_id', '=', 'c.id')
            ->where('c.addressbookid', $addressBookId)
            ->whereNotNull('k.kind')
            ->pluck('k.kind', 'c.uri')
            ->map(static fn ($kind): string => (string) $kind)
            ->all();
    }

    /**
     * @return int how many cards' rows were removed
     */
    public function prune(): int
    {
        $db = $this->db();
        $ids = $db->table('card_kinds')
            ->whereNotExists(static fn (Builder $exists) => $exists->from('cards')->whereColumn('cards.id', 'card_kinds.card_id'))
            ->pluck('card_id')
            ->all();
        foreach (array_chunk($ids, self::BATCH) as $chunk) {
            $db->table('card_kinds')->whereIn('card_id', $chunk)->delete();
        }

        return count($ids);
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
            $rows[] = [
                'card_id' => (int) $card->id,
                'etag' => is_string($card->etag) ? $card->etag : '',
                'kind' => $this->kindOf((string) $codec->load(is_string($card->carddata) ? $card->carddata : null)),
            ];
        }
        if ($rows === []) {
            return;
        }

        $db->transaction(static function () use ($db, $rows): void {
            // Only cards still at the etag that was parsed: one written since
            // stays stale for the next refresh, so an older kind never lands
            // under a newer etag.
            $current = $db->table('cards')->whereIn('id', array_column($rows, 'card_id'))->pluck('etag', 'id');
            $fresh = array_values(array_filter(
                $rows,
                static fn (array $row): bool => $current->has($row['card_id'])
                    && (is_string($current[$row['card_id']]) ? $current[$row['card_id']] : '') === $row['etag'],
            ));
            if ($fresh !== []) {
                $db->table('card_kinds')->upsert($fresh, ['card_id'], ['etag', 'kind']);
            }
        }, 3);
    }

    private function kindOf(string $raw): ?string
    {
        if (trim($raw) === '') {
            return null;
        }
        try {
            $kind = $this->converter->cardFromVCard($raw, 'debug')['kind'] ?? null;
        } catch (\Throwable) {
            // CardDAV can store a blob the guard rejects (too large, too
            // complex, not a vCard). It counts as an individual, as before.
            return null;
        }

        return is_string($kind) && $kind !== '' ? mb_substr($kind, 0, 255) : null;
    }

    private function db(): Connection
    {
        return DB::connection('wgw');
    }
}
