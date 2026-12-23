<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

/** IMAP flags ↔ JMAP keywords (RFC 8621 §4.1.1). Keywords are stored lower-case. */
final class MailKeywords
{
    private const SYSTEM = [
        '\\seen' => '$seen',
        '\\flagged' => '$flagged',
        '\\answered' => '$answered',
        '\\draft' => '$draft',
    ];

    private const MAX_KEYWORDS = 64;

    /**
     * @param  list<string>  $flags
     * @return list<string>
     */
    public static function fromFlags(array $flags): array
    {
        $keywords = [];
        foreach ($flags as $flag) {
            $lower = strtolower($flag);
            if (isset(self::SYSTEM[$lower])) {
                $keywords[self::SYSTEM[$lower]] = true;
            } elseif (! str_starts_with($lower, '\\') && preg_match('/^[\x21-\x7e]{1,128}$/', $lower) === 1
                && strpbrk($lower, '(){]%*"\\') === false) {
                $keywords[$lower] = true;
            }
            if (count($keywords) >= self::MAX_KEYWORDS) {
                break;
            }
        }
        $list = array_keys($keywords);
        sort($list);

        return $list;
    }

    /** The IMAP flag for one JMAP keyword, null when IMAP cannot hold it. */
    public static function toFlag(string $keyword): ?string
    {
        $lower = strtolower($keyword);
        $system = array_search($lower, self::SYSTEM, true);
        if (is_string($system)) {
            return '\\'.ucfirst(substr($system, 1));
        }
        if (preg_match('/^[\x21-\x7e]{1,128}$/', $keyword) !== 1 || strpbrk($keyword, '(){]%*"\\') !== false) {
            return null;
        }

        return $keyword;
    }

    /** @return list<string> */
    public static function decode(?string $json): array
    {
        $list = $json !== null ? json_decode($json, true) : [];

        return is_array($list) ? array_values(array_filter($list, 'is_string')) : [];
    }

    /** @return array<string, true> */
    public static function toJmap(?string $json): array
    {
        $out = [];
        foreach (self::decode($json) as $keyword) {
            $out[$keyword] = true;
        }

        return $out;
    }
}
