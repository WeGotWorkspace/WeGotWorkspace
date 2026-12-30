<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryGetMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;

/** FederationPartner/get (#3232); see {@see AdminDirectoryGetMethod}. */
final class FederationPartnerGetMethod extends AdminDirectoryGetMethod
{
    public function __construct(FederationPartnerType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'FederationPartner/get';
    }
}
