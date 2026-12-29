<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * urn:ietf:params:jmap:submission (RFC 8621 §7) for the user's own mail accounts
 * (#401). Always on: a user without a mail account simply has no mail
 * account in the Session. The account-level value is given per mail account
 * by the Session, so the username account does not carry it.
 */
final class SubmissionCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::SUBMISSION;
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
        return ['maxDelayedSend' => 0, 'submissionExtensions' => new \stdClass];
    }
}
