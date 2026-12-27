<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * urn:ietf:params:jmap:tasks (draft-ietf-jmap-tasks-07) behind the envelope,
 * gated by the same tasks_enabled setting as the REST `wgw.tasks` middleware.
 *
 * Invited guests keep it: Project collaborators use Tasks. So it is not in
 * ExternalUserGate::EXCLUDED_JMAP_CAPABILITIES. A guest cannot create a list
 * of their own, so `mayCreateTaskList` is false for them.
 */
final class TasksCapabilityProvider implements JmapAccountCapabilityProviderInterface
{
    public function __construct(private readonly ExternalUserGate $external) {}

    public function urn(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function isEnabled(): bool
    {
        return (bool) (WgwSettings::normalized()[WgwSettings::TASKS_ENABLED] ?? true);
    }

    /** The session-level value is the empty object (-07 §1.5). */
    public function sessionCapability(): object
    {
        return (object) [];
    }

    public function accountCapability(): array
    {
        return JmapCapabilities::tasksAccountCapability(true);
    }

    public function accountCapabilityFor(string $accountId): array
    {
        return JmapCapabilities::tasksAccountCapability(! $this->external->isExternal($accountId));
    }
}
