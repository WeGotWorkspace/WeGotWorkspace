<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminStates;
use App\Services\Jmap\Admin\Federation\FederationIdentityType;

/** FederationIdentity (#3232): see {@see AdminPushSource}. */
final class FederationIdentityPushSource extends AdminPushSource
{
    public function __construct(FederationIdentityType $type, AdminStates $states)
    {
        parent::__construct($type, $states);
    }

    public function name(): string
    {
        return 'federationidentities';
    }

    public function types(): array
    {
        return ['FederationIdentity'];
    }

    public function stateSource(): string
    {
        return 'a digest of the people from trusted workspaces';
    }

    public function note(): string
    {
        return 'the people from trusted workspaces (admin only); the client reads the list again';
    }
}
