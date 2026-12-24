<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Services\Mail\MailServerSettings;

/**
 * What discovery found. `connected`: both logins worked, `imap` and `smtp`
 * hold them. `authFailed`: a server answered and refused the password.
 * `appPassword`: that server belongs to a provider that wants an app password.
 * `notFound`: nothing answered (or sending did not work); the suggestion is the
 * best guess to show the user next.
 */
final readonly class MailDiscoveryResult
{
    public const CONNECTED = 'connected';

    public const AUTH_FAILED = 'authFailed';

    public const APP_PASSWORD = 'appPassword';

    public const NOT_FOUND = 'notFound';

    public function __construct(
        public string $outcome,
        public ?MailServerCandidate $suggestedImap,
        public ?MailServerCandidate $suggestedSmtp,
        public ?MailProvider $provider = null,
        public ?MailServerSettings $imap = null,
        public ?MailServerSettings $smtp = null,
    ) {}
}
