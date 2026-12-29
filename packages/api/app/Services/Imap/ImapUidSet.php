<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * UID sets (RFC 3501 9, `sequence-set`): built from UIDs, checked before
 * they go into a command, and expanded from server response codes with a
 * cap, so a hostile `1:4294967295` cannot allocate a huge list.
 */
final class ImapUidSet
{
    /** Most UIDs one expanded set may hold. */
    public const MAX_EXPANDED = 100_000;

    private const SET_PATTERN = '/^(?:[1-9]\d{0,9}|\*)(?::(?:[1-9]\d{0,9}|\*))?(?:,(?:[1-9]\d{0,9}|\*)(?::(?:[1-9]\d{0,9}|\*))?)*$/';

    /**
     * Ascending ranges, e.g. `[1, 2, 3, 7]` gives `1:3,7`.
     *
     * @param  list<int>  $uids
     */
    public static function fromUids(array $uids): string
    {
        $uids = array_values(array_unique($uids));
        sort($uids);
        if ($uids === [] || $uids[0] < 1 || $uids[count($uids) - 1] > 4_294_967_295) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'A UID set needs UIDs from 1 to 4294967295.');
        }
        $parts = [];
        $start = $previous = $uids[0];
        foreach (array_slice($uids, 1) as $uid) {
            if ($uid === $previous + 1) {
                $previous = $uid;

                continue;
            }
            $parts[] = $start === $previous ? (string) $start : $start.':'.$previous;
            $start = $previous = $uid;
        }
        $parts[] = $start === $previous ? (string) $start : $start.':'.$previous;

        return implode(',', $parts);
    }

    /** $set when it is a valid sequence set (`*` allowed), else an exception. */
    public static function check(string $set): string
    {
        if (strlen($set) > ImapConnection::MAX_LINE_BYTES / 2 || preg_match(self::SET_PATTERN, $set) !== 1) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'Invalid UID set.');
        }

        return $set;
    }

    /**
     * UIDs of a set without `*`, in the order the server gave them (COPYUID
     * pairs source and destination by position). Null when the set is not
     * valid or holds more than $max UIDs.
     *
     * @return list<int>|null
     */
    public static function expand(string $set, int $max = self::MAX_EXPANDED): ?array
    {
        if (str_contains($set, '*') || strlen($set) > ImapConnection::MAX_LINE_BYTES / 2 || preg_match(self::SET_PATTERN, $set) !== 1) {
            return null;
        }
        $uids = [];
        foreach (explode(',', $set) as $part) {
            [$from, $to] = str_contains($part, ':') ? array_map('intval', explode(':', $part, 2)) : [(int) $part, (int) $part];
            $count = abs($to - $from) + 1;
            if (count($uids) + $count > $max) {
                return null;
            }
            $step = $from <= $to ? 1 : -1;
            for ($uid = $from; ; $uid += $step) {
                $uids[] = $uid;
                if ($uid === $to) {
                    break;
                }
            }
        }

        return $uids;
    }
}
