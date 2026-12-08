<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use RuntimeException;

/**
 * Why a typed workspace address could not become a partner. Carries a coarse reason only, so the
 * admin pane can say something plain without the host revealing what its network can reach.
 */
final class PartnerDiscoveryException extends RuntimeException
{
    /** The address resolves to a private or reserved network, or does not resolve. */
    public const PRIVATE_OR_UNRESOLVABLE = 'private_or_unresolvable';

    /** Timeout, connection error, error status, wrong content type or an oversize body. */
    public const UNREACHABLE = 'unreachable';

    /** It answered, but the document is not an acceptable OIDC discovery document. */
    public const INVALID = 'invalid';

    public function __construct(public readonly string $reason, string $detail = '')
    {
        parent::__construct($detail !== '' ? $detail : 'Workspace discovery failed: '.$reason);
    }
}
