<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/**
 * Reads a Thunderbird autoconfig document (`config-v1.1.xml`): the IMAP and
 * SMTP servers that use TLS and a password. Plain-text servers and OAuth-only
 * servers are left out. A document with a DOCTYPE is refused (no entities).
 */
final class MailAutoconfigParser
{
    private const PASSWORD_METHODS = ['password-cleartext', 'password-encrypted', 'plain', 'secure'];

    public function parse(string $xml, string $email, string $source): ?MailCandidateSet
    {
        if ($xml === '' || stripos($xml, '<!DOCTYPE') !== false || stripos($xml, '<!ENTITY') !== false) {
            return null;
        }
        $previous = libxml_use_internal_errors(true);
        try {
            $doc = simplexml_load_string($xml, \SimpleXMLElement::class, LIBXML_NONET | LIBXML_NOCDATA);
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        $provider = $doc !== false && $doc->getName() === 'clientConfig' ? $doc->emailProvider[0] : null;
        if ($provider === null) {
            return null;
        }
        $imap = [];
        foreach ($provider->incomingServer as $server) {
            if (strtolower((string) $server['type']) === 'imap') {
                $imap[] = $this->server($server, $email);
            }
        }
        $smtp = [];
        foreach ($provider->outgoingServer as $server) {
            if (strtolower((string) $server['type']) === 'smtp') {
                $smtp[] = $this->server($server, $email);
            }
        }
        $imap = array_values(array_filter($imap));
        $smtp = array_values(array_filter($smtp));

        return $imap === [] && $smtp === [] ? null : new MailCandidateSet($source, $imap, $smtp);
    }

    private function server(\SimpleXMLElement $server, string $email): ?MailServerCandidate
    {
        $host = strtolower(str_replace('%EMAILDOMAIN%', MailDomain::split($email)[1], trim((string) $server->hostname)));
        $port = (int) trim((string) $server->port);
        $security = match (strtoupper(trim((string) $server->socketType))) {
            'SSL', 'TLS' => 'ssl',
            'STARTTLS' => 'starttls',
            default => null,
        };
        if ($security === null || $port < 1 || $port > 65535 || ! MailDomain::isHostName($host)) {
            return null;
        }
        $methods = [];
        foreach ($server->authentication as $method) {
            $methods[] = strtolower(trim((string) $method));
        }
        if ($methods !== [] && array_intersect($methods, self::PASSWORD_METHODS) === []) {
            return null;
        }

        return new MailServerCandidate($host, $port, $security, $this->username((string) $server->username, $email));
    }

    private function username(string $template, string $email): ?string
    {
        $template = trim($template);
        if ($template === '') {
            return null;
        }
        [$local, $domain] = MailDomain::split($email);
        $username = str_replace(['%EMAILADDRESS%', '%EMAILLOCALPART%', '%EMAILDOMAIN%'], [$email, $local, $domain], $template);
        if ($username === '' || strlen($username) > 320 || preg_match('/[\x00-\x1f\x7f%]/', $username) === 1) {
            return null;
        }

        return $username;
    }
}
