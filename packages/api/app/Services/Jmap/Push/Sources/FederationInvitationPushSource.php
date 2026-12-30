<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\Federation\FederationInvitationType;

/** FederationInvitation (#3232): see {@see FederationPushSource}. */
final class FederationInvitationPushSource extends FederationPushSource
{
    public function __construct(FederationInvitationType $type, AdminDirectoryStates $states)
    {
        parent::__construct($type, $states);
    }

    public function name(): string
    {
        return 'federationinvitations';
    }

    public function types(): array
    {
        return ['FederationInvitation'];
    }

    public function stateSource(): string
    {
        return 'a digest of the open invitations, without their links';
    }

    public function note(): string
    {
        return 'the open invitations for people at trusted workspaces (admin only); the client reads the list again';
    }
}
