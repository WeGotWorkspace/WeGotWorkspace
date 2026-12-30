<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\Policy\SecurityPolicyAdmin;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminSecurityPolicy/impact (urn:wgw:jmap:admin, #3231): who a proposed policy would affect,
 * for the confirm that names them. Arguments `twoFactor` and `protocolSignIn` (`off` and `account_password`
 * when left out); the answer is `{ accountId, twoFactorPending, davAccountPassword,
 * davClients }`. Reads only; changes nothing. Replaces `GET /admin/security-policy/impact`.
 */
final class AdminSecurityPolicyImpactMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly AdminAccess $access,
        private readonly SecurityPolicyAdmin $policy,
    ) {}

    public static function name(): string
    {
        return 'AdminSecurityPolicy/impact';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $twoFactor = $args['twoFactor'] ?? SecurityPolicy::TWO_FACTOR_OFF;
        $protocol = $args['protocolSignIn'] ?? SecurityPolicy::PROTOCOL_ACCOUNT_PASSWORD;
        if (! is_string($twoFactor) || ! is_string($protocol)) {
            throw new JmapMethodException('invalidArguments', 'twoFactor and protocolSignIn must be strings.');
        }

        return ['accountId' => $username] + $this->policy->impact($twoFactor, $protocol);
    }
}
