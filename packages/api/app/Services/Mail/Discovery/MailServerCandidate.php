<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/**
 * One IMAP or SMTP server discovery may try. `username` is the login a
 * source named (autoconfig); null tries the full address, then the local part.
 */
final readonly class MailServerCandidate
{
    public function __construct(
        public string $host,
        public int $port,
        public string $security,
        public ?string $username = null,
    ) {}

    public function key(): string
    {
        return $this->host.':'.$this->port.':'.$this->security;
    }

    /** @return array{host: string, port: int, security: string, username: string|null} */
    public function toArray(): array
    {
        return ['host' => $this->host, 'port' => $this->port, 'security' => $this->security, 'username' => $this->username];
    }
}
