<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use Illuminate\Support\Facades\Crypt;
use Throwable;

/**
 * The capability that carries a validated authorization request from the
 * authorize step to the consent decision: encrypted, 10 minutes, bound to the
 * username that signed in. Only a browser that was sent here after signing in
 * holds one, so it also stops a forged consent POST.
 */
final class ConsentRequestToken
{
    public const TTL_SECONDS = 600;

    /**
     * @param  list<string>  $amr
     */
    public function issue(AuthorizationParams $params, string $username, string $sid, int $authTime, array $amr): string
    {
        return Crypt::encryptString(json_encode([
            'u' => $username,
            'sid' => $sid,
            'at' => $authTime,
            'amr' => $amr,
            'exp' => now()->getTimestamp() + self::TTL_SECONDS,
            'p' => $params->toArray(),
        ], JSON_THROW_ON_ERROR));
    }

    /**
     * @return array{username: string, sid: string, auth_time: int, amr: list<string>, p: array<string, mixed>}|null
     */
    public function read(string $token, string $username): ?array
    {
        if ($token === '' || strlen($token) > 8192) {
            return null;
        }
        try {
            $payload = json_decode(Crypt::decryptString($token), true, 8, JSON_THROW_ON_ERROR);
        } catch (Throwable) {
            return null;
        }
        if (! is_array($payload) || (int) ($payload['exp'] ?? 0) < now()->getTimestamp() || ($payload['u'] ?? null) !== $username) {
            return null;
        }
        $p = $payload['p'] ?? null;
        $amr = $payload['amr'] ?? null;
        if (! is_array($p) || ! is_array($amr) || ! is_string($payload['sid'] ?? null) || ! is_int($payload['at'] ?? null)) {
            return null;
        }

        return [
            'username' => $username,
            'sid' => $payload['sid'],
            'auth_time' => $payload['at'],
            'amr' => array_values(array_filter($amr, 'is_string')),
            'p' => $p,
        ];
    }
}
