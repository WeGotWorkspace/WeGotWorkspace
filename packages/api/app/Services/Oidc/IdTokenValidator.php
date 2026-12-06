<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use DateTimeInterface;
use Lcobucci\JWT\Encoding\JoseEncoder;
use Lcobucci\JWT\Signer;
use Lcobucci\JWT\Signer\Ecdsa\Sha256 as Es256;
use Lcobucci\JWT\Signer\Key\InMemory;
use Lcobucci\JWT\Signer\Rsa\Sha256 as Rs256;
use Lcobucci\JWT\Token\Parser;
use Lcobucci\JWT\UnencryptedToken;
use Throwable;

/**
 * Checks an id-token against what the flow asked for. Everything is a
 * refusal unless it passes:
 *
 * - at most 16 KiB, three parts
 * - `alg` is `RS256` or `ES256`, never `none`, never HMAC, and matches the
 *   type of the key that the issuer published under the token's `kid`
 * - `kid` is present and names a published key (an unknown one may cause a
 *   capped refetch, see {@see OidcKeySet})
 * - signature verifies
 * - `iss` equals the approved issuer exactly
 * - `aud` contains our `client_id`; with several audiences `azp` must equal it
 * - `exp`, `iat`, `nbf` hold with 60 seconds of leeway
 * - `nonce` equals the flow's
 * - `sub` is a non-empty string of at most 255 bytes
 * - when the flow asked for `max_age`, `auth_time` is present and recent enough
 */
final class IdTokenValidator
{
    public const MAX_BYTES = 16384;

    public const LEEWAY_SECONDS = 60;

    public const SUBJECT_MAX_BYTES = 255;

    public function __construct(private readonly OidcKeyResolver $keys) {}

    /**
     * @return array<string, mixed> The verified claims; dates are Unix timestamps.
     *
     * @throws OidcException
     */
    public function validate(
        string $jwt,
        OidcProviderMetadata $metadata,
        string $clientId,
        string $nonce,
        ?int $maxAge = null,
    ): array {
        if ($jwt === '' || strlen($jwt) > self::MAX_BYTES) {
            throw new OidcException(OidcException::TOKEN_TOO_LARGE);
        }
        $alg = $this->declaredAlgorithm($jwt);
        $token = $this->parse($jwt);

        $kid = $token->headers()->get('kid');
        if (! is_string($kid) || $kid === '') {
            throw new OidcException(OidcException::NO_KID);
        }
        $key = $this->keys->keyFor($metadata, $kid);
        if ($key === null) {
            throw new OidcException(OidcException::UNKNOWN_KID);
        }
        $expectedType = $alg === 'ES256' ? OidcJwk::TYPE_EC : OidcJwk::TYPE_RSA;
        if ($key['type'] !== $expectedType) {
            throw new OidcException(OidcException::KEY_TYPE);
        }
        $signer = $alg === 'ES256' ? new Es256 : new Rs256;
        $this->assertSignature($signer, $token, $key['pem']);

        return $this->checkedClaims($token, $metadata, $clientId, $nonce, $maxAge);
    }

    /**
     * @throws OidcException
     */
    private function declaredAlgorithm(string $jwt): string
    {
        $parts = explode('.', $jwt);
        if (count($parts) !== 3) {
            throw new OidcException(OidcException::TOKEN_MALFORMED);
        }
        $header = json_decode((string) base64_decode(strtr($parts[0], '-_', '+/'), false), true);
        $alg = is_array($header) ? ($header['alg'] ?? null) : null;
        if (! is_string($alg) || ! in_array($alg, ['RS256', 'ES256'], true)) {
            throw new OidcException(OidcException::ALGORITHM);
        }

        return $alg;
    }

    /**
     * @throws OidcException
     */
    private function parse(string $jwt): UnencryptedToken
    {
        if ($jwt === '') {
            throw new OidcException(OidcException::TOKEN_MALFORMED);
        }
        try {
            $token = (new Parser(new JoseEncoder))->parse($jwt);
        } catch (Throwable $e) {
            throw new OidcException(OidcException::TOKEN_MALFORMED, $e);
        }
        if (! $token instanceof UnencryptedToken) {
            throw new OidcException(OidcException::TOKEN_MALFORMED);
        }

        return $token;
    }

    /**
     * @throws OidcException
     */
    private function assertSignature(Signer $signer, UnencryptedToken $token, string $pem): void
    {
        try {
            if ($pem === '') {
                throw new OidcException(OidcException::BAD_SIGNATURE);
            }
            $valid = $signer->verify($token->signature()->hash(), $token->payload(), InMemory::plainText($pem));
        } catch (Throwable $e) {
            throw new OidcException(OidcException::BAD_SIGNATURE, $e);
        }
        if (! $valid) {
            throw new OidcException(OidcException::BAD_SIGNATURE);
        }
    }

    /**
     * @return array<string, mixed>
     *
     * @throws OidcException
     */
    private function checkedClaims(
        UnencryptedToken $token,
        OidcProviderMetadata $metadata,
        string $clientId,
        string $nonce,
        ?int $maxAge,
    ): array {
        $claims = $token->claims()->all();
        foreach (['exp', 'iat', 'nbf', 'auth_time'] as $name) {
            if (isset($claims[$name])) {
                $claims[$name] = $claims[$name] instanceof DateTimeInterface
                    ? $claims[$name]->getTimestamp()
                    : $claims[$name];
            }
        }

        if (($claims['iss'] ?? null) !== $metadata->issuer) {
            throw new OidcException(OidcException::BAD_ISSUER);
        }
        $audience = $claims['aud'] ?? null;
        $audiences = is_string($audience) ? [$audience] : (is_array($audience) ? array_values($audience) : []);
        if (! in_array($clientId, $audiences, true)) {
            throw new OidcException(OidcException::BAD_AUDIENCE);
        }
        $azp = $claims['azp'] ?? null;
        if (($azp !== null && $azp !== $clientId) || (count($audiences) > 1 && $azp !== $clientId)) {
            throw new OidcException(OidcException::BAD_AUDIENCE);
        }

        $now = now()->getTimestamp();
        $exp = $claims['exp'] ?? null;
        if (! is_int($exp) || $now >= $exp + self::LEEWAY_SECONDS) {
            throw new OidcException(OidcException::EXPIRED);
        }
        $iat = $claims['iat'] ?? null;
        if (! is_int($iat) || $iat > $now + self::LEEWAY_SECONDS) {
            throw new OidcException(OidcException::NOT_YET_VALID);
        }
        if (isset($claims['nbf']) && (! is_int($claims['nbf']) || $claims['nbf'] > $now + self::LEEWAY_SECONDS)) {
            throw new OidcException(OidcException::NOT_YET_VALID);
        }

        $tokenNonce = $claims['nonce'] ?? null;
        if (! is_string($tokenNonce) || ! hash_equals($nonce, $tokenNonce)) {
            throw new OidcException(OidcException::BAD_NONCE);
        }
        $sub = $claims['sub'] ?? null;
        if (! is_string($sub) || $sub === '' || strlen($sub) > self::SUBJECT_MAX_BYTES) {
            throw new OidcException(OidcException::NO_SUBJECT);
        }
        if ($maxAge !== null) {
            $authTime = $claims['auth_time'] ?? null;
            if (! is_int($authTime) || $now - $authTime > $maxAge + self::LEEWAY_SECONDS) {
                throw new OidcException(OidcException::AUTH_TOO_OLD);
            }
        }

        return $claims;
    }
}
