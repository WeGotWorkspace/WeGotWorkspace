<?php

declare(strict_types=1);

namespace Tests\Support;

/**
 * What `docker/dovecot/seed.sh` writes for each user, for assertions. Both
 * users get the same layout; the other user is the correspondent. Keep in
 * step with seed.sh and packages/api/docs/mail/imap-test-server.md.
 */
final class ImapTestSeed
{
    /** Folder => UIDVALIDITY, the same on every start. LIST order is not guaranteed. */
    public const UIDVALIDITY = [
        'INBOX' => 1765000001,
        'Sent' => 1765000002,
        'Drafts' => 1765000003,
        'Trash' => 1765000004,
        'Junk' => 1765000005,
        'Archive' => 1765000006,
        'Projects' => 1765000007,
        'Projects/Clients' => 1765000008,
    ];

    /** Folder => SPECIAL-USE attribute, lower-case as the IMAP client's folder list gives it. */
    public const SPECIAL_USE = [
        'Sent' => '\\sent',
        'Drafts' => '\\drafts',
        'Trash' => '\\trash',
        'Junk' => '\\junk',
        'Archive' => '\\archive',
    ];

    public const DELIMITER = '/';

    /** Folder => message count. */
    public const EXISTS = [
        'INBOX' => 6,
        'Sent' => 1,
        'Drafts' => 1,
        'Trash' => 1,
        'Junk' => 1,
        'Archive' => 1,
        'Projects' => 0,
        'Projects/Clients' => 1,
    ];

    /** INBOX UIDs. */
    public const INBOX_THREAD_FIRST = 1;

    public const INBOX_THREAD_REPLY = 2;

    /** \Flagged, not \Seen. */
    public const INBOX_FLAGGED_UNREAD = 3;

    /** text/html only. */
    public const INBOX_HTML_ONLY = 4;

    /** multipart/alternative, not \Seen. */
    public const INBOX_ALTERNATIVE = 5;

    /** Over 1 MB (multipart/mixed with a base64 attachment). */
    public const INBOX_LARGE = 6;

    public const LARGE_MIN_BYTES = 1_048_576;

    /** Sent UID 1 answers INBOX UID 1; INBOX UID 2 answers it. */
    public const SENT_THREAD_ANSWER = 1;

    /** INTERNALDATE of INBOX UID 1; other messages are offset by the hours passed to add_message in seed.sh. */
    public const BASE_DATE = '2026-12-01T09:00:00+00:00';

    /**
     * Message-ID of thread message 1, 2 or 3, with angle brackets.
     * 1 and 3 are in INBOX, 2 in Sent.
     */
    public static function threadMessageId(ImapTestAccount $account, int $position): string
    {
        return '<wgw-seed-thread-'.$position.'.'.$account->login.'>';
    }
}
