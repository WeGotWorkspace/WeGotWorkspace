<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryChangesMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;

/** FederationIdentity/changes (#3232); see {@see AdminDirectoryChangesMethod}. */
final class FederationIdentityChangesMethod extends AdminDirectoryChangesMethod
{
    public function __construct(FederationIdentityType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'FederationIdentity/changes';
    }
}
