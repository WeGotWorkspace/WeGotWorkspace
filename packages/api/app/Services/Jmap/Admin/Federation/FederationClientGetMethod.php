<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryGetMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;

/** FederationClient/get (#3232); see {@see AdminDirectoryGetMethod}. */
final class FederationClientGetMethod extends AdminDirectoryGetMethod
{
    public function __construct(FederationClientType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'FederationClient/get';
    }
}
