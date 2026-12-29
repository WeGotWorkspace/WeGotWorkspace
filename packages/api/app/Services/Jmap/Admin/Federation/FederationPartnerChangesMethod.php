<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminChangesMethod;
use App\Services\Jmap\Admin\AdminStates;

/** FederationPartner/changes (#3232); see {@see AdminChangesMethod}. */
final class FederationPartnerChangesMethod extends AdminChangesMethod
{
    public function __construct(FederationPartnerType $type, AdminStates $states, AdminAccess $access)
    {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationPartner/changes';
    }
}
