<?php

declare(strict_types=1);

namespace App\Services\Contacts;

/**
 * Repairs a VALUE parameter that holds a list, before Sabre VObject parses the card.
 *
 * Google Contacts (CardDAV and its exports) writes a birthday without a year as
 * `BDAY;VALUE=DATE,X-APPLE-OMIT-YEAR=1604:1604-12-24`: a comma where the next
 * parameter needs a semicolon. VObject reads VALUE as a list and then throws a
 * TypeError in Document::getClassNameForPropertyValue, so the PUT or import ended
 * in a 500. VALUE takes one value (RFC 6350 §5.2), so the first item stays VALUE,
 * an item shaped `NAME=value` becomes its own parameter, and any other item is
 * dropped: `BDAY;VALUE=DATE;X-APPLE-OMIT-YEAR=1604:1604-12-24`.
 *
 * Only the parameter part of a content line (before its first colon) is looked
 * at, and continuation lines are skipped, so property values are never changed.
 */
final class VCardValueParameterRepair
{
    private const PATTERN = '/^(?![ \t])([^:\r\n]*?;VALUE=)([^;:\r\n]*,[^;:\r\n]*)/mi';

    public static function repair(string $vcard): string
    {
        if (stripos($vcard, ';VALUE=') === false) {
            return $vcard;
        }

        $repaired = preg_replace_callback(self::PATTERN, static function (array $match): string {
            $items = array_map('trim', explode(',', $match[2]));
            $value = array_shift($items);
            $out = $match[1].$value;
            foreach ($items as $item) {
                if (preg_match('/^[A-Za-z0-9-]+=/', $item) === 1) {
                    $out .= ';'.$item;
                }
            }

            return $out;
        }, $vcard);

        return is_string($repaired) ? $repaired : $vcard;
    }
}
