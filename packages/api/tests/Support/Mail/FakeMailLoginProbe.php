<?php

declare(strict_types=1);

namespace Tests\Support\Mail;

use App\Services\Mail\Discovery\MailLoginProbe;
use App\Services\Mail\Discovery\MailServerCandidate;
use App\Services\Mail\MailServerSettings;

/**
 * Scripted mail servers for discovery tests. A server is `imap host:port` or
 * `smtp host:port`; it signs in `$logins` with `$password`, refuses any other
 * login, and every server not listed answers `$otherwise`. Calls are recorded
 * without the password.
 */
final class FakeMailLoginProbe implements MailLoginProbe
{
    /** @var list<string> `imap host:port security login` per attempt */
    public array $calls = [];

    /** @var array<string, list<string>|string> logins per server, or a fixed result */
    public array $servers = [];

    /** @var list<float> the timeout each attempt got */
    public array $seconds = [];

    /** @var array<string, true> `host:port` that drop the connection: the port check leaves them out */
    public array $closed = [];

    /** @var list<int> how many candidates each port check got */
    public array $portChecks = [];

    public function __construct(
        public string $password = 'mailbox-pass',
        public string $otherwise = self::UNRESOLVED,
    ) {}

    /** @param  list<string>|string  $logins  logins that work, or one of the probe results */
    public function server(string $kind, string $host, int $port, array|string $logins): self
    {
        $this->servers[$kind.' '.$host.':'.$port] = $logins;

        return $this;
    }

    public function imap(MailServerSettings $settings, float $seconds): string
    {
        return $this->answer('imap', $settings, $seconds);
    }

    public function smtp(MailServerSettings $settings, float $seconds): string
    {
        return $this->answer('smtp', $settings, $seconds);
    }

    /** Every port of `$host` drops the connection, as a web host does for mail ports. */
    public function silent(string $host): self
    {
        foreach ([993, 143, 465, 587] as $port) {
            $this->closed[$host.':'.$port] = true;
        }

        return $this;
    }

    public function reachable(array $candidates, float $seconds): array
    {
        $this->portChecks[] = count($candidates);

        return array_values(array_filter(
            $candidates,
            fn (MailServerCandidate $candidate): bool => ! isset($this->closed[$candidate->host.':'.$candidate->port]),
        ));
    }

    /** @return list<string> */
    public function hosts(string $kind): array
    {
        $hosts = [];
        foreach ($this->calls as $call) {
            [$callKind, $address] = explode(' ', $call);
            if ($callKind === $kind) {
                $hosts[] = $address;
            }
        }

        return array_values(array_unique($hosts));
    }

    private function answer(string $kind, MailServerSettings $settings, float $seconds): string
    {
        $address = $settings->host.':'.$settings->port;
        $this->calls[] = $kind.' '.$address.' '.$settings->security.' '.$settings->login;
        $this->seconds[] = $seconds;
        $server = $this->servers[$kind.' '.$address] ?? $this->otherwise;
        if (is_string($server)) {
            return $server;
        }

        return in_array($settings->login, $server, true) && $settings->password === $this->password
            ? self::OK
            : self::AUTH_FAILED;
    }
}
