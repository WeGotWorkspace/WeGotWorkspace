<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Services\Identity\ReservedUsername;

/**
 * The `gst-` namespace of invited external guests (Epic #2840): the prefix plus 16 random
 * base32 characters, the same shape as `fed-`.
 */
final class GuestUsername
{
    public const PREFIX = 'gst-';

    public static function isGuest(string $username): bool
    {
        return str_starts_with(strtolower(trim($username)), self::PREFIX);
    }

    /** `principals/gst-…`: a guest has no home collections, so provisioners skip it. */
    public static function isGuestPrincipal(string $principalUri): bool
    {
        return str_starts_with(strtolower(trim($principalUri)), 'principals/'.self::PREFIX);
    }

    public static function generate(): string
    {
        return ReservedUsername::generate(self::PREFIX);
    }
}
