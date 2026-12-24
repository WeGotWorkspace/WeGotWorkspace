<?php

declare(strict_types=1);

namespace App\Services\Mail;

/**
 * SMTP submission for mail accounts (#401). One connection per call: the
 * gateway connects, says EHLO, requires TLS, authenticates and quits.
 */
interface MailSmtpGateway
{
    /** Log in and quit; throws {@see MailSmtpException} on any failure. */
    public function verify(MailServerSettings $smtp): void;

    /**
     * Send one raw RFC 5322 message to the given envelope.
     *
     * @param  list<string>  $recipients
     */
    public function send(MailServerSettings $smtp, string $rawMessage, string $from, array $recipients): void;
}
