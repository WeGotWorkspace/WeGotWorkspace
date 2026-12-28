<?php

declare(strict_types=1);

namespace App\Services\Imap;

/** `[APPENDUID uidvalidity uid]` (RFC 4315 3): where an appended message landed. */
final readonly class ImapAppendUid
{
    public function __construct(
        public int $uidValidity,
        public int $uid,
    ) {}

    public static function from(ImapResponse $response): ?self
    {
        $code = $response->code('APPENDUID');
        if ($code === null || preg_match('/^([1-9]\d{0,9}) ([1-9]\d{0,9})$/', $code, $match) !== 1) {
            return null;
        }

        return new self((int) $match[1], (int) $match[2]);
    }
}
