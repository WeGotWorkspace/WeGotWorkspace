<?php

declare(strict_types=1);

namespace App\Services\Native;

use App\Exceptions\ApiHttpException;
use App\Models\NativeAuthCode;
use App\Services\Auth\RefreshTokenRepository;

/**
 * Single-use authorization codes: 256 random bits, stored as a hash, valid for a minute. A
 * code that comes back a second time was intercepted, so the device it made is signed out.
 */
final class NativeAuthCodes
{
    public const TTL_SECONDS = 60;

    public function __construct(private readonly RefreshTokenRepository $refreshTokens) {}

    public function issue(string $username, int $epoch, NativeAuthorizationRequest $request): string
    {
        $code = self::base64Url(random_bytes(32));
        $now = now()->getTimestamp();
        NativeAuthCode::query()->where('expires_at', '<', $now - 3600)->delete();
        NativeAuthCode::query()->create([
            'code_hash' => hash('sha256', $code),
            'username' => $username,
            'client_id' => NativeClient::ID,
            'redirect_uri' => NativeClient::REDIRECT_URI,
            'code_challenge' => $request->codeChallenge,
            'label' => $request->label,
            'access_token_epoch' => $epoch,
            'expires_at' => $now + self::TTL_SECONDS,
        ]);

        return $code;
    }

    /**
     * Takes the code and ties it to the device that is about to be made.
     *
     * @throws ApiHttpException 400 invalid_grant, the same for every reason
     */
    public function redeem(string $code, string $clientId, string $redirectUri, string $verifier, string $deviceId): NativeAuthCode
    {
        $row = NativeAuthCode::query()->find(hash('sha256', $code));
        if (! $row instanceof NativeAuthCode
            || $row->client_id !== $clientId
            || $row->redirect_uri !== $redirectUri
            || preg_match('/^[A-Za-z0-9\-._~]{43,128}$/D', $verifier) !== 1
            || ! hash_equals($row->code_challenge, self::base64Url(hash('sha256', $verifier, true)))
        ) {
            throw self::refused();
        }
        $now = now()->getTimestamp();
        if ($row->consumed_at === null && $row->expires_at < $now) {
            throw self::refused();
        }
        $taken = NativeAuthCode::query()->where('code_hash', $row->code_hash)->whereNull('consumed_at')
            ->update(['consumed_at' => $now, 'device_id' => $deviceId]);
        if ($taken !== 1) {
            // Marked first: the first exchange may not have made its refresh token yet, and
            // checks the mark once it has ({@see wasReplayed}).
            NativeAuthCode::query()->where('code_hash', $row->code_hash)->update(['replayed_at' => $now]);
            $this->refreshTokens->revokeFamily((string) NativeAuthCode::query()->where('code_hash', $row->code_hash)->value('device_id'));
            throw self::refused();
        }

        return $row;
    }

    /** Whether the code came back after it was taken. */
    public function wasReplayed(NativeAuthCode $code): bool
    {
        return NativeAuthCode::query()->where('code_hash', $code->code_hash)->whereNotNull('replayed_at')->exists();
    }

    private static function base64Url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private static function refused(): ApiHttpException
    {
        return new ApiHttpException(400, 'The code is invalid, expired or already used.', 'invalid_grant');
    }
}
