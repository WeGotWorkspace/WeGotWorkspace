<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminChangesMethod;
use App\Services\Jmap\Admin\AdminStates;

/** FederationProvider/changes (#3232); see {@see AdminChangesMethod}. */
final class FederationProviderChangesMethod extends AdminChangesMethod
{
    public function __construct(FederationProviderType $type, AdminStates $states, AdminAccess $access)
    {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationProvider/changes';
    }
}
