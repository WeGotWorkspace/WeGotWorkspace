<?php

declare(strict_types=1);

namespace App\Support\Net;

/**
 * One spelling per host: lower case, no IPv6 brackets, no trailing dot,
 * IDN as punycode. `Example.com.` and `example.com` compare equal.
 */
final class HostNormalizer
{
    public static function normalize(string $host): string
    {
        $host = strtolower(trim($host));
        if (str_starts_with($host, '[') && str_ends_with($host, ']')) {
            return substr($host, 1, -1);
        }
        $host = rtrim($host, '.');
        if ($host === '' || preg_match('/[^\x00-\x7f]/', $host) !== 1) {
            return $host;
        }
        if (! function_exists('idn_to_ascii')) {
            return $host;
        }
        $ascii = idn_to_ascii($host, IDNA_NONTRANSITIONAL_TO_ASCII, INTL_IDNA_VARIANT_UTS46);

        return is_string($ascii) && $ascii !== '' ? strtolower($ascii) : $host;
    }
}
