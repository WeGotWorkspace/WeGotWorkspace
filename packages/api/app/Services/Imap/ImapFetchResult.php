<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * Messages from a metadata fetch, keyed by UID, and the UIDs the server
 * reported as expunged since the mod-sequence asked for (`VANISHED (EARLIER)`,
 * RFC 7162 3.2.6; only with QRESYNC enabled).
 */
final readonly class ImapFetchResult
{
    /**
     * @param  array<int, ImapMessageMeta>  $messages
     * @param  list<int>  $vanished
     */
    public function __construct(
        public array $messages,
        public array $vanished,
    ) {}
}
