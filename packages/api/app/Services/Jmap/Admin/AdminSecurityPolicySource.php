<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\Policy\SecurityPolicyAdmin;

final class AdminSecurityPolicySource implements AdminSingletonSource
{
    public function __construct(private readonly SecurityPolicyAdmin $policy) {}

    public function type(): string
    {
        return 'AdminSecurityPolicy';
    }

    public function state(): string
    {
        return AdminStates::digest($this->policy->stateInputs());
    }

    public function read(): array
    {
        return $this->policy->state();
    }
}
