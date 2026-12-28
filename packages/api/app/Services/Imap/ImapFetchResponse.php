<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * Reads untagged `* n FETCH (...)` lines into item maps, and metadata items
 * into {@see ImapMessageMeta}. Lines without a UID (unsolicited updates
 * from another session) are skipped.
 */
final class ImapFetchResponse
{
    /** Most flags kept per message. */
    private const MAX_FLAGS = 64;

    /**
     * FETCH item maps (`KEY => value`).
     *
     * @param  list<string>  $lines
     * @return list<array<string, mixed>>
     */
    public static function items(array $lines): array
    {
        $out = [];
        foreach ($lines as $line) {
            if (preg_match('/^\* \d+ FETCH /i', $line) !== 1) {
                continue;
            }
            $parsed = ImapResponseParser::parse(substr($line, 2));
            $list = $parsed[2] ?? null;
            if (! is_array($list)) {
                continue;
            }
            $items = [];
            for ($i = 0; $i + 1 < count($list); $i += 2) {
                $key = $list[$i];
                if (! is_string($key)) {
                    continue;
                }
                $items[self::itemKey($key)] = $list[$i + 1];
            }
            $out[] = $items;
        }

        return $out;
    }

    /**
     * The UID item as an int, null when absent or not a UID.
     *
     * @param  array<string, mixed>  $items
     */
    public static function uid(array $items): ?int
    {
        $uid = $items['UID'] ?? null;

        return is_string($uid) && preg_match('/^[1-9]\d{0,9}$/', $uid) === 1 ? (int) $uid : null;
    }

    /**
     * @param  array<string, mixed>  $items
     */
    public static function meta(array $items, bool $withHeaders): ?ImapMessageMeta
    {
        $uid = self::uid($items);
        if ($uid === null) {
            return null;
        }
        $headers = null;
        if ($withHeaders) {
            $block = '';
            foreach ($items as $key => $value) {
                if (str_starts_with($key, 'BODY[HEADER.FIELDS') && is_string($value)) {
                    $block = $value;
                }
            }
            $headers = MailHeaders::parse($block);
        }
        $modSeq = $items['MODSEQ'] ?? null;
        $modSeq = is_array($modSeq) ? ($modSeq[0] ?? null) : null;

        return new ImapMessageMeta(
            uid: $uid,
            flags: self::flags($items['FLAGS'] ?? null),
            internalDate: self::internalDate($items['INTERNALDATE'] ?? null),
            size: isset($items['RFC822.SIZE']) && is_string($items['RFC822.SIZE']) && ctype_digit($items['RFC822.SIZE']) ? (int) $items['RFC822.SIZE'] : null,
            modSeq: is_string($modSeq) && preg_match('/^\d{1,19}$/', $modSeq) === 1 ? (int) $modSeq : null,
            headers: $headers,
        );
    }

    /**
     * @return list<string>
     */
    public static function flags(mixed $value): array
    {
        if (! is_array($value)) {
            return [];
        }
        $flags = [];
        foreach ($value as $flag) {
            if (is_string($flag) && preg_match('/^\\\\?[\x21-\x7e]{1,128}$/', $flag) === 1) {
                $flags[] = $flag;
            }
            if (count($flags) >= self::MAX_FLAGS) {
                break;
            }
        }

        return $flags;
    }

    /** `17-Jul-1996 02:44:25 -0700` (RFC 3501 9, date-time). */
    public static function internalDate(mixed $value): ?\DateTimeImmutable
    {
        if (! is_string($value)) {
            return null;
        }
        $date = \DateTimeImmutable::createFromFormat('!j-M-Y H:i:s O', trim($value));

        return $date === false ? null : $date;
    }

    /** `body.peek[1.2]` and `BODY[1.2]<0>` both become `BODY[1.2]`; other keys upper-case. */
    private static function itemKey(string $key): string
    {
        $upper = strtoupper($key);
        if (preg_match('/^BODY(?:\.PEEK)?(\[[^\]]*\])/', $upper, $match) === 1) {
            return 'BODY'.$match[1];
        }

        return $upper;
    }
}
