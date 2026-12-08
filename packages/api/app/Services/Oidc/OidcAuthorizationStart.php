<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use Symfony\Component\HttpFoundation\Cookie;

/**
 * Where to send the browser, and the cookie that must go with that response.
 */
final class OidcAuthorizationStart
{
    public function __construct(
        public readonly string $url,
        public readonly Cookie $cookie,
    ) {}
}
