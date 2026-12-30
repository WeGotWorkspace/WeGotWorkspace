<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;

/** FederationClient/query (#3232); see {@see FederationQueryMethod}. */
final class FederationClientQueryMethod extends FederationQueryMethod
{
    public function __construct(FederationClientType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'FederationClient/query';
    }
}
