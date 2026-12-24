<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationAuthCode;
use App\Models\FederationGrant;

/**
 * Single-use authorization codes: 256 random bits, stored as a hash, 60 s,
 * consumed by one conditional update. Presenting a consumed code again is
 * treated as interception and ends the grant's refresh tokens.
 */
final class AuthorizationCodes
{
    public const TTL_SECONDS = 60;

    public function __construct(private readonly GrantService $grants) {}

    /**
     * @param  list<string>  $scopes
     * @param  list<string>  $amr
     */
    public function issue(
        FederationGrant $grant,
        ProviderClient $client,
        string $redirectUri,
        string $codeChallenge,
        ?string $nonce,
        array $scopes,
        string $sid,
        int $authTime,
        array $amr,
    ): string {
        $code = self::randomToken();
        $row = new FederationAuthCode;
        $row->code_hash = hash('sha256', $code);
        $row->grant_id = $grant->id;
        $row->username = $grant->username;
        $row->client_id = $client->clientId;
        $row->redirect_uri = $redirectUri;
        $row->code_challenge = $codeChallenge;
        $row->nonce = $nonce;
        $row->scope = implode(' ', $scopes);
        $row->sid = $sid;
        $row->auth_time = $authTime;
        $row->amr = implode(' ', $amr);
        $row->expires_at = now()->getTimestamp() + self::TTL_SECONDS;
        $row->save();
        FederationAuthCode::query()->where('expires_at', '<', now()->getTimestamp() - 3600)->delete();

        return $code;
    }

    /**
     * @throws ProviderException
     */
    public function redeem(string $code, ProviderClient $client, string $redirectUri, string $verifier): FederationAuthCode
    {
        $row = FederationAuthCode::query()->find(hash('sha256', $code));
        if (! $row instanceof FederationAuthCode) {
            throw $this->invalidGrant();
        }
        if ($row->client_id !== $client->clientId || ! hash_equals($row->redirect_uri, $redirectUri)) {
            throw $this->invalidGrant();
        }
        if (preg_match('/^[A-Za-z0-9\-._~]{43,128}$/', $verifier) !== 1) {
            throw $this->invalidGrant();
        }
        $computed = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
        if (! hash_equals($row->code_challenge, $computed)) {
            throw $this->invalidGrant();
        }
        if ($row->consumed_at !== null) {
            $this->grants->revokeRefreshTokens($row->grant_id);
            throw $this->invalidGrant();
        }
        if ($row->expires_at < now()->getTimestamp()) {
            throw $this->invalidGrant();
        }
        $consumed = FederationAuthCode::query()->where('code_hash', $row->code_hash)->whereNull('consumed_at')
            ->update(['consumed_at' => now()->getTimestamp()]);
        if ($consumed !== 1) {
            $this->grants->revokeRefreshTokens($row->grant_id);
            throw $this->invalidGrant();
        }

        return $row;
    }

    public static function randomToken(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }

    private function invalidGrant(): ProviderException
    {
        return new ProviderException('invalid_grant', 'The authorization code is invalid, expired or already used.', 400);
    }
}
