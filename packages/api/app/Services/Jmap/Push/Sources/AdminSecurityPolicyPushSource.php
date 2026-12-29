<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminSecurityPolicySource;
use App\Services\Jmap\Admin\AdminStates;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class AdminSecurityPolicyPushSource extends AbstractPushSource
{
    public function __construct(private readonly AdminSecurityPolicySource $policy) {}

    public function name(): string
    {
        return 'adminsecuritypolicy';
    }

    public function types(): array
    {
        return ['AdminSecurityPolicy'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(AdminStates::ofSingleton($this->policy));
    }

    public function stateSource(): string
    {
        return 'a digest of the `AdminSecurityPolicy` object (policy, deadlines, who it affects, recent changes), the same read as its `/get`; admins only';
    }

    public function note(): string
    {
        return 'WGW type for the sign-in policy (#3231); the Security pane reads `AdminSecurityPolicy/get` again.';
    }
}
