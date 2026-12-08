<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

/**
 * Builds vCard 3.0 text with every property value made safe: invalid UTF-8
 * and control characters are removed, line breaks are escaped, and lines are
 * folded at 75 octets without splitting a character. One value can never
 * break a card, whatever the source holds.
 */
final class VCardTextWriter
{
    /** Removes invalid UTF-8 and control characters (tab and newline stay), unifies line breaks. */
    public static function clean(string $value): string
    {
        $value = mb_scrub($value, 'UTF-8');
        $value = str_replace(["\r\n", "\r", "\u{2028}", "\u{2029}", "\x0B", "\x0C", "\u{0085}"], "\n", $value);

        return (string) preg_replace('/[\x00-\x08\x0E-\x1F\x7F]/u', '', $value);
    }

    /** Full TEXT escaping (RFC 6350 3.4 / RFC 2426): for names, notes, labels, address parts. */
    public static function text(?string $value): string
    {
        return str_replace(['\\', ';', ',', "\n"], ['\\\\', '\;', '\\,', '\\n'], self::clean((string) $value));
    }

    /** For EMAIL / TEL / URL / IMPP values: no comma or semicolon escaping, but never a raw line break. */
    public static function lite(?string $value): string
    {
        return str_replace(['\\', "\n"], ['\\\\', '\\n'], trim(self::clean((string) $value)));
    }

    /** A parameter value or property group token: letters, digits and dashes only. */
    public static function token(?string $value, string $fallback = 'other'): string
    {
        $token = trim((string) preg_replace('/[^A-Za-z0-9-]+/', '-', self::clean((string) $value)), '-');

        return $token === '' ? $fallback : $token;
    }

    /** One logical line, unfolded. */
    public static function line(string $name, string $value, string $params = '', ?string $group = null): string
    {
        return ($group !== null ? $group.'.' : '').$name.($params !== '' ? ';'.$params : '').':'.$value;
    }

    /** Folds at 75 octets on a character boundary, CRLF + one space. */
    public static function fold(string $line): string
    {
        if (strlen($line) <= 75) {
            return $line;
        }
        $out = [];
        $rest = $line;
        $limit = 75;
        while (strlen($rest) > $limit) {
            $cut = $limit;
            while ($cut > 0 && (ord($rest[$cut]) & 0xC0) === 0x80) {
                $cut--;
            }
            $out[] = substr($rest, 0, $cut);
            $rest = ' '.substr($rest, $cut);
            $limit = 75;
        }
        $out[] = $rest;

        return implode("\r\n", $out);
    }

    /**
     * @param  list<string>  $lines  unfolded logical lines
     */
    public static function card(array $lines): string
    {
        return implode("\r\n", array_map(self::fold(...), $lines))."\r\n";
    }
}
