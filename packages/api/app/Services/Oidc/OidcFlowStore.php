<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Models\OidcFlow;
use Illuminate\Support\Facades\Crypt;

/**
 * Database-backed flows. The flow id (256 random bits) exists only in the
 * browser cookie; the row keeps its SHA-256. A flow lives 10 minutes and is
 * consumed by one conditional update, so the second callback with the same
 * cookie, however fast, finds nothing.
 */
final class OidcFlowStore
{
    public const LIFETIME_SECONDS = 600;

    public const FLOW_ID_PATTERN = '/^[A-Za-z0-9_-]{43}$/';

    /**
     * @param  array<string, mixed>  $context  Purpose context; kept encrypted, handed back on the callback.
     * @return array{flowId: string, flow: OidcFlow, codeChallenge: string}
     */
    public function begin(
        string $purpose,
        string $issuer,
        OidcClient $client,
        string $redirectUri,
        array $context,
        ?int $maxAge,
    ): array {
        OidcFlow::query()->where('expires_at', '<', now()->subDay())->delete();

        $flowId = self::token();
        $verifier = self::token();
        $flow = OidcFlow::query()->create([
            'flow_hash' => hash('sha256', $flowId),
            'purpose' => $purpose,
            'issuer' => $issuer,
            'client_id' => $client->clientId,
            'redirect_uri' => $redirectUri,
            'client_auth' => $client->authMethod,
            'state' => self::token(),
            'nonce' => self::token(),
            'code_verifier' => Crypt::encryptString($verifier),
            'context' => Crypt::encryptString(json_encode($context, JSON_THROW_ON_ERROR)),
            'max_age' => $maxAge,
            'created_at' => now(),
            'expires_at' => now()->addSeconds(self::LIFETIME_SECONDS),
        ]);

        return [
            'flowId' => $flowId,
            'flow' => $flow,
            'codeChallenge' => rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '='),
        ];
    }

    /**
     * The flow behind an id, whatever its state. Callers check
     * {@see isUsable()}; this lets a handler still be told which flow failed.
     */
    public function find(string $flowId): ?OidcFlow
    {
        if (preg_match(self::FLOW_ID_PATTERN, $flowId) !== 1) {
            return null;
        }

        return OidcFlow::query()->where('flow_hash', hash('sha256', $flowId))->first();
    }

    public function isUsable(OidcFlow $flow): bool
    {
        return $flow->consumed_at === null && $flow->expires_at->isFuture();
    }

    /**
     * Marks the flow used and returns it, or null when the id is unknown,
     * expired or already used. Only one of two concurrent calls gets the row.
     */
    public function consume(string $flowId): ?OidcFlow
    {
        if (preg_match(self::FLOW_ID_PATTERN, $flowId) !== 1) {
            return null;
        }
        $hash = hash('sha256', $flowId);
        $claimed = OidcFlow::query()
            ->where('flow_hash', $hash)
            ->whereNull('consumed_at')
            ->where('expires_at', '>', now())
            ->update(['consumed_at' => now()]);
        if ($claimed !== 1) {
            return null;
        }

        return OidcFlow::query()->where('flow_hash', $hash)->first();
    }

    public function verifier(OidcFlow $flow): string
    {
        return Crypt::decryptString($flow->code_verifier);
    }

    /**
     * @return array<string, mixed>
     */
    public function context(OidcFlow $flow): array
    {
        $decoded = json_decode(Crypt::decryptString($flow->context), true);

        return is_array($decoded) ? $decoded : [];
    }

    private static function token(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }
}
