<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Admin\AdminStateService;

final class AdminSettingsSource implements AdminSingletonSource
{
    public function __construct(private readonly AdminStateService $admin) {}

    public function type(): string
    {
        return 'AdminSettings';
    }

    public function state(): string
    {
        return AdminStates::digest($this->read());
    }

    public function read(): array
    {
        return $this->admin->settings();
    }
}
