<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Mcp\PublicHostResolver;
use Illuminate\Http\Client\Factory;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Lcobucci\JWT\Signer\Ecdsa\MultibyteStringConverter;

/**
 * A scripted OpenID provider for relying-party tests: keys, signed tokens,
 * discovery, key set and token endpoint behind Http::fake().
 */
trait FakesOidcProvider
{
    protected string $oidcIssuer = 'https://home.example.test';

    protected string $oidcClientId = 'https://host.example.test/client.json';

    /** @var list<Request> */
    protected array $oidcRequests = [];

    /** @var (callable(Request): mixed)|null */
    protected $oidcTokenResponder = null;

    /**
     * @param  list<string>  $ips
     */
    protected function bindDns(array $ips = ['93.184.216.34']): void
    {
        $this->app->instance(PublicHostResolver::class, new class($ips) extends PublicHostResolver
        {
            /** @param list<string> $ips */
            public function __construct(private array $ips) {}

            public function resolve(string $host): array
            {
                return $this->ips;
            }
        });
    }

    /**
     * @return array{private: \OpenSSLAsymmetricKey, kid: string, jwk: array<string, string>, pem: string}
     */
    protected function rsaKey(string $kid = 'rsa-1'): array
    {
        $private = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_RSA, 'private_key_bits' => 2048]);
        $details = openssl_pkey_get_details($private);

        return [
            'private' => $private,
            'kid' => $kid,
            'pem' => $details['key'],
            'jwk' => [
                'kty' => 'RSA', 'use' => 'sig', 'alg' => 'RS256', 'kid' => $kid,
                'n' => $this->b64u($details['rsa']['n']), 'e' => $this->b64u($details['rsa']['e']),
            ],
        ];
    }

    /**
     * @return array{private: \OpenSSLAsymmetricKey, kid: string, jwk: array<string, string>, pem: string}
     */
    protected function ecKey(string $kid = 'ec-1'): array
    {
        $private = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
        $details = openssl_pkey_get_details($private);

        return [
            'private' => $private,
            'kid' => $kid,
            'pem' => $details['key'],
            'jwk' => [
                'kty' => 'EC', 'use' => 'sig', 'alg' => 'ES256', 'kid' => $kid, 'crv' => 'P-256',
                'x' => $this->b64u(str_pad($details['ec']['x'], 32, "\0", STR_PAD_LEFT)),
                'y' => $this->b64u(str_pad($details['ec']['y'], 32, "\0", STR_PAD_LEFT)),
            ],
        ];
    }

    protected function b64u(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    /**
     * Signs with the key's own algorithm unless `$header['alg']` says otherwise
     * (`HS256` signs with `$hmacSecret`, `none` leaves the signature empty).
     *
     * @param  array<string, mixed>  $claims
     * @param  array<string, mixed>  $header
     * @param  array{private: \OpenSSLAsymmetricKey, kid: string}|null  $key
     */
    protected function signedToken(array $claims, ?array $key, array $header = [], string $hmacSecret = ''): string
    {
        $isEc = $key !== null && (openssl_pkey_get_details($key['private'])['type'] ?? null) === OPENSSL_KEYTYPE_EC;
        $header += ['alg' => $isEc ? 'ES256' : 'RS256', 'typ' => 'JWT'];
        if ($key !== null && ! array_key_exists('kid', $header)) {
            $header['kid'] = $key['kid'];
        }
        $header = array_filter($header, static fn ($v): bool => $v !== null);
        $signingInput = $this->b64u(json_encode($header)).'.'.$this->b64u(json_encode($claims));

        $signature = '';
        if ($header['alg'] === 'HS256') {
            $signature = hash_hmac('sha256', $signingInput, $hmacSecret, true);
        } elseif ($header['alg'] !== 'none' && $key !== null) {
            openssl_sign($signingInput, $der, $key['private'], OPENSSL_ALGO_SHA256);
            $signature = $isEc ? (new MultibyteStringConverter)->fromAsn1($der, 64) : $der;
        }

        return $signingInput.'.'.$this->b64u($signature);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    protected function idClaims(string $nonce, array $overrides = []): array
    {
        $claims = [
            'iss' => $this->oidcIssuer,
            'sub' => 'subject-1',
            'aud' => $this->oidcClientId,
            'exp' => time() + 300,
            'iat' => time(),
            'nonce' => $nonce,
            'auth_time' => time(),
            'name' => 'Anna',
            'preferred_username' => 'anna',
        ];
        foreach ($overrides as $name => $value) {
            if ($value === null) {
                unset($claims[$name]);
            } else {
                $claims[$name] = $value;
            }
        }

        return $claims;
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    protected function discoveryDocument(array $overrides = []): array
    {
        $doc = [
            'issuer' => $this->oidcIssuer,
            'authorization_endpoint' => $this->oidcIssuer.'/authorize',
            'token_endpoint' => $this->oidcIssuer.'/token',
            'jwks_uri' => $this->oidcIssuer.'/jwks',
            'authorization_response_iss_parameter_supported' => true,
            'token_endpoint_auth_methods_supported' => ['none', 'client_secret_basic', 'client_secret_post'],
            'code_challenge_methods_supported' => ['S256'],
        ];

        return $overrides + $doc;
    }

    /**
     * Fakes discovery, key set and token endpoint of `$this->oidcIssuer`.
     * `$tokenResponse` gets the token request and returns the JSON body (or a
     * ready Http response).
     *
     * @param  list<array{jwk: array<string, string>}>  $keys
     * @param  array<string, mixed>|null  $discovery
     * @param  (callable(Request): mixed)|null  $tokenResponse
     */
    protected function fakeProvider(array $keys, ?array $discovery = null, ?callable $tokenResponse = null): void
    {
        // Http::fake() stacks stubs and the first match wins; start from a clean factory.
        $this->app->forgetInstance(Factory::class);
        Http::clearResolvedInstance(Factory::class);
        $this->oidcRequests = [];
        $this->oidcTokenResponder = $tokenResponse;
        $discovery ??= $this->discoveryDocument();
        Http::fake([
            $this->oidcIssuer.'/.well-known/openid-configuration' => function (Request $request) use ($discovery) {
                $this->oidcRequests[] = $request;

                return Http::response($discovery, 200, ['Content-Type' => 'application/json']);
            },
            $this->oidcIssuer.'/jwks' => function (Request $request) use ($keys) {
                $this->oidcRequests[] = $request;

                return Http::response(['keys' => array_map(static fn (array $k): array => $k['jwk'], $keys)], 200, ['Content-Type' => 'application/json']);
            },
            $this->oidcIssuer.'/token' => function (Request $request) {
                $this->oidcRequests[] = $request;
                $responder = $this->oidcTokenResponder;
                $body = $responder === null ? ['error' => 'invalid_grant'] : $responder($request);
                if (! is_array($body)) {
                    return $body;
                }

                return Http::response($body, $responder === null ? 400 : 200, ['Content-Type' => 'application/json']);
            },
        ]);
    }

    /**
     * Requests the fake provider received whose URL ends with `$suffix`.
     *
     * @return list<Request>
     */
    protected function oidcRequestsTo(string $suffix): array
    {
        return array_values(array_filter(
            $this->oidcRequests,
            static fn (Request $r): bool => str_ends_with($r->url(), $suffix),
        ));
    }
}
