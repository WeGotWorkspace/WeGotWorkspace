<?php

declare(strict_types=1);

namespace App\Services\Oidc;

/**
 * The outcome the layer hands to a purpose handler: an id-token whose
 * signature, issuer, audience, nonce and times were all checked against this
 * flow.
 */
final class OidcVerifiedSignIn
{
    /**
     * @param  array<string, mixed>  $claims  Verified id-token claims; `exp`, `iat`, `nbf`, `auth_time` are Unix timestamps.
     */
    public function __construct(
        public readonly OidcFlowContext $flow,
        public readonly array $claims,
        public readonly ?string $refreshToken,
    ) {}

    public function subject(): string
    {
        return (string) $this->claims['sub'];
    }
}
