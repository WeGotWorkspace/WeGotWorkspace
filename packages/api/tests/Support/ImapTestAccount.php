<?php

declare(strict_types=1);

namespace Tests\Support;

/** A seeded login on the IMAP test server; see {@see ImapTestServer::account()}. */
final readonly class ImapTestAccount
{
    public function __construct(
        public string $login,
        public string $password,
        public string $displayName,
    ) {}

    /** The address is the login. */
    public function address(): string
    {
        return $this->login;
    }

    /** The other seeded user, who sent and received this account's seed mail. */
    public function peer(ImapTestServer $server): self
    {
        return $server->account($this->login === 'alice@example.test' ? 'bob' : 'alice');
    }
}
