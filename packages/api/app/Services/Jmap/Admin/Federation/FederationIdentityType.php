<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Federation\Host\FederatedIdentities;
use App\Services\Jmap\Admin\AdminType;

/**
 * FederationIdentity (#3232): the people from other workspaces who have signed in here, by id,
 * for every workspace still in the list. `Foo/query` filters by `partnerId`. `state` is
 * active, suspended, ended or blocked ({@see FederatedIdentities}).
 */
final class FederationIdentityType implements AdminType
{
    public function __construct(private readonly FederatedIdentities $identities) {}

    public function name(): string
    {
        return 'FederationIdentity';
    }

    public function records(): array
    {
        return $this->identities->identityRows();
    }

    public function filterConditions(): array
    {
        return ['partnerId'];
    }
}
