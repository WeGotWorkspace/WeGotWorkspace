<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryQueryChangesMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;

/** FederationInvitation/queryChanges (#3232); see {@see AdminDirectoryQueryChangesMethod}. */
final class FederationInvitationQueryChangesMethod extends AdminDirectoryQueryChangesMethod
{
    public function __construct(FederationInvitationType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'FederationInvitation/queryChanges';
    }
}
