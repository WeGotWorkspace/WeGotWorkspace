<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

/** The servers one discovery source suggests for a domain, best first. */
final readonly class MailCandidateSet
{
    /**
     * @param  list<MailServerCandidate>  $imap
     * @param  list<MailServerCandidate>  $smtp
     */
    public function __construct(
        public string $source,
        public array $imap,
        public array $smtp,
        public ?MailProvider $provider = null,
    ) {}
}
