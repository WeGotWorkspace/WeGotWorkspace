<?php

declare(strict_types=1);

namespace App\Http\Support;

use App\Exceptions\ApiHttpException;

/**
 * The cursor of a list that is still paged by position (#3141). Clients treat
 * it as opaque: they send back the nextCursor they got. What it holds is the
 * server's business, so a list can move to keyset paging without a client
 * noticing.
 */
final class OffsetCursor
{
    private const PREFIX = 'o';

    public static function encode(int $offset): string
    {
        return rtrim(strtr(base64_encode(self::PREFIX.':'.max(0, $offset)), '+/', '-_'), '=');
    }

    /**
     * The position a cursor stands for; 0 without one.
     *
     * @throws ApiHttpException 400 when the value is not a cursor from this list
     */
    public static function decode(mixed $cursor): int
    {
        if ($cursor === null || $cursor === '') {
            return 0;
        }
        $raw = is_string($cursor) ? base64_decode(strtr($cursor, '-_', '+/'), true) : false;
        if (! is_string($raw) || preg_match('/^'.self::PREFIX.':(0|[1-9][0-9]{0,8})$/', $raw, $match) !== 1) {
            throw new ApiHttpException(400, 'cursor is not a cursor from this list.', 'bad_request');
        }

        return (int) $match[1];
    }
}
