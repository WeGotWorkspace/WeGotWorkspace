<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\Principal;
use App\Models\User;
use App\Services\Identity\EmailAddress;

/**
 * Turns what a person typed at sign-in (a username or an email address) into the
 * account's username (#2508). Email is only a lookup alias: the username stays the
 * identity, so everything after this call keys on it.
 *
 * An identifier with "@" is an email lookup, anything else a username lookup;
 * usernames never contain "@", so the two cannot collide. No match and an
 * ambiguous match (several accounts sharing the address) both return null, which
 * callers treat like a wrong password. A disabled account still resolves: the
 * password checks refuse it, exactly as for a typed username.
 *
 * A person from another workspace (`users.origin = federated`, Epic #2569) never resolves:
 * there is no local password to try, so typing their generated username or any address is
 * "no such user", the same answer a wrong password gets. An invited guest (`origin = guest`,
 * Epic #2840) is treated the same: guests sign in with an email link only, so neither DAV Basic
 * nor the password sign-in ever finds them.
 */
final class LoginIdentifierResolver
{
    public function resolveUser(string $identifier): ?User
    {
        $identifier = trim($identifier);
        if ($identifier === '') {
            return null;
        }

        if (! str_contains($identifier, '@')) {
            return $this->localOnly(User::query()->where('username', strtolower($identifier))->first());
        }

        $email = EmailAddress::normalize($identifier);
        if ($email === null) {
            return null;
        }

        // limit 2: one extra row is enough to see an ambiguous address. Never first().
        $uris = Principal::query()
            ->where('email', $email)
            ->where('uri', 'like', 'principals/%')
            ->where('uri', 'not like', 'principals/groups/%')
            ->limit(2)
            ->pluck('uri');
        if ($uris->count() !== 1) {
            return null;
        }

        $username = substr((string) $uris->first(), strlen('principals/'));
        if ($username === '' || str_contains($username, '/')) {
            return null;
        }

        return $this->localOnly(User::query()->where('username', $username)->first());
    }

    private function localOnly(?User $user): ?User
    {
        return $user !== null && $user->hasLocalCredentials() ? $user : null;
    }

    /**
     * @return non-empty-string|null
     */
    public function resolveUsername(string $identifier): ?string
    {
        $username = (string) $this->resolveUser($identifier)?->username;

        return $username === '' ? null : $username;
    }
}
