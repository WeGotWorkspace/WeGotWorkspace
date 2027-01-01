<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapMethodException;

/**
 * The role check of every settings, security, job and backup method (#3231). The Session of
 * anyone {@see AdminJmapGate} refuses already leaves the capability out; this is the second
 * lock, so a method never trusts `using` alone.
 */
final class AdminAccess
{
    public function __construct(private readonly AdminJmapGate $gate) {}

    public function assert(string $username): void
    {
        if (! $this->gate->allows($username)) {
            throw new JmapMethodException('forbidden', 'Only an administrator can use this.');
        }
    }
}
