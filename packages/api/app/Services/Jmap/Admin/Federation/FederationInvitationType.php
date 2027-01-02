<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Federation\Host\FederatedIdentities;

/**
 * FederationInvitation (#3232): the open invitations for people at another workspace, newest
 * first. `Foo/query` filters by `partnerId`. The link is in the answer of a create or a reissue
 * only, never in `get`: only its hash is stored.
 */
final class FederationInvitationType implements FederationType
{
    public function __construct(private readonly FederatedIdentities $identities) {}

    public function name(): string
    {
        return 'FederationInvitation';
    }

    public function records(): array
    {
        return $this->identities->invitationRows();
    }

    public function filterConditions(): array
    {
        return ['partnerId'];
    }

    public function idSetProperties(): array
    {
        return [];
    }
}
