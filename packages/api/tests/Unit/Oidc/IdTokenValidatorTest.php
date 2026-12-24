<?php

declare(strict_types=1);

namespace Tests\Unit\Oidc;

use App\Services\Oidc\IdTokenValidator;
use App\Services\Oidc\OidcException;
use App\Services\Oidc\OidcJwk;
use App\Services\Oidc\OidcKeyResolver;
use App\Services\Oidc\OidcProviderMetadata;
use Tests\Support\FakesOidcProvider;
use Tests\TestCase;

/**
 * T4 and T5: a forged token, or one meant for someone else, signs nobody in.
 */
final class IdTokenValidatorTest extends TestCase
{
    use FakesOidcProvider;

    private const NONCE = 'flow-nonce';

    /** @var array{private: \OpenSSLAsymmetricKey, kid: string, jwk: array<string, string>, pem: string} */
    private array $rsa;

    /** @var array{private: \OpenSSLAsymmetricKey, kid: string, jwk: array<string, string>, pem: string} */
    private array $ec;

    protected function setUp(): void
    {
        parent::setUp();
        $this->rsa = $this->rsaKey('rsa-1');
        $this->ec = $this->ecKey('ec-1');
    }

    private function validate(string $jwt, ?int $maxAge = null, string $nonce = self::NONCE): array
    {
        $keys = [];
        foreach ([$this->rsa, $this->ec] as $key) {
            $keys[$key['kid']] = OidcJwk::parse($key['jwk']);
        }
        $resolver = new class($keys) implements OidcKeyResolver
        {
            /** @param array<string, array{kid: string, type: string, pem: string}|null> $keys */
            public function __construct(private array $keys) {}

            public function keyFor(OidcProviderMetadata $metadata, string $kid): ?array
            {
                return $this->keys[$kid] ?? null;
            }
        };
        $metadata = new OidcProviderMetadata($this->oidcIssuer, $this->oidcIssuer.'/a', $this->oidcIssuer.'/t', $this->oidcIssuer.'/k', true, null, null);

        return (new IdTokenValidator($resolver))->validate($jwt, $metadata, $this->oidcClientId, $nonce, $maxAge);
    }

    private function assertRefused(string $reason, string $jwt, ?int $maxAge = null, string $nonce = self::NONCE): void
    {
        try {
            $this->validate($jwt, $maxAge, $nonce);
            $this->fail('Expected a refusal with reason '.$reason);
        } catch (OidcException $e) {
            $this->assertSame($reason, $e->reason);
        }
    }

    public function test_valid_tokens_pass_with_rs256_and_es256(): void
    {
        $this->assertSame('subject-1', $this->validate($this->signedToken($this->idClaims(self::NONCE), $this->rsa))['sub']);
        $this->assertSame('subject-1', $this->validate($this->signedToken($this->idClaims(self::NONCE), $this->ec))['sub']);
    }

