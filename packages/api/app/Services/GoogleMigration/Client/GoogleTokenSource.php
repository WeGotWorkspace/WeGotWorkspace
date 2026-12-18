<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

use Illuminate\Support\Facades\Http;

/**
 * Access tokens for one person in the domain under domain-wide delegation (#2930).
 * Cached per (person, scope set) in process memory and APCu only: never in the database
 * or a log line.
 */
final class GoogleTokenSource
{
    public const TOKEN_URL = 'https://oauth2.googleapis.com/token';

    /**
     * @var array<string, array{token: string, exp: int}>
     */
    private array $memory = [];

    public function __construct(private readonly GoogleServiceAccountKey $key) {}

    public function clientId(): string
    {
        return $this->key->clientId;
    }

    /**
     * @param  list<string>  $scopes
     */
    public function token(string $subject, array $scopes): string
    {
        $id = 'wgw-gmig-tok:'.hash('sha256', $this->key->clientId.'|'.$subject.'|'.implode(' ', $scopes));
        $now = time();
        $hit = $this->memory[$id] ?? self::apcuGet($id);
        if ($hit !== null && $hit['exp'] > $now + 60) {
            return $hit['token'];
        }

        $assertion = $this->assertion($subject, $scopes, $now);
        $response = Http::asForm()->timeout(30)->post(self::TOKEN_URL, [
            'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            'assertion' => $assertion,
        ]);
        $body = $response->json();
        if (! $response->successful() || ! is_array($body) || ! is_string($body['access_token'] ?? null)) {
            $code = is_array($body) && is_string($body['error'] ?? null) ? $body['error'] : 'http_'.$response->status();
            $description = is_array($body) && is_string($body['error_description'] ?? null) ? $body['error_description'] : '';
            throw new GoogleAuthException($code, "Google refused a token for {$subject}: {$code} {$description}");
        }

        $entry = ['token' => $body['access_token'], 'exp' => $now + (int) ($body['expires_in'] ?? 3600)];
        $this->memory[$id] = $entry;
        if (function_exists('apcu_store') && (bool) ini_get('apc.enabled')) {
            apcu_store($id, $entry, max(60, $entry['exp'] - $now - 60));
        }

        return $entry['token'];
    }

    /**
     * @param  list<string>  $scopes
     */
    private function assertion(string $subject, array $scopes, int $now): string
    {
        $b64 = static fn (string $s): string => rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
        $head = $b64(json_encode(['alg' => 'RS256', 'typ' => 'JWT', 'kid' => $this->key->privateKeyId], JSON_THROW_ON_ERROR));
        $claims = $b64(json_encode([
            'iss' => $this->key->clientEmail,
            'sub' => $subject,
            'scope' => implode(' ', $scopes),
            'aud' => self::TOKEN_URL,
            'iat' => $now,
            'exp' => $now + 3600,
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));

        return $head.'.'.$claims.'.'.$this->key->sign($head.'.'.$claims);
    }

    /**
     * @return array{token: string, exp: int}|null
     */
    private static function apcuGet(string $id): ?array
    {
        if (! function_exists('apcu_fetch') || ! (bool) ini_get('apc.enabled')) {
            return null;
        }
        $value = apcu_fetch($id, $ok);

        return $ok && is_array($value) && is_string($value['token'] ?? null) && is_int($value['exp'] ?? null) ? $value : null;
    }
}
