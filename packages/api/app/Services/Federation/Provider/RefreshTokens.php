<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationGrant;
use App\Models\FederationRefreshToken;

/**
 * Rotating, hashed refresh tokens tied to a grant. One chain per grant.
 *
 * The previous token stays valid until the newest one is first presented
 * (a lost response can be retried). Presenting an older one, or the previous
 * one after the newest was presented, ends the whole grant. A retry replaces
 * the newest token that was never presented; that one is dead from then on.
 */
final class RefreshTokens
{
    public const TTL_SECONDS = 2592000;

    private const KEEP_ROWS = 20;

    public function __construct(private readonly GrantService $grants) {}

    /** A new offline sign-in starts a fresh chain; the old chain dies. */
    public function startChain(FederationGrant $grant): string
    {
        $this->grants->revokeRefreshTokens($grant->id);
        $max = (int) FederationRefreshToken::query()->where('grant_id', $grant->id)->max('seq');

        return $this->insert($grant->id, $max + 1);
    }

    /**
     * @return array{grant: FederationGrant, refresh_token: string}
     *
     * @throws ProviderException
     */
    public function rotate(string $token, ProviderClient $client): array
    {
        if (strlen($token) > 128 || $token === '') {
            throw $this->invalidGrant();
        }
        $hash = hash('sha256', $token);
        $reuseOf = null;
        $result = FederationRefreshToken::query()->getConnection()->transaction(function () use ($hash, $client, &$reuseOf): ?array {
            $row = FederationRefreshToken::query()->where('token_hash', $hash)->lockForUpdate()->first();
            if (! $row instanceof FederationRefreshToken || $row->revoked_at !== null || $row->expires_at < now()->getTimestamp()) {
                return null;
            }
            $grant = FederationGrant::query()->where('id', $row->grant_id)->lockForUpdate()->first();
            if (! $grant instanceof FederationGrant || $grant->revoked_at !== null || $grant->client_id !== $client->clientId) {
                return null;
            }
            if ($row->superseded_at !== null) {
                // A token that a retry replaced is dead: two holders alternating
                // on one chain end up here.
                $reuseOf = $grant;

                return null;
            }
            $latest = FederationRefreshToken::query()->where('grant_id', $grant->id)->orderByDesc('seq')->first();
            if (! $latest instanceof FederationRefreshToken) {
                return null;
            }
            $isLatest = $row->seq === $latest->seq;
            $isRetryOfPrevious = $row->seq === $latest->seq - 1 && $latest->presented_at === null;
            if (! $isLatest && ! $isRetryOfPrevious) {
                $reuseOf = $grant;

                return null;
            }
            if ($isLatest) {
                FederationRefreshToken::query()->where('token_hash', $hash)->whereNull('presented_at')
                    ->update(['presented_at' => now()->getTimestamp()]);
            }
            if (! $isLatest) {
                FederationRefreshToken::query()->where('token_hash', $latest->token_hash)
                    ->update(['superseded_at' => now()->getTimestamp()]);
            }
            $next = $this->insert($grant->id, $latest->seq + 1);
            FederationRefreshToken::query()->where('grant_id', $grant->id)
                ->where('seq', '<', $latest->seq + 1 - self::KEEP_ROWS)->delete();

            return ['grant' => $grant, 'refresh_token' => $next];
        });

        if ($result === null) {
            if ($reuseOf instanceof FederationGrant) {
                $this->grants->revoke($reuseOf);
            }
            throw $this->invalidGrant();
        }

        return $result;
    }

    private function insert(string $grantId, int $seq): string
    {
        $token = 'wgwrt_'.AuthorizationCodes::randomToken();
        $row = new FederationRefreshToken;
        $row->token_hash = hash('sha256', $token);
        $row->grant_id = $grantId;
        $row->seq = $seq;
        $row->expires_at = now()->getTimestamp() + self::TTL_SECONDS;
        $row->save();

        return $token;
    }

    private function invalidGrant(): ProviderException
    {
        return new ProviderException('invalid_grant', 'The refresh token is invalid, expired or revoked.', 400);
    }
}
