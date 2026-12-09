<?php

declare(strict_types=1);

namespace App\Services\Oidc;

/**
 * What the flow remembers about itself, for the handler.
 */
final class OidcFlowContext
{
    /**
     * @param  array<string, mixed>  $data  The context the handler passed to {@see OidcRelyingParty::begin()}.
     */
    public function __construct(
        public readonly string $purpose,
        public readonly string $issuer,
        public readonly string $clientId,
        public readonly string $clientAuth,
        public readonly array $data,
    ) {}
}
