<?php

declare(strict_types=1);

namespace Tests\Support;

/**
 * Where the Dovecot IMAP test server listens and how to log in
 * (`docker/dovecot`, packages/api/docs/mail/imap-test-server.md). Read
 * from the environment so CI and a local `mail` compose profile can differ:
 *
 * - `WGW_TEST_IMAP_HOST` (default `127.0.0.1`): host or IP to connect to
 * - `WGW_TEST_IMAP_PORT` (default `1993`): implicit TLS (container port 993)
 * - `WGW_TEST_IMAP_STARTTLS_PORT` (default `1143`): STARTTLS (container port 143)
 * - `WGW_TEST_SMTP_PORT` (default `1465`): submission with implicit TLS (container
 *   port 465); it delivers to the local test users (`docker/dovecot/smtp-relay.py`)
 *
 * The certificate is self-signed for `imap.wgw.test`, `localhost` and
 * `127.0.0.1`: connect without certificate verification.
 */
final readonly class ImapTestServer
{
    /** Name the test certificate is issued for. */
    public const CERTIFICATE_HOST = 'imap.wgw.test';

    public function __construct(
        public string $host,
        public string $connectIp,
        public int $tlsPort,
        public int $starttlsPort,
        public int $smtpPort = 1465,
    ) {}

    public static function fromEnvironment(): self
    {
        $host = self::env('WGW_TEST_IMAP_HOST') ?? '127.0.0.1';
        $ip = filter_var($host, FILTER_VALIDATE_IP) !== false ? $host : gethostbyname($host);

        return new self(
            host: $host,
            connectIp: $ip,
            tlsPort: (int) (self::env('WGW_TEST_IMAP_PORT') ?? '1993'),
            starttlsPort: (int) (self::env('WGW_TEST_IMAP_STARTTLS_PORT') ?? '1143'),
            smtpPort: (int) (self::env('WGW_TEST_SMTP_PORT') ?? '1465'),
        );
    }

    /**
     * True when the STARTTLS port sends an IMAP greeting and the TLS port
     * accepts a TCP connection (no handshake: a cheap probe, not a TLS check).
     */
    public function reachable(float $timeoutSeconds = 1.0): bool
    {
        return $this->greets($this->starttlsPort, $timeoutSeconds)
            && $this->portOpen($this->tlsPort, $timeoutSeconds);
    }

    /** One of the two seeded users: `alice` (default) or `bob`. */
    public function account(string $name = 'alice'): ImapTestAccount
    {
        return match ($name) {
            'alice' => new ImapTestAccount('alice@example.test', 'alice-imap-test', 'Alice Example'),
            'bob' => new ImapTestAccount('bob@example.test', 'bob-imap-test', 'Bob Example'),
            default => throw new \InvalidArgumentException('Unknown IMAP test account: '.$name),
        };
    }

    /** True when the submission port accepts a connection (an older image has none). */
    public function smtpReachable(float $timeoutSeconds = 1.0): bool
    {
        return $this->portOpen($this->smtpPort, $timeoutSeconds);
    }

    private function greets(int $port, float $timeoutSeconds): bool
    {
        $socket = @fsockopen($this->connectIp, $port, $errno, $errstr, $timeoutSeconds);
        if (! is_resource($socket)) {
            return false;
        }
        stream_set_timeout($socket, (int) ceil($timeoutSeconds));
        $greeting = fgets($socket, 1024);
        fclose($socket);

        return is_string($greeting) && str_starts_with($greeting, '* OK');
    }

    private function portOpen(int $port, float $timeoutSeconds): bool
    {
        $socket = @fsockopen($this->connectIp, $port, $errno, $errstr, $timeoutSeconds);
        if (! is_resource($socket)) {
            return false;
        }
        fclose($socket);

        return true;
    }

    private static function env(string $name): ?string
    {
        $value = getenv($name);

        return is_string($value) && $value !== '' ? $value : null;
    }
}
