<?php

declare(strict_types=1);

namespace App\Services\Identity;

use App\Models\User;
use App\Services\Federation\Host\FederatedUsername;
use App\Services\Guest\GuestUsername;

/**
 * Usernames nobody types: `fed-` for people from another workspace (Epic #2569) and `gst-` for
 * invited external guests (Epic #2840). Each is the prefix plus 16 random base32 characters.
 * Every place that creates a name by hand (admin create, the installer wizard, the install env)
 * asks {@see isReserved()}, so a generated row can never be an admin-created account or collide
 * with one.
 */
final class ReservedUsername
{
    /** @var list<string> */
    public const PREFIXES = [FederatedUsername::PREFIX, GuestUsername::PREFIX];

    private const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

    private const RANDOM_CHARS = 16;

    /** True for a name in a reserved namespace, whatever its case or padding. */
    public static function isReserved(string $username): bool
    {
        $name = strtolower(trim($username));
        foreach (self::PREFIXES as $prefix) {
            if (str_starts_with($name, $prefix)) {
                return true;
            }
        }

        return false;
    }

    /** The refusal every hand-made name gets for a reserved prefix. */
    public static function refusal(): string
    {
        return 'Usernames starting with "'.implode('" or "', self::PREFIXES).'" are reserved.';
    }

    /** A fresh name nobody has. 16 chars of 5 random bits each (80 bits), so a clash is not expected; the loop is for certainty. */
    public static function generate(string $prefix): string
    {
        do {
            $name = $prefix;
            for ($i = 0; $i < self::RANDOM_CHARS; $i++) {
                $name .= self::ALPHABET[random_int(0, 31)];
            }
        } while (User::query()->where('username', $name)->exists());

        return $name;
    }
}
