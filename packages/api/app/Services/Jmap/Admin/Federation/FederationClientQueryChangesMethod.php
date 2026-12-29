<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminQueryChangesMethod;
use App\Services\Jmap\Admin\AdminStates;

/** FederationClient/queryChanges (#3232); see {@see AdminQueryChangesMethod}. */
final class FederationClientQueryChangesMethod extends AdminQueryChangesMethod
{
    public function __construct(FederationClientType $type, AdminStates $states, AdminAccess $access)
    {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationClient/queryChanges';
    }
}
