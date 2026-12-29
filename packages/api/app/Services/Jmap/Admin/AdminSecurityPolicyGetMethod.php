<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * AdminSecurityPolicy/get (urn:wgw:jmap:admin, #3231): the sign-in policy (#3049) with its
 * deadlines, who it affects now and the recent changes, as one object `singleton`. Replaces
 * `GET /admin/security-policy`.
 */
final class AdminSecurityPolicyGetMethod extends AdminSingletonGetMethod
{
    public function __construct(AdminAccess $access, AdminSecurityPolicySource $source)
    {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSecurityPolicy/get';
    }
}
