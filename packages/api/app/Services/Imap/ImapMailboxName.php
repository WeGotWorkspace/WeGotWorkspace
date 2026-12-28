<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * Mailbox names on the wire are modified UTF-7 (RFC 3501 5.1.3); in PHP
 * they are UTF-8. A literal `&` must go out as `&-`.
 */
final class ImapMailboxName
{
    /** Longest folder name accepted, in bytes as UTF-8. */
    public const MAX_BYTES = 1024;

    /** The quoted wire form of a UTF-8 name. */
    public static function quoted(string $name): string
    {
        if ($name === '' || strlen($name) > self::MAX_BYTES || ! mb_check_encoding($name, 'UTF-8') || preg_match('/[\x00-\x1f\x7f]/', $name) === 1) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'The folder name contains characters IMAP cannot send.');
        }
        if (strcasecmp($name, 'INBOX') === 0) {
            return '"INBOX"';
        }
        $wire = preg_match('/[&\x80-\xff]/', $name) === 1 ? mb_convert_encoding($name, 'UTF7-IMAP', 'UTF-8') : $name;

        return ImapConnection::quote($wire);
    }

    /** A listed name as UTF-8; null when it is not valid. */
    public static function decode(string $name): ?string
    {
        if (! str_contains($name, '&')) {
            return preg_match('/[\x00-\x1f\x7f-\xff]/', $name) === 1 ? null : $name;
        }
        $decoded = mb_convert_encoding($name, 'UTF-8', 'UTF7-IMAP');

        return mb_check_encoding($decoded, 'UTF-8') && preg_match('/[\x00-\x1f]/', $decoded) !== 1 ? $decoded : null;
    }
}
