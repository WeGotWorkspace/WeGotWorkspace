<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Support\Net\FetchDeadline;

/**
 * Where discovery looks for the servers of an address, in order. Each source
 * runs only when the ones before it led nowhere, so a known provider costs no
 * lookup at all. Every source stays on the domain's own hosts and DNS, or on
 * the bundled {@see MailProviderCatalog}.
 *
 * 1. the bundled catalog, by address domain
 * 2. the domain's autoconfig document
 * 3. RFC 6186 SRV records (`_imaps`, `_imap`, `_submissions`, `_submission`)
 * 4. the bundled catalog, by the domain's MX hosts
 * 5. the same guesses as 6 on the domain the MX hosts belong to, when that is
 *    another domain: a domain hosted at a provider the catalog does not know
 *    (MX `mx1.provider.example` gives `mail.provider.example`, …)
 * 6. guesses: imap. and mail. on 993 then 143; smtp. and mail. on 465 then 587
 */
final class MailCandidateSources
{
    /** @var array<string, list<string>> */
    private array $mx = [];

    public function __construct(
        private readonly MailProviderCatalog $catalog,
        private readonly MailAutoconfigFetcher $autoconfig,
        private readonly MailDnsResolver $dns,
    ) {}

    /** @return \Generator<int, MailCandidateSet> */
    public function for(string $email, FetchDeadline $deadline): \Generator
    {
        $domain = MailDomain::split($email)[1];
        $known = $this->catalog->byDomain($domain);
        if ($known !== null) {
            yield $known->candidates('catalog');
        }
        $autoconfig = $this->autoconfig->fetch($email, $deadline);
        if ($autoconfig !== null) {
            yield $autoconfig;
        }
        $srv = $this->srv($domain);
        if ($srv !== null) {
            yield $srv;
        }
        $hosted = $this->providerByMx($domain);
        if ($hosted !== null && $hosted !== $known) {
            yield $hosted->candidates('mx');
        }
        $provider = $this->mxDomain($domain);
        if ($hosted === null && $provider !== null) {
            yield self::guesses($provider, 'mx-domain');
        }
        yield self::guesses($domain);
    }

    /** The catalog provider of an address, by its domain or the domain's MX hosts. */
    public function provider(string $email): ?MailProvider
    {
        $domain = MailDomain::split($email)[1];

        return $this->catalog->byDomain($domain) ?? $this->providerByMx($domain);
    }

    /** Usual ports on the given hosts (step 2 of the connect dialog). */
    public static function onHosts(string $imapHost, string $smtpHost): MailCandidateSet
    {
        return new MailCandidateSet('hosts', [
            new MailServerCandidate($imapHost, 993, 'ssl'),
            new MailServerCandidate($imapHost, 143, 'starttls'),
        ], [
            new MailServerCandidate($smtpHost, 465, 'ssl'),
            new MailServerCandidate($smtpHost, 587, 'starttls'),
        ]);
    }

    public static function guesses(string $domain, string $source = 'guess'): MailCandidateSet
    {
        return new MailCandidateSet($source, [
            new MailServerCandidate('imap.'.$domain, 993, 'ssl'),
            new MailServerCandidate('mail.'.$domain, 993, 'ssl'),
            new MailServerCandidate('imap.'.$domain, 143, 'starttls'),
            new MailServerCandidate('mail.'.$domain, 143, 'starttls'),
        ], [
            new MailServerCandidate('smtp.'.$domain, 465, 'ssl'),
            new MailServerCandidate('smtp.'.$domain, 587, 'starttls'),
            new MailServerCandidate('mail.'.$domain, 465, 'ssl'),
            new MailServerCandidate('mail.'.$domain, 587, 'starttls'),
        ]);
    }

    private function srv(string $domain): ?MailCandidateSet
    {
        $imap = [
            ...$this->srvCandidates('_imaps._tcp.'.$domain, 'ssl'),
            ...$this->srvCandidates('_imap._tcp.'.$domain, 'starttls'),
        ];
        $smtp = [
            ...$this->srvCandidates('_submissions._tcp.'.$domain, 'ssl'),
            ...$this->srvCandidates('_submission._tcp.'.$domain, 'starttls'),
        ];

        return $imap === [] && $smtp === [] ? null : new MailCandidateSet('srv', $imap, $smtp);
    }

    /** @return list<MailServerCandidate> */
    private function srvCandidates(string $name, string $security): array
    {
        $out = [];
        foreach ($this->dns->srv($name) as $record) {
            $host = rtrim(strtolower($record['target']), '.');
            if (MailDomain::isHostName($host)) {
                $out[] = new MailServerCandidate($host, $record['port'], $security);
            }
        }

        return $out;
    }

    /** The domain the MX hosts belong to, when it is not the address domain itself. */
    private function mxDomain(string $domain): ?string
    {
        $this->mx[$domain] ??= $this->dns->mx($domain);
        foreach ($this->mx[$domain] as $mx) {
            $parent = MailDomain::parentOf($mx);
            if (MailDomain::isHostName($parent) && $parent !== MailDomain::parentOf($domain)) {
                return $parent;
            }
        }

        return null;
    }

    private function providerByMx(string $domain): ?MailProvider
    {
        $this->mx[$domain] ??= $this->dns->mx($domain);

        return $this->catalog->byMx($this->mx[$domain]);
    }
}
