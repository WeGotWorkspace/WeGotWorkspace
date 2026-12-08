<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Federation\Host\PartnerDiscovery;
use App\Services\Federation\Host\PartnerDiscoveryException;

/**
 * Serves discovery documents from memory and records every address it was asked for, so a test can
 * prove that a path made no request.
 */
final class FakePartnerDiscovery implements PartnerDiscovery
{
    /** @var list<string> */
    public array $requested = [];

    /** @var array<string, array<string, mixed>|string> A document, or a PartnerDiscoveryException reason */
    private array $answers = [];

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    public static function documentFor(string $address, array $overrides = []): array
    {
        return array_replace([
            'issuer' => $address,
            'authorization_endpoint' => $address.'/oidc/authorize',
            'token_endpoint' => $address.'/oidc/token',
            'jwks_uri' => $address.'/api/v1/.well-known/jwks.json',
            'response_types_supported' => ['code'],
            'code_challenge_methods_supported' => ['S256'],
            'id_token_signing_alg_values_supported' => ['RS256'],
            'backchannel_logout_supported' => true,
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>|string  $answer  A document, or a PartnerDiscoveryException reason
     */
    public function serve(string $address, array|string $answer): self
    {
        $this->answers[$address] = $answer;

        return $this;
    }

    public function fetch(string $address): array
    {
        $this->requested[] = $address;
        $answer = $this->answers[$address] ?? PartnerDiscoveryException::UNREACHABLE;
        if (is_string($answer)) {
            throw new PartnerDiscoveryException($answer);
        }

        return $answer;
    }
}
