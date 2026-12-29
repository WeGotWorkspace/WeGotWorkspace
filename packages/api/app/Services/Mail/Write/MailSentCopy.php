<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Mail\Sync\MailFreshness;
use Illuminate\Support\Facades\Cache;

/**
 * Whether the provider filed its own copy of a sent message in Sent (#401). Some do (Gmail and
 * most hosted mail), many do not. A client's move of its own copy to Sent becomes a destroy
 * only when the provider's copy of *this* message is found there (by Message-ID), so a wrong
 * guess can never leave Sent without the message.
 *
 * The account remembers what the looks found. "We append" skips the look from then on
 * (at worst Sent holds the message twice); it is set only after several sends in a row whose
 * look found nothing, as a provider may file its copy later than one look lasts. "The provider files it" still looks every time, and
 * a look that finds nothing puts the account back to unknown, so the next send looks afresh.
 */
class MailSentCopy
{
    /** Looks after the send, one second apart. */
    private const LOOKS = 3;

    /** Sends in a row whose look found no provider copy before the account is taken as "we append". */
    private const MISSES_TO_APPEND = 3;

    private const MISSES_TTL_SECONDS = 2_592_000;

    public function __construct(private readonly MailFreshness $freshness) {}

    /** True only when the provider's own copy of $sentRow's message is in Sent now. */
    public function providerFiled(MailAccount $account, MailMessage $sentRow): bool
    {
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
            // Not known: keep our copy (at worst twice in Sent), and look again next time.
            return false;
        }
        $account->refresh();
        $was = $account->sent_copy;
        $misses = 'mail-sent-copy-misses:'.$account->id;
        if ($found) {
            Cache::forget($misses);
            $account->sent_copy = MailAccount::SENT_COPY_SERVER;
        } elseif ($was === MailAccount::SENT_COPY_SERVER) {
            $account->sent_copy = MailAccount::SENT_COPY_UNKNOWN;
        } else {
            // A provider may file its copy later than the look lasts: "append" only after several misses.
            Cache::add($misses, 0, self::MISSES_TTL_SECONDS);
            $account->sent_copy = (int) Cache::increment($misses) >= self::MISSES_TO_APPEND ? MailAccount::SENT_COPY_APPEND : MailAccount::SENT_COPY_UNKNOWN;
        }
        if ($account->sent_copy !== $was) {
            $account->save();
        }

        return $found;
    }

    /** Whether Sent already holds a message with $messageId (a retried APPEND must not double it). */
    public function inSent(MailAccount $account, MailMailbox $sent, string $messageId): bool
    {
        try {
            return (bool) $this->freshness->write($account, static function (MailAccount $fresh, ImapClient $client) use ($sent, $messageId): bool {
                $client->select($sent->imap_name, true);

                return $client->searchHeaderUids('Message-ID', $messageId) !== [];
            });
        } catch (ImapException) {
            return false;
        }
    }
}
