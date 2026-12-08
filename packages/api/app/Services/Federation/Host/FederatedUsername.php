<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Models\User;

/**
 * The `fed-` namespace of local usernames (Epic #2569). The host gives every person who signs in
 * from another workspace one `users` row named `fed-` plus 16 random base32 characters. The
 * username rule `[a-z0-9_-]` fits that name, and every place that creates a name by hand
 * refuses the prefix, so a federated row can never be an admin-created account or collide with one.
 */
final class FederatedUsername
{
    public const PREFIX = 'fed-';

    /** The rule every username follows, at the home as at the host. */
    public const RULE = '/^[a-z0-9][a-z0-9_-]{1,62}$/';

    private const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

    private const RANDOM_CHARS = 16;

    /** True for a name in the reserved namespace, whatever its case or padding. */
    public static function isReserved(string $username): bool
    {
        return str_starts_with(strtolower(trim($username)), self::PREFIX);
    }

    /** True when a home's `preferred_username` (already lower-cased) is a name the rule allows. */
    public static function followsRule(string $username): bool
    {
        return preg_match(self::RULE, $username) === 1;
    }

    /** A fresh name nobody has. 16 chars of 5 random bits each (80 bits), so a clash is not expected; the loop is for certainty. */
    public static function generate(): string
    {
        do {
            $name = self::PREFIX;
            for ($i = 0; $i < self::RANDOM_CHARS; $i++) {
                $name .= self::ALPHABET[random_int(0, 31)];
            }
        } while (User::query()->where('username', $name)->exists());

        return $name;
    }
}
