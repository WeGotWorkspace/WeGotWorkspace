<?php

declare(strict_types=1);

namespace App\Services\Contacts\Conversion;

use App\Services\Contacts\CardUid;
use App\Services\VObject\ICalendarUid;

/**
 * Split multi-vCard files and classify group cards for ordered import.
 */
final class ContactCardVcfImportSupport
{
    /**
     * Split a vCard file into complete cards. Prelude, orphan END:VCARD,
     * empty/stub tails, and a truncated last card are omitted so leftover
     * text is never treated as a failed import block.
     *
     * @return list<string>
     */
    public static function splitVcards(string $input): array
    {
        $normalized = preg_replace("/^\xEF\xBB\xBF/", '', str_replace(["\r\n", "\r"], "\n", $input));
        if (! is_string($normalized) || $normalized === '') {
            return [];
        }

        $blocks = [];
        $current = null;
        foreach (explode("\n", $normalized) as $line) {
            if ($current === null) {
                if (preg_match('/^BEGIN:VCARD\s*$/i', $line) === 1) {
                    $current = [$line];
                }

                continue;
            }
            $current[] = $line;
            if (preg_match('/^END:VCARD\s*$/i', $line) === 1) {
                if (self::isImportableVcardBlock($current)) {
                    $blocks[] = implode("\n", $current);
                }
                $current = null;
            }
        }

        return $blocks;
    }

    /**
     * @param  list<string>  $lines
     */
    private static function isImportableVcardBlock(array $lines): bool
    {
        if (count($lines) < 2) {
            return false;
        }

        $interior = [];
        foreach (array_slice($lines, 1, -1) as $line) {
            $trimmed = trim((string) $line);
            if ($trimmed !== '') {
                $interior[] = $trimmed;
            }
        }
        if ($interior === []) {
            return false;
        }
        foreach ($interior as $line) {
            if (preg_match('/^(VERSION|PRODID)[:;]/i', $line) !== 1) {
                return true;
            }
        }

        return false;
    }

    /**
     * UID for a card that arrived without one (#2388, slice 7): a hash of the
     * card text with PRODID and REV left out and line endings normalised, so the
     * same contact from a later export maps to the same UID and a re-import
     * finds the card it already made. Tools rewrite PRODID and REV on every
     * export; the rest of the text is what identifies the contact.
     */
    public static function seedUid(string $vcardText): string
    {
        $normalized = str_replace(["\r\n", "\r"], "\n", $vcardText);
        $normalized = preg_replace("/^\xEF\xBB\xBF/", '', $normalized) ?? $normalized;
        // Folded continuation lines belong to the property above them.
        $normalized = preg_replace('/\n[ \t]/', '', $normalized) ?? $normalized;
        $lines = [];
        foreach (explode("\n", $normalized) as $line) {
            $line = rtrim($line);
            if ($line === '' || preg_match('/^(PRODID|REV)[:;]/i', $line) === 1) {
                continue;
            }
            $lines[] = $line;
        }

        return ICalendarUid::fromSeed('vcard-import-v1:'.implode("\n", $lines));
    }

    /**
     * The converted card of an import block, with the seeded UID when the block
     * has none. The converter seeds a missing UID from the whole text, PRODID
     * and REV included, which changes with every export; the import seeds
     * without them ({@see seedUid()}).
     *
     * @param  array<string, mixed>  $card  the converter's card for `$vcardText`
     * @return array<string, mixed>
     */
    public static function withSeededUid(array $card, string $vcardText): array
    {
        if (CardUid::rawFromCardData($vcardText) === null) {
            $card['uid'] = self::seedUid($vcardText);
        }

        return $card;
    }

    /**
     * @param  array<string, mixed>  $card
     */
    public static function isGroupCard(array $card): bool
    {
        if (($card['kind'] ?? null) === 'group') {
            return true;
        }

        $members = $card['members'] ?? null;
        if (! is_array($members)) {
            return false;
        }

        foreach ($members as $enabled) {
            if ($enabled === true) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<string, mixed>  $card
     * @return array<string, mixed>
     */
    public static function createPayload(array $card, string $addressBookUri): array
    {
        unset($card['id'], $card['etag'], $card['memberCardIds']);
        $card['addressBookIds'] = [$addressBookUri => true];

        return $card;
    }
}
