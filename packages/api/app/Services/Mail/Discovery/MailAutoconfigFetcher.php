<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Support\Net\FetchDeadline;
use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;

/**
 * Fetches the address domain's own autoconfig document over HTTPS:
 * `https://autoconfig.<domain>/mail/config-v1.1.xml`, then
 * `https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml`.
 *
 * Through {@see SsrfSafeHttpFetcher}: public addresses only, pinned to the
 * checked IP, no proxy. Only https on 443, and a redirect may only stay on the
 * same host. The address itself is not sent along.
 */
final class MailAutoconfigFetcher
{
    public const MAX_BYTES = 65_536;

    private const TIMEOUT_SECONDS = 4;

    private const CONNECT_TIMEOUT_SECONDS = 3;

    public function __construct(
        private readonly SsrfSafeHttpFetcher $fetcher,
        private readonly MailAutoconfigParser $parser,
    ) {}

    public function fetch(string $email, FetchDeadline $deadline): ?MailCandidateSet
    {
        $domain = MailDomain::split($email)[1];
        foreach ([
            'https://autoconfig.'.$domain.'/mail/config-v1.1.xml',
            'https://'.$domain.'/.well-known/autoconfig/mail/config-v1.1.xml',
        ] as $url) {
            if (! $deadline->allows(SsrfSafeHttpFetcher::MIN_HOP_SECONDS)) {
                return null;
            }
            $set = $this->parser->parse($this->body($url, $deadline), $email, 'autoconfig');
            if ($set !== null) {
                return $set;
            }
        }

        return null;
    }

    private function body(string $url, FetchDeadline $deadline): string
    {
        $host = (string) parse_url($url, PHP_URL_HOST);
        try {
            $response = $this->fetcher->fetch($url, new SafeFetchOptions(
                maxBytes: self::MAX_BYTES,
                maxRedirects: 2,
                timeoutSeconds: self::TIMEOUT_SECONDS,
                connectTimeoutSeconds: self::CONNECT_TIMEOUT_SECONDS,
                headers: ['Accept' => 'application/xml, text/xml'],
                allowedPorts: [443],
                rejectUserInfo: true,
                refuseHost: static fn (string $hop): bool => $hop !== $host,
                refuseUrl: static fn (string $hop): bool => ! str_starts_with(strtolower($hop), 'https://'),
                deadline: $deadline,
            ));
        } catch (SafeFetchException) {
            return '';
        }

        return $response->successful() ? $response->body : '';
    }
}
