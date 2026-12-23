<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Mail\Sync\MailImapPool;

/**
 * Streams message bytes from IMAP for an index row: the whole message for
 * Email/get bodies, also for a download of one of its parts. Nothing is stored. A row
 * whose folder changed UIDVALIDITY since it was indexed is not served.
 */
class MailMessageSource
{
    /** Largest message whose body Email/get reads in one fetch. */
    public const MAX_MESSAGE_BYTES = 26_214_400;

    public function __construct(private readonly MailImapPool $pool) {}

    public function raw(MailAccount $account, MailMessage $row): ?string
    {
        if ($row->size > self::MAX_MESSAGE_BYTES) {
            return null;
        }
        $client = $this->selected($account, $row);

        return $client === null ? null : $client->largeMessage($row->uid, self::MAX_MESSAGE_BYTES);
    }

    private function selected(MailAccount $account, MailMessage $row): ?ImapClient
    {
        $mailbox = MailMailbox::query()->find($row->mailbox_id);
        if ($mailbox === null) {
            return null;
        }
        $client = $this->pool->client($account);
        $status = $client->select($mailbox->imap_name, true);
        if ($mailbox->uidvalidity !== null && $status->uidValidity !== $mailbox->uidvalidity) {
            return null;
        }

        return $client;
    }
}
