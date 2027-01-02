<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\Admin\AdminDirectoryChangesMethod;
use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Admin\AdminUserType;

/** AdminUser/changes (#3230); see {@see AdminDirectoryChangesMethod}. */
final class AdminUserChangesMethod extends AdminDirectoryChangesMethod
{
    public function __construct(AdminUserType $type, AdminDirectoryStates $states, AdminJmapGate $gate)
    {
        parent::__construct($type, $states, $gate);
    }

    public static function name(): string
    {
        return 'AdminUser/changes';
    }
}
