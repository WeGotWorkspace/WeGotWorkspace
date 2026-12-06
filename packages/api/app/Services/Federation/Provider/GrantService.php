<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationGrant;
use App\Models\FederationRefreshToken;
use Illuminate\Support\Str;

/**
 * A grant is one person's consent for one client: user, host origin,
 * client id, first used, last used, revoked_at. A revoked grant refuses new
 * code exchanges and every refresh; a fresh consent creates a new row.
 */
final class GrantService
{
    public function findActive(string $username, ProviderClient $client): ?FederationGrant
    {
        return FederationGrant::query()
            ->where('username', $username)
            ->where('client_hash', $client->key())
            ->whereNull('revoked_at')
            ->orderByDesc('created_at')
            ->first();
    }

    /**
     * @param  list<string>  $scopes
     */
    public function covers(FederationGrant $grant, array $scopes): bool
    {
        $stored = is_string($grant->scopes) ? json_decode($grant->scopes, true) : null;

        return is_array($stored) && array_diff($scopes, $stored) === [];
    }

    /**
     * @param  list<string>  $scopes
     */
    public function addScopes(FederationGrant $grant, array $scopes): void
    {
        $stored = is_string($grant->scopes) ? json_decode($grant->scopes, true) : [];
        $union = array_values(array_unique(array_merge(is_array($stored) ? $stored : [], $scopes)));
        $grant->forceFill(['scopes' => json_encode($union, JSON_THROW_ON_ERROR)])->save();
    }

    public function create(string $username, ProviderClient $client): FederationGrant
    {
        $grant = new FederationGrant;
        $grant->id = (string) Str::ulid();
        $grant->username = $username;
        $grant->client_hash = $client->key();
        $grant->client_id = $client->clientId;
        $grant->host_origin = $client->origin;
        $grant->client_name = $client->name;
        $grant->created_at = now()->toDateTimeString();
        $grant->save();

        return $grant;
    }

    /** Names and origin follow the latest metadata the person agreed to see. */
    public function refreshLabels(FederationGrant $grant, ProviderClient $client): void
    {
        if ($grant->client_name !== $client->name || $grant->host_origin !== $client->origin) {
            $grant->forceFill(['client_name' => $client->name, 'host_origin' => $client->origin])->save();
        }
    }

    /**
     * @param  list<string>  $amr
     */
    public function recordUse(FederationGrant $grant, string $sid, int $authTime, array $amr): void
    {
        $grant->forceFill([
            'last_sid' => $sid,
            'last_auth_time' => $authTime,
            'last_amr' => json_encode($amr, JSON_THROW_ON_ERROR),
            'first_used_at' => $grant->first_used_at ?? now(),
            'last_used_at' => now(),
        ])->save();
    }

    public function revoke(FederationGrant $grant): void
    {
        FederationGrant::query()->where('id', $grant->id)->whereNull('revoked_at')->update(['revoked_at' => now()]);
        $this->revokeRefreshTokens($grant->id);
    }

    public function revokeRefreshTokens(string $grantId): void
    {
        FederationRefreshToken::query()->where('grant_id', $grantId)->whereNull('revoked_at')
            ->update(['revoked_at' => now()->getTimestamp()]);
    }

    /** Every grant of one client, for a deleted client registration. */
    public function revokeAllForClient(string $clientId): void
    {
        $ids = FederationGrant::query()->where('client_hash', hash('sha256', $clientId))
            ->whereNull('revoked_at')->pluck('id');
        foreach ($ids as $id) {
            FederationGrant::query()->where('id', $id)->update(['revoked_at' => now()]);
            $this->revokeRefreshTokens((string) $id);
        }
    }

    public function isActive(FederationGrant $grant): bool
    {
        return FederationGrant::query()->where('id', $grant->id)->whereNull('revoked_at')->exists();
    }
}