    public function test_every_invalid_token_is_refused(): void
    {
        $claims = fn (array $o = []): array => $this->idClaims(self::NONCE, $o);
        $rsa = fn (array $c, array $h = []): string => $this->signedToken($c, $this->rsa, $h);

        // Algorithm confusion (T4)
        $this->assertRefused(OidcException::ALGORITHM, $this->signedToken($claims(), $this->rsa, ['alg' => 'none']));
        $this->assertRefused(OidcException::ALGORITHM, $this->signedToken($claims(), null, ['alg' => 'HS256', 'kid' => 'rsa-1'], $this->rsa['pem']));
        $this->assertRefused(OidcException::ALGORITHM, $rsa($claims(), ['alg' => 'RS512']));
        $this->assertRefused(OidcException::ALGORITHM, $rsa($claims(), ['alg' => 'ES384']));
        $this->assertRefused(OidcException::KEY_TYPE, $rsa($claims(), ['kid' => 'ec-1']));
        $this->assertRefused(OidcException::KEY_TYPE, $this->signedToken($claims(), $this->ec, ['alg' => 'RS256']));
        $this->assertRefused(OidcException::KEY_TYPE, $this->signedToken($claims(), $this->rsa, ['alg' => 'ES256']));
        $this->assertRefused(OidcException::NO_KID, $rsa($claims(), ['kid' => null]));
        $this->assertRefused(OidcException::UNKNOWN_KID, $rsa($claims(), ['kid' => 'other']));

        // Signature
        $good = $rsa($claims());
        [$h, $p, $s] = explode('.', $good);
        $tampered = $h.'.'.$this->b64u(json_encode($claims(['sub' => 'someone-else']))).'.'.$s;
        $this->assertRefused(OidcException::BAD_SIGNATURE, $tampered);
        $stranger = $this->rsaKey('rsa-1');
        $this->assertRefused(OidcException::BAD_SIGNATURE, $this->signedToken($claims(), $stranger));

        // Issuer, audience, authorized party (T5)
        $this->assertRefused(OidcException::BAD_ISSUER, $rsa($claims(['iss' => 'https://evil.example.test'])));
        $this->assertRefused(OidcException::BAD_ISSUER, $rsa($claims(['iss' => $this->oidcIssuer.'/'])));
        $this->assertRefused(OidcException::BAD_ISSUER, $rsa($claims(['iss' => null])));
        $this->assertRefused(OidcException::BAD_AUDIENCE, $rsa($claims(['aud' => 'https://other.example.test/client.json'])));
        $this->assertRefused(OidcException::BAD_AUDIENCE, $rsa($claims(['aud' => null])));
        $this->assertRefused(OidcException::BAD_AUDIENCE, $rsa($claims(['aud' => [$this->oidcClientId, 'https://other.example.test/c']])));
        $this->assertRefused(OidcException::BAD_AUDIENCE, $rsa($claims(['aud' => [$this->oidcClientId, 'https://other.example.test/c'], 'azp' => 'https://other.example.test/c'])));
        $this->assertRefused(OidcException::BAD_AUDIENCE, $rsa($claims(['azp' => 'https://other.example.test/c'])));

        // Times (T5)
        $this->assertRefused(OidcException::EXPIRED, $rsa($claims(['exp' => time() - 61])));
        $this->assertRefused(OidcException::EXPIRED, $rsa($claims(['exp' => null])));
        $this->assertRefused(OidcException::NOT_YET_VALID, $rsa($claims(['iat' => time() + 120])));
        $this->assertRefused(OidcException::NOT_YET_VALID, $rsa($claims(['iat' => null])));
        $this->assertRefused(OidcException::NOT_YET_VALID, $rsa($claims(['nbf' => time() + 120])));

        // Nonce, subject
        $this->assertRefused(OidcException::BAD_NONCE, $rsa($claims(['nonce' => 'another-flow'])));
        $this->assertRefused(OidcException::BAD_NONCE, $rsa($claims(['nonce' => null])));
        $this->assertRefused(OidcException::NO_SUBJECT, $rsa($claims(['sub' => null])));
        $this->assertRefused(OidcException::NO_SUBJECT, $rsa($claims(['sub' => ''])));
        $this->assertRefused(OidcException::NO_SUBJECT, $rsa($claims(['sub' => str_repeat('a', 256)])));
        $this->assertRefused(OidcException::NO_SUBJECT, $rsa($claims(['sub' => 42])));

        // max_age
        $this->assertRefused(OidcException::AUTH_TOO_OLD, $rsa($claims(['auth_time' => time() - 3600])), 300);
        $this->assertRefused(OidcException::AUTH_TOO_OLD, $rsa($claims(['auth_time' => null])), 300);

        // Shape and size
        $this->assertRefused(OidcException::TOKEN_MALFORMED, 'only.two');
        $this->assertRefused(OidcException::TOKEN_MALFORMED, 'not-a-jwt');
        $this->assertRefused(OidcException::TOKEN_TOO_LARGE, $rsa($claims(['pad' => str_repeat('x', 17000)])));
    }

    public function test_leeway_and_max_age_edges_are_accepted(): void
    {
        $edge = $this->signedToken($this->idClaims(self::NONCE, [
            'exp' => time() - 30,
            'iat' => time() + 30,
            'nbf' => time() + 30,
        ]), $this->rsa);
        $this->assertSame('subject-1', $this->validate($edge)['sub']);

        $recent = $this->signedToken($this->idClaims(self::NONCE, ['auth_time' => time() - 200]), $this->rsa);
        $this->assertSame('subject-1', $this->validate($recent, 300)['sub']);

        $several = $this->signedToken($this->idClaims(self::NONCE, [
            'aud' => [$this->oidcClientId, 'https://other.example.test/c'],
            'azp' => $this->oidcClientId,
        ]), $this->rsa);
        $this->assertSame('subject-1', $this->validate($several)['sub']);
    }
}
