<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\Federation\FederationPartnerType;

/** FederationPartner (#3232): see {@see FederationPushSource}. */
final class FederationPartnerPushSource extends FederationPushSource
{
    public function __construct(FederationPartnerType $type, AdminDirectoryStates $states)
    {
        parent::__construct($type, $states);
    }

    public function name(): string
    {
        return 'federationpartners';
    }

    public function types(): array
    {
        return ['FederationPartner'];
    }

    public function stateSource(): string
    {
        return 'a digest of the trusted workspaces';
    }

    public function note(): string
    {
        return 'the trusted workspaces (admin only); the client reads the list again';
    }
}
