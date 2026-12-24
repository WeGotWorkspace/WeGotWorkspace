<?php

declare(strict_types=1);

namespace App\Services\Oidc;

/**
 * How this workspace identifies itself at one provider. The secret is not
 * part of it: it is never stored in a flow, and the purpose handler hands it
 * over at the moment the code is redeemed.
 */
final class OidcClient
{
    public const AUTH_NONE = 'none';

    public const AUTH_BASIC = 'client_secret_basic';

    public const AUTH_POST = 'client_secret_post';

    public const AUTH_METHODS = [self::AUTH_NONE, self::AUTH_BASIC, self::AUTH_POST];

    public function __construct(
        public readonly string $clientId,
        public readonly string $authMethod = self::AUTH_NONE,
    ) {}
}
