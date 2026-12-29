<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * `[COPYUID uidvalidity source-set dest-set]` (RFC 4315 3): the UID each
 * copied or moved message got in the target folder.
 */
final readonly class ImapCopyUid
{
    /**
     * @param  array<int, int>  $uids  source UID => destination UID
     */
    public function __construct(
        public int $uidValidity,
        public array $uids,
    ) {}

    /** Null when the code is absent, malformed, uneven or above the expansion cap. */
    public static function from(ImapResponse $response): ?self
    {
        $code = $response->code('COPYUID');
        if ($code === null || preg_match('/^([1-9]\d{0,9}) (\S+) (\S+)$/', $code, $match) !== 1) {
            return null;
        }
        $source = ImapUidSet::expand($match[2]);
        $target = ImapUidSet::expand($match[3]);
        if ($source === null || $target === null || count($source) !== count($target)) {
            return null;
        }

        return new self((int) $match[1], array_combine($source, $target));
    }
}
