<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

/**
 * Scopes per data type (#2930). The read-only set is asked first. When the admin's
 * delegation entry lists only the read-write scope, the token request for the read-only
 * one fails with unauthorized_client and the fallback is tried; the connection test
 * reports which one worked.
 */
final class GoogleScopes
{
    private const BASE = 'https://www.googleapis.com/auth/';

    /**
     * @var array<string, array{readonly: list<string>, fallback: list<string>}>
     */
    private const BY_TYPE = [
        'directory' => [
            'readonly' => ['admin.directory.user.readonly', 'admin.directory.group.readonly'],
            'fallback' => [],
        ],
        'calendar' => ['readonly' => ['calendar.readonly'], 'fallback' => ['calendar']],
        'contacts' => ['readonly' => ['carddav'], 'fallback' => []],
        'people' => ['readonly' => ['contacts.readonly'], 'fallback' => ['contacts']],
        'tasks' => ['readonly' => ['tasks.readonly'], 'fallback' => ['tasks']],
        'keep' => ['readonly' => ['keep.readonly'], 'fallback' => ['keep']],
        'drive' => ['readonly' => ['drive.readonly'], 'fallback' => ['drive']],
    ];

    /**
     * @return list<string>
     */
    public static function types(): array
    {
        return array_keys(self::BY_TYPE);
    }

    /**
     * @return list<list<string>> candidate scope sets, read-only first
     */
    public static function candidates(string $type): array
    {
        $entry = self::BY_TYPE[$type] ?? throw new \InvalidArgumentException("Unknown Google data type {$type}.");
        $sets = [self::full($entry['readonly'])];
        if ($entry['fallback'] !== []) {
            $sets[] = self::full($entry['fallback']);
        }

        return $sets;
    }

    /**
     * Every read-only scope, for the delegation entry the admin pastes.
     *
     * @return list<string>
     */
    public static function readonlyList(): array
    {
        $all = [];
        foreach (self::BY_TYPE as $entry) {
            array_push($all, ...self::full($entry['readonly']));
        }

        return array_values(array_unique($all));
    }

    /**
     * @param  list<string>  $names
     * @return list<string>
     */
    private static function full(array $names): array
    {
        return array_map(static fn (string $n): string => self::BASE.$n, $names);
    }
}
