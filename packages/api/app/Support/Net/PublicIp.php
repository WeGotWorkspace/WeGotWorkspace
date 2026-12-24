<?php

declare(strict_types=1);

namespace App\Support\Net;

final class PublicIp
{
    /**
     * IPv6 ranges that embed or tunnel an IPv4 address, or are deprecated
     * local scopes. PHP's range flags let some of these through, and the
     * IPv4 address inside could be private, so none of them counts as public.
     *
     * @var list<array{0: string, 1: int}> [prefix address, prefix length]
     */
    private const NON_PUBLIC_V6 = [
        ['::', 96],                // IPv4-compatible (deprecated), plus :: and ::1
        ['::ffff:0:0:0', 96],      // IPv4-translated (SIIT)
        ['64:ff9b::', 96],         // NAT64 well-known prefix
        ['64:ff9b:1::', 48],       // NAT64 local-use prefix
        ['2001::', 32],            // Teredo
        ['2002::', 16],            // 6to4
        ['fec0::', 10],            // site-local (deprecated)
    ];

    public static function isPublic(string $ip): bool
    {
        $ip = trim($ip, '[]');
        $binary = @inet_pton($ip);
        if (! is_string($binary)) {
            return false;
        }

        if (strlen($binary) === 16) {
            // IPv4-mapped (::ffff:a.b.c.d): judge the IPv4 address inside.
            if (str_starts_with($binary, str_repeat("\0", 10)."\xff\xff")) {
                $ipv4 = inet_ntop(substr($binary, 12));

                return is_string($ipv4) && self::isPublic($ipv4);
            }
            foreach (self::NON_PUBLIC_V6 as [$prefix, $length]) {
                if (self::inPrefix($binary, $prefix, $length)) {
                    return false;
                }
            }
        }

        return filter_var($ip, FILTER_VALIDATE_IP, self::publicRangeFlags()) !== false;
    }

    private static function inPrefix(string $binary, string $prefix, int $length): bool
    {
        $network = (string) inet_pton($prefix);
        $bytes = intdiv($length, 8);
        if (strncmp($binary, $network, $bytes) !== 0) {
            return false;
        }
        $bits = $length % 8;
        if ($bits === 0) {
            return true;
        }
        $mask = (0xFF << (8 - $bits)) & 0xFF;

        return (ord($binary[$bytes]) & $mask) === (ord($network[$bytes]) & $mask);
    }

    /**
     * Kept behind an int return type: on PHP < 8.5 FILTER_FLAG_GLOBAL_RANGE shares its value
     * with 8.5's FILTER_THROW_ON_FAILURE, which makes PHPStan think filter_var never returns false.
     */
    private static function publicRangeFlags(): int
    {
        return FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE | FILTER_FLAG_GLOBAL_RANGE;
    }
}
