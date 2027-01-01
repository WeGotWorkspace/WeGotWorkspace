<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\Policy\SecurityPolicyAdmin;

/**
 * AdminSecurityPolicy/set (urn:wgw:jmap:admin, #3231): updates `twoFactor`, `protocolSignIn`
 * and `graceDays` of `singleton`, with the checks and notices of `PUT /admin/security-policy`,
 * which it replaces. An admin without two-factor who asks for a stricter value gets the
 * SetError `forbidden` with `code: mfa_required_for_policy`.
 */
final class AdminSecurityPolicySetMethod extends AdminSingletonSetMethod
{
    public function __construct(
        AdminAccess $access,
        AdminSecurityPolicySource $source,
        private readonly SecurityPolicyAdmin $policy,
    ) {
        parent::__construct($access, $source);
    }

    public static function name(): string
    {
        return 'AdminSecurityPolicy/set';
    }

    protected function writable(): array
    {
        return ['twoFactor', 'protocolSignIn', 'graceDays'];
    }

    protected function apply(string $username, array $patch): void
    {
        $this->policy->save($patch, $username);
    }
}
