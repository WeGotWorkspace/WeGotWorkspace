<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\Federation\FederationClientType;

/** FederationClient (#3232): see {@see FederationPushSource}. */
final class FederationClientPushSource extends FederationPushSource
{
    public function __construct(FederationClientType $type, AdminDirectoryStates $states)
    {
        parent::__construct($type, $states);
    }

    public function name(): string
    {
        return 'federationclients';
    }

    public function types(): array
    {
        return ['FederationClient'];
    }

    public function stateSource(): string
    {
        return 'a digest of the manually registered clients';
    }

    public function note(): string
    {
        return 'the clients registered by hand (admin only); the client reads the list again';
    }
}
