<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminQueryMethod;
use App\Services\Jmap\Admin\AdminStates;

/** FederationInvitation/query (#3232); see {@see AdminQueryMethod}. */
final class FederationInvitationQueryMethod extends AdminQueryMethod
{
    public function __construct(FederationInvitationType $type, AdminStates $states, AdminAccess $access)
    {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationInvitation/query';
    }
}
