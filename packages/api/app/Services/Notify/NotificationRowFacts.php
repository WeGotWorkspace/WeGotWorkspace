<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;

/** Small readers for the stored parts of a notification row, shared by the references rewrite. */
final class NotificationRowFacts
{
    public static function usernameOf(string $principalUri): ?string
    {
        if (! str_starts_with($principalUri, 'principals/')) {
            return null;
        }
        $username = strtolower(substr($principalUri, strlen('principals/')));

        return $username === '' || str_contains($username, '/') ? null : $username;
    }

    /** What follows $prefix in $value, when $value starts with it and something follows. */
    public static function after(string $value, string $prefix): ?string
    {
        if (! str_starts_with($value, $prefix)) {
            return null;
        }

        return NotificationRowFacts::nonEmpty(substr($value, strlen($prefix)));
    }

    public static function queryParam(string $url, string $name): ?string
    {
        $query = parse_url($url, PHP_URL_QUERY);
        if (! is_string($query) || $query === '') {
            return null;
        }
        parse_str($query, $params);

        return NotificationRowFacts::nonEmpty($params[$name] ?? null);
    }

    public static function nonEmpty(mixed $value): ?string
    {
        return is_string($value) && trim($value) !== '' ? trim($value) : null;
    }

    /**
     * @return array<string, mixed>
     */
    public static function dataOf(Notification $row): array
    {
        return is_array($row->data) ? $row->data : [];
    }
}
