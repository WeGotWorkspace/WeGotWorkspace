<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Admin\AdminStorageService;

final class AdminStorageSource implements AdminSingletonSource
{
    public function __construct(private readonly AdminStorageService $storage) {}

    public function type(): string
    {
        return 'AdminStorage';
    }

    public function state(): string
    {
        return AdminStates::digest($this->read());
    }

    public function read(): array
    {
        return $this->storage->snapshot();
    }
}
