<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use Illuminate\Http\Request;

/**
 * When and how the web session was signed in, for the id-token's `auth_time`
 * and `amr`. Written by the web sign-in (`POST /oauth/session`) after the
 * session is regenerated. A session without a record (signed in before this
 * existed) is never used for an id-token: the person signs in again.
 */
final class WebSignInRecord
{
    private const TIME = 'wgw_auth_time';

    private const AMR = 'wgw_auth_amr';

    private const EPOCH = 'wgw_auth_epoch';

    /**
     * @param  list<string>  $amr
     * @param  int  $epoch  users.access_token_epoch the person was checked under
     */
    public static function record(Request $request, array $amr, int $epoch): void
    {
        $request->session()->put(self::TIME, now()->getTimestamp());
        $request->session()->put(self::AMR, $amr);
        $request->session()->put(self::EPOCH, $epoch);
    }

    /**
     * @return array{auth_time: int, amr: list<string>}|null
     */
    public static function read(Request $request): ?array
    {
        $time = $request->session()->get(self::TIME);
        $amr = $request->session()->get(self::AMR);
        if (! is_int($time) || ! is_array($amr)) {
            return null;
        }

        return ['auth_time' => $time, 'amr' => array_values(array_filter($amr, 'is_string'))];
    }

    /** The epoch of the sign-in: a higher one on the user means a sign-out everywhere came after it. */
    public static function epoch(Request $request): ?int
    {
        $epoch = $request->session()->get(self::EPOCH);

        return is_int($epoch) ? $epoch : null;
    }

    public static function clear(Request $request): void
    {
        $request->session()->forget([self::TIME, self::AMR, self::EPOCH]);
    }
}
