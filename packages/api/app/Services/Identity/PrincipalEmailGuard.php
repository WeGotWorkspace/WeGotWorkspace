<?php

declare(strict_types=1);

namespace App\Services\Identity;

use App\Models\Principal;

/**
 * Refuses an email address that another local account already uses (#2508).
 * The database index is the guarantee; this gives a clear message before it.
 */
final class PrincipalEmailGuard
{
    public const IN_USE_MESSAGE = 'That email address is already in use by another account.';

    /**
     * @param  string|null  $exceptUsername  the account being changed, which may keep its own address
     *
     * @throws \InvalidArgumentException when the address belongs to someone else
     */
    public function assertAvailable(?string $normalizedEmail, ?string $exceptUsername = null): void
    {
        if ($this->isTaken($normalizedEmail, $exceptUsername)) {
            throw new \InvalidArgumentException(self::IN_USE_MESSAGE);
        }
    }

    public function isTaken(?string $normalizedEmail, ?string $exceptUsername = null): bool
    {
        if ($normalizedEmail === null) {
            return false;
        }

        // Rows stored before the normalizer existed may still carry capitals.
        $query = Principal::query()->whereRaw('lower(trim(email)) = ?', [$normalizedEmail]);
        if ($exceptUsername !== null) {
            $query->where('uri', '!=', 'principals/'.$exceptUsername);
        }

        return $query->exists();
    }
}
