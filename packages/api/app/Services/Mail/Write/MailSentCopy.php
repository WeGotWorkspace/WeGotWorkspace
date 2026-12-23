<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Mail\Sync\MailFreshness;

/**
 * Whether the provider files its own copy of sent mail in Sent (#401). Some do (Gmail and
 * most hosted mail), many do not. The first send from an account looks: is a message with
 * this Message-ID in Sent a moment after SMTP took it? The answer is kept on the account,
 * and a changed server starts over. When the provider files a copy, a client's request to
 * move its own copy to Sent becomes a destroy, so Sent never holds the message twice.
 */
class MailSentCopy
{
    /** Looks after the send, one second apart. */
    private const LOOKS = 3;

    public function __construct(private readonly MailFreshness $freshness) {}

    public function providerFiles(MailAccount $account, MailMessage $sentRow): bool
    {
        if ($account->sent_copy === MailAccount::SENT_COPY_SERVER) {
            return true;
        }
        if ($account->sent_copy === MailAccount::SENT_COPY_APPEND) {
            return false;
        }
        $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->first();
        $messageId = $sentRow->message_id;
        if ($sent === null || $messageId === null || $messageId === '') {
            return false;
        }
        try {
            $found = (bool) $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($sent, $messageId, $sentRow): bool {
                for ($look = 0; $look < self::LOOKS; $look++) {
                    if ($look > 0) {
                        usleep(1_000_000);
                    }
                    $client->select($sent->imap_name, true);
                    $uids = $client->searchHeaderUids('Message-ID', $messageId);
                    // Our own copy, already in Sent, does not count.
                    if ((int) $sentRow->mailbox_id === (int) $sent->id) {
                        $uids = array_values(array_diff($uids, [(int) $sentRow->uid]));
                    }
                    if ($uids !== []) {
                        return true;
                    }
                }

                return false;
            });
        } catch (ImapException) {
            // Not known yet: the next send looks again.
            return false;
        }
        $account->refresh();
        $account->sent_copy = $found ? MailAccount::SENT_COPY_SERVER : MailAccount::SENT_COPY_APPEND;
        $account->save();

        return $found;
    }
}
