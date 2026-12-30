<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Threads\Jmap\ThreadEntryObjects;
use App\Services\Threads\ThreadSubjectRegistry;

/**
 * Vendor urn:wgw:jmap:threads (#3224): comment threads on Docs files and on
 * every registered shared subject type. Always on, like the thread routes it
 * replaces; a subject whose app is off answers like one the caller cannot see.
 */
final class ThreadsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function __construct(private readonly ThreadSubjectRegistry $types) {}

    public function urn(): string
    {
        return JmapCapabilities::THREADS;
    }

    public function isEnabled(): bool
    {
        return true;
    }

    public function sessionCapability(): object
    {
        return (object) [];
    }

    public function accountCapability(): array
    {
        $types = array_map(static fn ($type): string => $type->type(), $this->types->all());

        return JmapCapabilities::threadsAccountCapability([ThreadEntryObjects::FILE, ...$types]);
    }
}
