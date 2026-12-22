<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * The state SELECT or EXAMINE reports (RFC 3501 6.3.1, RFC 7162 3.1.2).
 * `highestModSeq` is null when the server has no CONDSTORE for this folder
 * (`NOMODSEQ`, or the extension is not offered).
 */
final readonly class ImapMailboxStatus
{
    public function __construct(
        public int $uidValidity,
        public ?int $uidNext,
        public int $exists,
        public ?int $highestModSeq,
        public bool $readOnly,
    ) {}
}
