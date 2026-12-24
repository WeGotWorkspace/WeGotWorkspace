<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Imap\ImapException;
use Symfony\Component\Mailer\Envelope;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Symfony\Component\Mailer\Transport\Smtp\Stream\SocketStream;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\RawMessage;

/**
 * Symfony's ESMTP transport against the user's submission server. The host
 * passes the same public-address check as IMAP, and the connection goes to
 * the checked IP with the host name for the certificate. TLS is required:
 * implicit for `ssl`, STARTTLS for `starttls`.
 */
final class SymfonyMailSmtpGateway implements MailSmtpGateway
{
    private const TIMEOUT_SECONDS = 20.0;

    public function __construct(
        private readonly ImipEndpointResolver $resolver,
        private readonly float $timeoutSeconds = self::TIMEOUT_SECONDS,
    ) {}

    public function verify(MailServerSettings $smtp): void
    {
        $transport = $this->transport($smtp);
        try {
            $transport->start();
            $offersAuth = $transport->offersAuth();
            $transport->stop();
        } catch (TransportExceptionInterface $exception) {
            throw $this->failure($exception);
        }
        if (! $offersAuth) {
            // Without AUTH, Symfony never sends the password: the test would pass without checking it.
            throw new MailSmtpException(MailSmtpException::AUTH_FAILED, 'The sending server does not offer sign-in.');
        }
    }

    public function send(MailServerSettings $smtp, string $rawMessage, string $from, array $recipients): void
    {
        if ($recipients === []) {
            throw new MailSmtpException(MailSmtpException::REJECTED, 'The message has no recipients.');
        }
        $transport = $this->transport($smtp);
        try {
            $transport->send(
                new RawMessage($rawMessage),
                new Envelope(new Address($from), array_map(static fn (string $to): Address => new Address($to), $recipients)),
            );
            $transport->stop();
        } catch (TransportExceptionInterface $exception) {
            throw $this->failure($exception);
        }
    }

    private function transport(MailServerSettings $smtp): MailEsmtpTransport
    {
        try {
            $endpoint = $this->resolver->resolve($smtp->host, $smtp->port, $smtp->security);
        } catch (ImapException $exception) {
            throw new MailSmtpException(
                $exception->errorCode === ImapException::HOST_NOT_ALLOWED ? MailSmtpException::HOST_NOT_ALLOWED : MailSmtpException::CONNECT_FAILED,
                $exception->getMessage(),
            );
        }
        $stream = new SocketStream;
        $stream->setTimeout($this->timeoutSeconds);
        $stream->setStreamOptions(['ssl' => [
            'peer_name' => $endpoint->host,
            'SNI_enabled' => true,
            'verify_peer' => $endpoint->verifyCertificate,
            'verify_peer_name' => $endpoint->verifyCertificate,
            'allow_self_signed' => ! $endpoint->verifyCertificate,
        ]]);
        $address = str_contains($endpoint->connectIp, ':') ? '['.$endpoint->connectIp.']' : $endpoint->connectIp;
        $transport = new MailEsmtpTransport($address, $endpoint->port, $smtp->security === 'ssl', null, null, $stream);
        $transport->setAutoTls(true);
        $transport->setRequireTls(true);
        $transport->setUsername($smtp->login);
        $transport->setPassword($smtp->password);

        return $transport;
    }

    private function failure(TransportExceptionInterface $exception): MailSmtpException
    {
        $message = $exception->getMessage();
        if (stripos($message, 'authenticate') !== false || $exception->getCode() === 535) {
            return new MailSmtpException(MailSmtpException::AUTH_FAILED, 'The mail server did not accept this username and password for sending.');
        }
        // Case-sensitive: Symfony's connect error names the `ssl://` or `tls://` URL on every failure.
        if (str_contains($message, 'TLS') || stripos($message, 'crypto') !== false || stripos($message, 'certificate') !== false) {
            return new MailSmtpException(MailSmtpException::TLS_FAILED, 'A secure connection to the sending server failed.');
        }
        if ($exception->getCode() >= 500 && $exception->getCode() < 600) {
            return new MailSmtpException(MailSmtpException::REJECTED, 'The sending server refused the message.');
        }

        return new MailSmtpException(MailSmtpException::CONNECT_FAILED, 'Could not connect to the sending server.');
    }
}
