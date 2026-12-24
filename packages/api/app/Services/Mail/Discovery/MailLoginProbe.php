<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Services\Mail\MailServerSettings;

/**
 * One login attempt against a candidate server, with a short timeout. The
 * socket implementation is {@see SocketMailLoginProbe}; tests script a fake.
 */
interface MailLoginProbe
{
    /** Signed in: the server and the login are right. */
    public const OK = 'ok';

    /** The server answered and refused the username or password. */
    public const AUTH_FAILED = 'auth_failed';

    /** Could not connect, no TLS, or no answer in time: try the next candidate. */
    public const UNREACHABLE = 'unreachable';

    /** The host name does not resolve: other ports on it need not be tried. */
    public const UNRESOLVED = 'unresolved';

    /** The host resolves to an address that is not allowed (private, loopback, …). */
    public const NOT_ALLOWED = 'not_allowed';

    /** One of the constants above. */
    public function imap(MailServerSettings $settings, float $seconds): string;

    /** One of the constants above. */
    public function smtp(MailServerSettings $settings, float $seconds): string;

    /**
     * The candidates whose port takes a connection within `$seconds`, all tried
     * at once and kept in their order. Nothing is sent: the password goes only to
     * a server that answers, and a host that drops the port costs one short wait.
     *
     * @param  list<MailServerCandidate>  $candidates
     * @return list<MailServerCandidate>
     */
    public function reachable(array $candidates, float $seconds): array;
}
