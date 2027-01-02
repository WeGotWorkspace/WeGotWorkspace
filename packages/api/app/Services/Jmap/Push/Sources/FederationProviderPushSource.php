<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\Federation\FederationProviderType;

/** FederationProvider (#3232): see {@see FederationPushSource}. */
final class FederationProviderPushSource extends FederationPushSource
{
    public function __construct(FederationProviderType $type, AdminDirectoryStates $states)
    {
        parent::__construct($type, $states);
    }

    public function name(): string
    {
        return 'federationprovider';
    }

    public function types(): array
    {
        return ['FederationProvider'];
    }

    public function stateSource(): string
    {
        return 'a digest of the provider switch, its allowed origins and the issuer';
    }

    public function note(): string
    {
        return 'the federation provider settings (admin only); the client reads them again';
    }
}
