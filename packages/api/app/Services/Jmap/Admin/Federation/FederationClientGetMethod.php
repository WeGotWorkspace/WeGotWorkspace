<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminGetMethod;
use App\Services\Jmap\Admin\AdminStates;

/** FederationClient/get (#3232); see {@see AdminGetMethod}. */
final class FederationClientGetMethod extends AdminGetMethod
{
    public function __construct(FederationClientType $type, AdminStates $states, AdminAccess $access)
    {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationClient/get';
    }
}
