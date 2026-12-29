<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/**
 * A mail provider from the bundled catalog. `appPasswordHelpUrl` is set for
 * providers that refuse the account password over IMAP and want an app password.
 * `passwordLogin` is false for a provider that takes no password over IMAP at all
 * (Microsoft): discovery then says so without sending the password anywhere.
 */
final readonly class MailProvider
{
    /**
     * @param  list<string>  $domains  address domains of the provider itself
     * @param  list<string>  $mxSuffixes  MX host suffixes of domains it hosts
     */
    public function __construct(
        public string $id,
        public string $name,
        public array $domains,
        public array $mxSuffixes,
        public MailServerCandidate $imap,
        public MailServerCandidate $smtp,
        public ?string $appPasswordHelpUrl = null,
        public bool $passwordLogin = true,
    ) {}

    public function candidates(string $source): MailCandidateSet
    {
        return new MailCandidateSet($source, [$this->imap], [$this->smtp], $this);
    }
}
