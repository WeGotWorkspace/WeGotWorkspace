<?php

declare(strict_types=1);

namespace App\Services\Mail;

/** One IMAP or SMTP server of a mail account, with the login to use there. */
final readonly class MailServerSettings
{
    public function __construct(
        public string $host,
        public int $port,
        public string $security,
        public string $login,
        #[\SensitiveParameter] public string $password,
    ) {}
}
