<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/** Address and host name helpers for mail discovery. */
final class MailDomain
{
    /** @return array{0: string, 1: string} local part and lower-case domain */
    public static function split(string $email): array
    {
        $at = strrpos($email, '@');
        if ($at === false) {
            return [$email, ''];
        }

        return [substr($email, 0, $at), strtolower(substr($email, $at + 1))];
    }

    /** A DNS name with at least one dot: no IP literal, no port, no wildcard. */
    public static function isHostName(string $host): bool
    {
        return strlen($host) <= 253
            && filter_var($host, FILTER_VALIDATE_IP) === false
            && preg_match('/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/', $host) === 1;
    }

    /**
     * The domain a host belongs to: its last two labels, or three under a short
     * second level such as `co.uk` (`mx1.mail.example.co.uk` gives `example.co.uk`).
     */
    public static function parentOf(string $host): string
    {
        $labels = explode('.', strtolower(rtrim($host, '.')));
        $count = count($labels);
        if ($count <= 2) {
            return implode('.', $labels);
        }
        $short = strlen($labels[$count - 1]) === 2 && strlen($labels[$count - 2]) <= 3;

        return implode('.', array_slice($labels, $short && $count > 3 ? -3 : -2));
    }
}
