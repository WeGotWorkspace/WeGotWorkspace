<?php

declare(strict_types=1);

namespace Tests\Support\Mail;

use App\Services\Mail\MailServerSettings;
use App\Services\Mail\MailSmtpException;
use App\Services\Mail\MailSmtpGateway;

/** Records SMTP logins and sends; refuses a password other than `$password`. */
final class FakeMailSmtpGateway implements MailSmtpGateway
{
    public int $logins = 0;

    /** @var list<array{from: string, to: list<string>, raw: string, login: string}> */
    public array $sent = [];

    /** Runs inside each send, after the login and before it counts: a second run racing this one. */
    public ?\Closure $during = null;

    public function __construct(public string $password = 'mailbox-pass') {}

    public function verify(MailServerSettings $smtp): void
    {
        $this->login($smtp);
    }

    public function send(MailServerSettings $smtp, string $rawMessage, string $from, array $recipients): void
    {
        $this->login($smtp);
        if ($this->during !== null) {
            $during = $this->during;
            $this->during = null;
            $during();
        }
        $this->sent[] = ['from' => $from, 'to' => $recipients, 'raw' => $rawMessage, 'login' => $smtp->login];
    }

    private function login(MailServerSettings $smtp): void
    {
        $this->logins++;
        if ($smtp->password !== $this->password) {
            throw new MailSmtpException(MailSmtpException::AUTH_FAILED, 'The mail server did not accept this username and password for sending.');
        }
    }
}
