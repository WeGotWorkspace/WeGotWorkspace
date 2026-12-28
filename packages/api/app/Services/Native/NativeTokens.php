<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Exceptions\ApiHttpException;
use App\Services\Auth\AuthTokenService;
use App\Services\Auth\RefreshTokenRepository;
use Illuminate\Support\Str;

/**
 * Tokens of a native client. The refresh token travels in the body here and nowhere else,
 * and only a token that belongs to a device is accepted.
 *
 * @phpstan-type Tokens array{access_token: string, refresh_token: string, token_type: string, expires_in: int, refresh_expires_in: int, role: 'guest'|'user'|'admin', username: string}
 */
final class NativeTokens
{
    public function __construct(
        private readonly NativeAuthCodes $codes,
        private readonly NativeDeviceSessions $devices,
        private readonly AuthTokenService $authTokens,
        private readonly RefreshTokenRepository $refreshTokens,
    ) {}

    /**
     * @return array<string, mixed>
     *
     * @throws ApiHttpException
     */
    public function exchange(string $code, string $clientId, string $redirectUri, string $verifier): array
    {
        $deviceId = (string) Str::ulid();
        $row = $this->codes->redeem($code, $clientId, $redirectUri, $verifier, $deviceId);
        // Before the tokens: a token without its device would pass for one of a browser.
        $this->devices->register($deviceId, $row->username, $row->client_id, $row->label);
        try {
            $tokens = $this->authTokens->issueForDevice($row->username, $deviceId, $row->access_token_epoch);
        } catch (ApiHttpException $e) {
            throw self::orRefused($e);
        }
        // A replay that overlapped this exchange revoked a family that had no token yet.
        if ($this->codes->wasReplayed($row)) {
            $this->refreshTokens->revokeFamily($deviceId);
            throw self::refused();
        }

        return $this->body($tokens, $deviceId, $row->label);
    }

    /**
     * @return array<string, mixed>
     *
     * @throws ApiHttpException
     */
    public function refresh(string $refreshToken): array
    {
        $device = $this->devices->deviceOf($refreshToken);
        if ($device === null) {
            throw self::refused();
        }
        try {
            $tokens = $this->authTokens->refreshForDevice($refreshToken);
        } catch (ApiHttpException $e) {
            throw self::orRefused($e);
        }
        $this->devices->used($device);

        return $this->body($tokens, $device->id, $device->label);
    }

    /** Signs out the device that holds this token. Says nothing about a token it does not know. */
    public function revoke(string $refreshToken): void
    {
        if ($this->devices->deviceOf($refreshToken) !== null) {
            $this->refreshTokens->revoke($refreshToken);
        }
    }

    /**
     * @param  Tokens  $tokens
     * @return array<string, mixed>
     */
    private function body(array $tokens, string $deviceId, string $label): array
    {
        return [
            'access_token' => $tokens['access_token'],
            'token_type' => $tokens['token_type'],
            'expires_in' => $tokens['expires_in'],
            'refresh_token' => $tokens['refresh_token'],
            'refreshExpiresIn' => $tokens['refresh_expires_in'],
            // Old name, kept one release (#3139); #3146 removes it.
            'refresh_expires_in' => $tokens['refresh_expires_in'],
            'username' => $tokens['username'],
            'device' => ['id' => $deviceId, 'label' => $label],
        ];
    }

    private static function orRefused(ApiHttpException $e): ApiHttpException
    {
        return $e->getStatusCode() === 401 ? self::refused() : $e;
    }

    private static function refused(): ApiHttpException
    {
        return new ApiHttpException(400, 'This device is signed out. Sign in again.', 'invalid_grant');
    }
}
