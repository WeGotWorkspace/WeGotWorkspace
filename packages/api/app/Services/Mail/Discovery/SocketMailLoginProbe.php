<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Services\Calendars\Imip\ImipEndpointResolver;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapEndpoint;
use App\Services\Imap\ImapException;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Mail\MailServerSettings;
use App\Services\Mail\MailSmtpException;
use App\Services\Mail\SymfonyMailSmtpGateway;

/**
 * Logs in to a candidate IMAP or SMTP server over a real socket, with the
 * same host check as a saved account ({@see ImipEndpointResolver}): the name
 * resolves once, every address must be public, and the socket goes to that
 * checked IP while TLS verifies the certificate against the name.
 */
final class SocketMailLoginProbe implements MailLoginProbe
{
    /** A connect never waits longer than this, whatever the budget. */
    private const CONNECT_SECONDS = 4.0;

    public function __construct(private readonly ImipEndpointResolver $resolver) {}

    public function imap(MailServerSettings $settings, float $seconds): string
    {
        $endpoint = $this->endpoint($settings);
        if (is_string($endpoint)) {
            return $endpoint;
        }
        $client = new ImapClient(new ImapSocketTransport($seconds, min(self::CONNECT_SECONDS, $seconds)));
        try {
            $client->connect($endpoint, $settings->login, $settings->password);
        } catch (ImapException $exception) {
            return $exception->errorCode === ImapException::AUTH_FAILED ? self::AUTH_FAILED : self::UNREACHABLE;
        }
        try {
            $client->logout();
        } catch (ImapException) {
            // Signed in already; a lost LOGOUT does not change that.
        }

        return self::OK;
    }

    public function smtp(MailServerSettings $settings, float $seconds): string
    {
        $endpoint = $this->endpoint($settings);
        if (is_string($endpoint)) {
            return $endpoint;
        }
        try {
            (new SymfonyMailSmtpGateway($this->resolver, $seconds))->verify($settings);
        } catch (MailSmtpException $exception) {
            return match ($exception->errorCode) {
                MailSmtpException::AUTH_FAILED => self::AUTH_FAILED,
                MailSmtpException::HOST_NOT_ALLOWED => self::NOT_ALLOWED,
                default => self::UNREACHABLE,
            };
        }

        return self::OK;
    }

    public function reachable(array $candidates, float $seconds): array
    {
        $pending = [];
        foreach ($candidates as $index => $candidate) {
            $endpoint = $this->endpoint(new MailServerSettings($candidate->host, $candidate->port, $candidate->security, '', ''));
            if (is_string($endpoint)) {
                continue;
            }
            $ip = str_contains($endpoint->connectIp, ':') ? '['.$endpoint->connectIp.']' : $endpoint->connectIp;
            $socket = @stream_socket_client('tcp://'.$ip.':'.$endpoint->port, $errno, $error, 0, STREAM_CLIENT_CONNECT | STREAM_CLIENT_ASYNC_CONNECT);
            if ($socket !== false) {
                $pending[$index] = $socket;
            }
        }
        $open = [];
        $until = microtime(true) + $seconds;
        while ($pending !== [] && ($left = $until - microtime(true)) > 0) {
            $write = $pending;
            $read = null;
            $except = null;
            if (@stream_select($read, $write, $except, (int) $left, (int) (fmod($left, 1) * 1_000_000)) === false) {
                break;
            }
            foreach ($write as $socket) {
                $index = array_search($socket, $pending, true);
                // A refused connect also ends writable: only a socket with a peer is open.
                if ($index !== false && stream_socket_get_name($socket, true) !== false) {
                    $open[$index] = true;
                }
                fclose($socket);
                unset($pending[$index]);
            }
        }
        foreach ($pending as $socket) {
            fclose($socket);
        }

        return array_values(array_filter(
            $candidates,
            static fn (MailServerCandidate $candidate, int $index): bool => isset($open[$index]),
            ARRAY_FILTER_USE_BOTH,
        ));
    }

    /** The checked endpoint, or why there is none. */
    private function endpoint(MailServerSettings $settings): ImapEndpoint|string
    {
        try {
            return $this->resolver->resolve($settings->host, $settings->port, $settings->security);
        } catch (ImapException $exception) {
            return $exception->errorCode === ImapException::HOST_NOT_ALLOWED ? self::NOT_ALLOWED : self::UNRESOLVED;
        }
    }
}
