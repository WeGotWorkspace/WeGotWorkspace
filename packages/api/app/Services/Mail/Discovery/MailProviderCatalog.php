<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/**
 * A small curated list of mail providers, bundled with the server. Discovery
 * matches an address domain or the domain's MX hosts against it; it never asks
 * a third party (such as Thunderbird's ISPDB) which provider hosts a domain.
 * Four providers here want an app password instead of the account password.
 * Microsoft (Outlook.com, Hotmail, Live and Microsoft 365 domains, found by MX)
 * takes no password over IMAP: it needs signing in through Microsoft, which
 * comes later, so discovery answers `notSupported` for it.
 */
final class MailProviderCatalog
{
    /** @var list<MailProvider>|null */
    private ?array $providers = null;

    public function byDomain(string $domain): ?MailProvider
    {
        $domain = strtolower($domain);
        foreach ($this->all() as $provider) {
            if (in_array($domain, $provider->domains, true)) {
                return $provider;
            }
        }

        return null;
    }

    /** @param  list<string>  $mxHosts */
    public function byMx(array $mxHosts): ?MailProvider
    {
        foreach ($mxHosts as $mx) {
            $mx = rtrim(strtolower($mx), '.');
            foreach ($this->all() as $provider) {
                foreach ($provider->mxSuffixes as $suffix) {
                    if ($mx === $suffix || str_ends_with($mx, '.'.$suffix)) {
                        return $provider;
                    }
                }
            }
        }

        return null;
    }

    /** @return list<MailProvider> */
    public function all(): array
    {
        return $this->providers ??= [
            new MailProvider(
                'google',
                'Gmail',
                ['gmail.com', 'googlemail.com'],
                ['google.com', 'googlemail.com'],
                new MailServerCandidate('imap.gmail.com', 993, 'ssl'),
                new MailServerCandidate('smtp.gmail.com', 465, 'ssl'),
                'https://support.google.com/accounts/answer/185833',
            ),
            new MailProvider(
                'icloud',
                'iCloud Mail',
                ['icloud.com', 'me.com', 'mac.com'],
                ['mail.icloud.com'],
                new MailServerCandidate('imap.mail.me.com', 993, 'ssl'),
                new MailServerCandidate('smtp.mail.me.com', 587, 'starttls'),
                'https://support.apple.com/en-us/102654',
            ),
            new MailProvider(
                'microsoft',
                'Outlook.com',
                ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'live.nl'],
                ['protection.outlook.com'],
                new MailServerCandidate('outlook.office365.com', 993, 'ssl'),
                new MailServerCandidate('smtp-mail.outlook.com', 587, 'starttls'),
                passwordLogin: false,
            ),
            new MailProvider(
                'yahoo',
                'Yahoo Mail',
                ['yahoo.com', 'ymail.com', 'rocketmail.com'],
                ['yahoodns.net'],
                new MailServerCandidate('imap.mail.yahoo.com', 993, 'ssl'),
                new MailServerCandidate('smtp.mail.yahoo.com', 465, 'ssl'),
                'https://help.yahoo.com/kb/SLN15241.html',
            ),
            new MailProvider(
                'fastmail',
                'Fastmail',
                ['fastmail.com', 'fastmail.fm'],
                ['messagingengine.com'],
                new MailServerCandidate('imap.fastmail.com', 993, 'ssl'),
                new MailServerCandidate('smtp.fastmail.com', 465, 'ssl'),
                'https://www.fastmail.help/hc/en-us/articles/360058752854',
            ),
        ];
    }
}
