<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\User;
use Illuminate\Support\Str;

/**
 * `sub = base64url(HMAC-SHA256(federation_secret, federation_uid | client_id))`.
 *
 * `users.federation_uid` is a random ULID created on first use, so a recycled
 * username never inherits a subject, and two hosts cannot correlate a person.
 * The secret is its own setting, not derived from APP_KEY.
 */
final class PairwiseSubject
{
    public function __construct(private readonly ProviderSettings $settings) {}

    /**
     * @return non-empty-string
     */
    public function for(string $username, string $clientId): string
    {
        $uid = $this->federationUid($username);
        $mac = hash_hmac('sha256', $uid.'|'.$clientId, $this->settings->secret(), true);

        return rtrim(strtr(base64_encode($mac), '+/', '-_'), '=') ?: 'x';
    }

    public function federationUid(string $username): string
    {
        $user = User::query()->where('username', $username)->first();
        if (! $user instanceof User) {
            throw new ProviderException('invalid_grant', 'The account does not exist.', 400);
        }
        if (is_string($user->federation_uid) && $user->federation_uid !== '') {
            return $user->federation_uid;
        }
        // Conditional update: a concurrent first use keeps the winner's value.
        User::query()->where('username', $username)->whereNull('federation_uid')
            ->update(['federation_uid' => (string) Str::ulid()]);
        $uid = User::query()->where('username', $username)->value('federation_uid');
        if (! is_string($uid) || $uid === '') {
            throw new ProviderException('server_error', 'The account has no federation id.', 500);
        }

        return $uid;
    }
}
