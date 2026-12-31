<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\Admin\AdminDirectoryGetMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Admin\AdminTeamType;

/** AdminTeam/get (#3230); see {@see AdminDirectoryGetMethod}. */
final class AdminTeamGetMethod extends AdminDirectoryGetMethod
{
    public function __construct(AdminTeamType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'AdminTeam/get';
    }
}
