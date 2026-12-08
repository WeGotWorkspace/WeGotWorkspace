<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use Illuminate\Container\Attributes\Singleton;
use InvalidArgumentException;

/**
 * Purpose name to handler. A singleton: handlers register once at boot.
 */
#[Singleton]
final class OidcPurposeRegistry
{
    /** @var array<string, OidcPurposeHandler> */
    private array $handlers = [];

    public function register(OidcPurposeHandler $handler): void
    {
        $purpose = $handler->purpose();
        if ($purpose === '' || strlen($purpose) > 32) {
            throw new InvalidArgumentException('An OIDC purpose is 1 to 32 characters.');
        }
        $this->handlers[$purpose] = $handler;
    }

    public function for(string $purpose): ?OidcPurposeHandler
    {
        return $this->handlers[$purpose] ?? null;
    }
}
