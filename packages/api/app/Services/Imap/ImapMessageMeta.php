<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * What a metadata UID FETCH returns for one message: no body. Items the
 * server did not send are null; `headers` is null when none were asked.
 */
final readonly class ImapMessageMeta
{
    /**
     * @param  list<string>  $flags  as sent (`\Seen`, `$Forwarded`, …); compare case-insensitively
     */
    public function __construct(
        public int $uid,
        public array $flags,
        public ?\DateTimeImmutable $internalDate,
        public ?int $size,
        public ?int $modSeq,
        public ?MailHeaders $headers,
    ) {}

    public function hasFlag(string $flag): bool
    {
        foreach ($this->flags as $own) {
            if (strcasecmp($own, $flag) === 0) {
                return true;
            }
        }

        return false;
    }
}
