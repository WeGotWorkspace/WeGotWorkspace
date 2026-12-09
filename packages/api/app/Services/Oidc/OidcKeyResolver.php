<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use Illuminate\Container\Attributes\Bind;

/**
 * Finds the published signing key for a `kid` at one issuer.
 */
#[Bind(OidcKeySet::class)]
interface OidcKeyResolver
{
    /**
     * @return array{kid: string, type: string, pem: string}|null Null when the issuer publishes no such key.
     *
     * @throws OidcException
     */
    public function keyFor(OidcProviderMetadata $metadata, string $kid): ?array;
}
