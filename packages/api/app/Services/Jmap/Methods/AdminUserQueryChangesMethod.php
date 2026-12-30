<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\Admin\AdminDirectoryQueryChangesMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Admin\AdminUserType;

/** AdminUser/queryChanges (#3230); see {@see AdminDirectoryQueryChangesMethod}. */
final class AdminUserQueryChangesMethod extends AdminDirectoryQueryChangesMethod
{
    public function __construct(AdminUserType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'AdminUser/queryChanges';
    }
}
