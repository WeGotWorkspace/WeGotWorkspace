<?php

declare(strict_types=1);

namespace App\Services\Oidc;

/**
 * The parts of a provider's discovery document the layer uses, already
 * checked: the issuer is the approved one and every endpoint is on its origin.
 */
final class OidcProviderMetadata
{
    /**
     * @param  list<string>|null  $tokenAuthMethods  Null when the provider did not say.
     * @param  list<string>|null  $codeChallengeMethods  Null when the provider did not say.
     */
    public function __construct(
        public readonly string $issuer,
        public readonly string $authorizationEndpoint,
        public readonly string $tokenEndpoint,
        public readonly string $jwksUri,
        public readonly bool $issParameterSupported,
        public readonly ?array $tokenAuthMethods,
        public readonly ?array $codeChallengeMethods,
    ) {}

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'issuer' => $this->issuer,
            'authorization_endpoint' => $this->authorizationEndpoint,
            'token_endpoint' => $this->tokenEndpoint,
            'jwks_uri' => $this->jwksUri,
            'authorization_response_iss_parameter_supported' => $this->issParameterSupported,
            'token_endpoint_auth_methods_supported' => $this->tokenAuthMethods,
            'code_challenge_methods_supported' => $this->codeChallengeMethods,
        ];
    }

    /**
     * @param  array<string, mixed>  $data  Output of {@see toArray()}.
     */
    public static function fromArray(array $data): self
    {
        return new self(
            (string) $data['issuer'],
            (string) $data['authorization_endpoint'],
            (string) $data['token_endpoint'],
            (string) $data['jwks_uri'],
            ($data['authorization_response_iss_parameter_supported'] ?? false) === true,
            self::stringList($data['token_endpoint_auth_methods_supported'] ?? null),
            self::stringList($data['code_challenge_methods_supported'] ?? null),
        );
    }

    /**
     * @return list<string>|null
     */
    public static function stringList(mixed $value): ?array
    {
        if (! is_array($value)) {
            return null;
        }

        return array_values(array_filter($value, is_string(...)));
    }
}
