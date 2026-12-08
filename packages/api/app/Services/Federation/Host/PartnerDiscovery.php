<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

/**
 * Fetches the OIDC discovery document of a workspace address, once, when an admin adds a partner.
 *
 * The default binding is {@see HttpPartnerDiscovery}. Chunk A's hardened fetcher (Epic #2569)
 * replaces it behind this interface without touching {@see PartnerService}.
 */
interface PartnerDiscovery
{
    /**
     * @param  string  $address  A normalized origin from {@see WorkspaceAddress::normalize()}
     * @return array<string, mixed> The decoded JSON object, not yet validated
     *
     * @throws PartnerDiscoveryException
     */
    public function fetch(string $address): array;
}
