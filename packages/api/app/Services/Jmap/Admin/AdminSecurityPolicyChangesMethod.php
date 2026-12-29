<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/** AdminSecurityPolicy/changes (urn:wgw:jmap:admin, #3231). */
final class AdminSecurityPolicyChangesMethod extends AdminSingletonChangesMethod
{
    public function __construct(AdminAccess $access, AdminSecurityPolicySource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSecurityPolicy/changes';
    }
}
