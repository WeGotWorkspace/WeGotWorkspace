<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

/**
 * A client of the home identity provider, from a manual registration or from a
 * validated client metadata document. Metadata clients are always public.
 */
final class ProviderClient
{
    /**
     * @param  list<string>  $redirectUris
     * @param  list<string>  $postLogoutRedirectUris
     */
    public function __construct(
        public readonly string $clientId,
        public readonly string $name,
        public readonly string $origin,
        public readonly array $redirectUris,
        public readonly array $postLogoutRedirectUris,
        public readonly ?string $backchannelLogoutUri,
        public readonly bool $fromMetadata,
        public readonly ?string $secretHash = null,
    ) {}

    public function isConfidential(): bool
    {
        return $this->secretHash !== null;
    }

    public function hasRedirectUri(string $uri): bool
    {
        return in_array($uri, $this->redirectUris, true);
    }

    public function key(): string
    {
        return hash('sha256', $this->clientId);
    }
}
