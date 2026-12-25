<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Services\Contacts\Conversion\VCardJsContactConverter;
use Illuminate\Support\Str;

/**
 * The searchable text of each vCard, for the `text` condition of
 * ContactCard/query (#3087): names, nicknames, email addresses, phone
 * numbers (also as bare digits) and organisations, folded to lower case
 * without accents. Notes and addresses are left out. Upkeep by etag lives
 * in CardFactIndex, so the query never searches raw `carddata` (#3036).
 */
final class CardTextIndex extends CardFactIndex
{
    /** Longer text is cut: a card with thousands of addresses still gets one bounded row. */
    private const MAX_LENGTH = 8000;

    /** A query made only of these characters is a phone number: its digits are matched too. */
    private const PHONE_QUERY = '/^[\d\s+\-().\/]+$/';

    public function __construct(
        private readonly VCardJsContactConverter $converter,
    ) {}

    /**
     * Lower case, accents removed, whitespace collapsed. A character that has
     * no ASCII form (Chinese, emoji) is kept as it is.
     */
    public static function fold(string $text): string
    {
        $folded = '';
        foreach (mb_str_split($text) as $character) {
            $ascii = Str::ascii($character);
            $folded .= $ascii !== '' ? strtolower($ascii) : mb_strtolower($character);
        }

        return trim((string) preg_replace('/\s+/u', ' ', $folded));
    }

    /**
     * @return array<string, true> card URIs in this book whose text contains $query
     */
    public function urisMatching(int $addressBookId, string $query): array
    {
        $this->refresh($addressBookId);

        $needles = [self::fold($query)];
        $digits = (string) preg_replace('/\D/', '', $query);
        if ($digits !== '' && preg_match(self::PHONE_QUERY, $query) === 1) {
            $needles[] = $digits;
        }

        $uris = $this->db()->table('cards as c')
            ->join('card_search_text as t', 't.card_id', '=', 'c.id')
            ->where('c.addressbookid', $addressBookId)
            ->where(static function ($where) use ($needles): void {
                foreach (array_unique($needles) as $needle) {
                    // `!` is the escape character, so wildcards in a query match themselves.
                    $where->orWhereRaw("t.search_text LIKE ? ESCAPE '!'", ['%'.str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $needle).'%']);
                }
            })
            ->pluck('c.uri');

        $matching = [];
        foreach ($uris as $uri) {
            $matching[(string) $uri] = true;
        }

        return $matching;
    }

    protected function table(): string
    {
        return 'card_search_text';
    }

    protected function column(): string
    {
        return 'search_text';
    }

    protected function valueOf(string $vcard): ?string
    {
        try {
            $card = $this->converter->cardFromVCard($vcard, 'debug');
        } catch (\Throwable) {
            // A blob the guard rejects (too large, not a vCard) is not searchable.
            return null;
        }

        $parts = [$card['name']['full'] ?? null];
        foreach ($card['name']['components'] ?? [] as $component) {
            $parts[] = $component['value'] ?? null;
        }
        foreach ($card['nicknames'] ?? [] as $nickname) {
            $parts[] = $nickname['name'] ?? null;
        }
        foreach ($card['emails'] ?? [] as $email) {
            $parts[] = $email['address'] ?? null;
        }
        foreach ($card['phones'] ?? [] as $phone) {
            $number = $phone['number'] ?? null;
            $parts[] = $number;
            $parts[] = is_string($number) ? preg_replace('/\D/', '', $number) : null;
        }
        foreach ($card['organizations'] ?? [] as $organization) {
            $parts[] = $organization['name'] ?? null;
            foreach ($organization['units'] ?? [] as $unit) {
                $parts[] = $unit['name'] ?? null;
            }
        }

        // One line per field, so a query never matches across two fields.
        $lines = [];
        foreach ($parts as $part) {
            $folded = is_string($part) ? self::fold($part) : '';
            if ($folded !== '') {
                $lines[$folded] = true;
            }
        }
        $text = implode("\n", array_keys($lines));

        return $text === '' ? null : mb_substr($text, 0, self::MAX_LENGTH);
    }
}
