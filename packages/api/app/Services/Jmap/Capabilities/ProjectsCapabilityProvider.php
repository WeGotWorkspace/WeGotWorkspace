<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor urn:wgw:jmap:projects (#3226): Projects of the caller's Teams. Always on: Teams have no
 * feature gate, and a collaborator from outside reads the Projects they work on through it too.
 */
final class ProjectsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::PROJECTS;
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
        return JmapCapabilities::projectsAccountCapability();
    }
}
