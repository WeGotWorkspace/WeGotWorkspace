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
}
