<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor urn:wgw:jmap:mail-signatures (#401): the caller's own `MailSignature` objects. Always
 * on, like RFC 8621 mail for the user's own mailboxes: a user without a mailbox simply has
 * signatures for none. External collaborators do not get it ({@see ExternalUserGate}).
 */
final class MailSignaturesCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::MAIL_SIGNATURES;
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
        return ['pushType' => 'MailSignature'];
    }
}
