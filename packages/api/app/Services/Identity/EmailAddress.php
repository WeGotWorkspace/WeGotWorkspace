<?php

declare(strict_types=1);

namespace App\Services\Identity;

/**
 * The one way an email address is stored on `principals.email` (#2508): trimmed,
 * lowercase, and `null` when empty. Comparison everywhere is on this form.
 */
final class EmailAddress
{
    public static function normalize(mixed $email): ?string
    {
        if (! is_string($email)) {
            return null;
        }

        $normalized = mb_strtolower(trim($email));

        return $normalized === '' ? null : $normalized;
    }
}
