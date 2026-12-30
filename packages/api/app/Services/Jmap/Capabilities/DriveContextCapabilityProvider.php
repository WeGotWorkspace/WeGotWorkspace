<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Drive\DriveUserContext;
use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * https://wegotworkspace.org/jmap/drive-context (#3222): the account capability is the Drive
 * context of the signed-in user, `{name, role, roots}`, the body the REST `files/context`
 * answered. The username is the account id. Methodless; gated with the filenode domain.
 * Members only: the guest gateway builds its own Session without it.
 */
final class DriveContextCapabilityProvider implements JmapAccountCapabilityProviderInterface, JmapMethodlessCapabilityProviderInterface
{
    public function __construct(private readonly DriveUserContext $context) {}

    public function urn(): string
    {
        return JmapCapabilities::DRIVE_CONTEXT;
    }

    public function isEnabled(): bool
    {
        return (bool) (WgwSettings::normalized()[WgwSettings::FILES_ENABLED] ?? true);
    }

    public function sessionCapability(): object
    {
        return (object) [];
    }

    /** Without an account only the roots are known. */
    public function accountCapability(): array
    {
        return ['roots' => DriveUserContext::ROOTS];
    }

    public function accountCapabilityFor(string $accountId): array
    {
        $context = $this->context->for($accountId);
        unset($context['username']);

        return $context;
    }
}
