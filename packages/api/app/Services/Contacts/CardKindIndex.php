<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Services\Contacts\Conversion\VCardJsContactConverter;

/**
 * The RFC 9553 kind of each vCard, so the `kind` filter never searches raw
 * `carddata` (#3036).
 *
 * The kind is what VCardJsContactConverter reads: KIND or
 * X-ADDRESSBOOKSERVER-KIND, member lines (a group), or X-ABSHOWAS (an org).
 * A card without one, or one the converter refuses, gets a null kind and
 * counts as an individual. Upkeep by etag lives in CardFactIndex.
 */
final class CardKindIndex extends CardFactIndex
{
    public function __construct(
        private readonly VCardJsContactConverter $converter,
    ) {}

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

    protected function table(): string
    {
        return 'card_kinds';
    }

    protected function column(): string
    {
        return 'kind';
    }

    protected function valueOf(string $vcard): ?string
    {
        try {
            $kind = $this->converter->cardFromVCard($vcard, 'debug')['kind'] ?? null;
        } catch (\Throwable) {
            // CardDAV can store a blob the guard rejects (too large, too
            // complex, not a vCard). It counts as an individual, as before.
            return null;
        }

        return is_string($kind) && $kind !== '' ? mb_substr($kind, 0, 255) : null;
    }
}
