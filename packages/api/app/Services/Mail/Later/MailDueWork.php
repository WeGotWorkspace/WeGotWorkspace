<?php

declare(strict_types=1);

namespace App\Services\Mail\Later;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\MailScheduledSend;
use App\Models\MailSnooze;
use App\Services\Imap\ImapException;
use App\Services\Jmap\Methods\EmailSubmissionSetMethod;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\MailAccountAccess;
use App\Services\Mail\MailAccountStore;
use App\Services\Mail\MailSmtpException;
use App\Services\Mail\Sync\MailFreshness;
use App\Services\Mail\Sync\MailImapPool;
use App\Services\Mail\Write\MailEmailSet;
use App\Services\Mail\Write\MailSentCopy;
use App\Services\Mail\Write\MailSetException;
use App\Services\Mail\Write\MailWriter;
use Illuminate\Support\Facades\Log;

/**
 * What snooze and send later need a clock for (`wgw:mail:due`, every minute,
 * next to the mail fetch). Works with no browser open.
 *
 * - A snooze whose time has passed: the thread's newest message turns unread
 *   and the thread's Emails change, so the doorbell rings and open apps list
 *   it again. Hiding and showing need no tick; clients compare the time.
 * - A draft whose send time has come is sent exactly once. A run first claims
 *   the row (pending → sending, one UPDATE that only one run can win), sends
 *   it, and marks it submitted before anything else; only then is the draft
 *   filed in Sent (or removed when the provider files its own copy). A run
 *   that dies after the SMTP server took the message leaves it submitted, and
 *   the next run only files it. A run that dies during the SMTP exchange
 *   leaves it sending: that one is never sent again (the draft stays, marked
 *   failed), because sending twice is worse than asking the user to look.
 * - A send that fails for a passing reason stays due and backs off; a wrong
 *   password marks the account as needing attention, which Settings shows. A
 *   refusal that sending again will not fix leaves the draft in Drafts.
 */
final class MailDueWork
{
    public const MAX_SNOOZES = 200;

    public const MAX_SENDS = 25;

    /** A claim older than this was left by a run that died while sending. */
    public const STALE_SECONDS = 600;

    /** Tries of a send that keeps failing for a passing reason (about a day with the backoff). */
    public const MAX_ATTEMPTS = 30;

    /** Longest wait between two tries of a send. */
    public const MAX_BACKOFF_SECONDS = 3600;

    /** Refusals that sending again will not fix. */
    private const PERMANENT = ['invalidRecipients', 'noRecipients', 'tooManyRecipients', 'invalidEmail', 'invalidProperties', 'tooLarge', 'forbiddenFrom'];

    public function __construct(
        private readonly MailSnoozes $snoozes,
        private readonly MailFreshness $freshness,
        private readonly MailWriter $writer,
        private readonly MailEmailSet $emailSet,
        private readonly EmailSubmissionSetMethod $submission,
        private readonly MailAccountAccess $access,
        private readonly MailAccountStore $store,
        private readonly MailSentCopy $sentCopy,
        private readonly MailChangeLog $log,
        private readonly MailImapPool $pool,
    ) {}

    /** @return array{woken: int, sent: int} */
    public function run(?int $now = null): array
    {
        $now ??= time();
        try {
            return ['woken' => $this->wake($now), 'sent' => $this->send($now)];
        } finally {
            $this->pool->closeAll();
        }
    }

    private function wake(int $now): int
    {
        $woken = 0;
        $due = MailSnooze::query()->where('woken', false)->where('snoozed_until', '<=', $now)
            ->orderBy('snoozed_until')->limit(self::MAX_SNOOZES)->get();
        foreach ($due as $snooze) {
            if (MailSnooze::query()->where('id', $snooze->id)->where('woken', false)->update(['woken' => true]) !== 1) {
                continue;
            }
            $account = MailAccount::query()->find($snooze->account_id);
            if ($account === null) {
                continue;
            }
            $woken++;
            $newest = $this->newestReceived($account, $snooze->thread_id);
            $keywords = $newest !== null ? MailKeywords::decode($newest->keywords) : [];
            if ($newest !== null && $account->status === MailAccount::STATUS_OK && in_array('$seen', $keywords, true)) {
                try {
                    $this->writer->setKeywords($account, $newest, array_values(array_diff($keywords, ['$seen'])));
                } catch (ImapException|MailSetException) {
                    // It comes back read; the next sync shows the provider's flags.
                }
            }
            try {
                $this->freshness->indexWrite($account, fn (MailAccount $fresh) => $this->snoozes->touchThread($fresh, $snooze->thread_id));
            } catch (ImapException) {
                // The account is busy: the run goes on; open apps see it at their next sync.
            }
        }

        return $woken;
    }

    /** The thread's newest message outside Sent and Drafts. */
    private function newestReceived(MailAccount $account, int $threadId): ?MailMessage
    {
        $own = MailMailbox::query()->where('account_id', $account->id)->whereIn('role', ['sent', 'drafts'])->pluck('id')->all();

        return MailMessage::query()->where('account_id', $account->id)->where('thread_id', $threadId)
            ->whereNotIn('mailbox_id', $own)->orderByDesc('received_at')->orderByDesc('id')->first();
    }

    private function send(int $now): int
    {
        $this->settleStale($now);
        foreach (MailScheduledSend::query()->where('state', MailScheduledSend::SUBMITTED)->limit(self::MAX_SENDS)->get() as $row) {
            $this->file($row);
        }
        $sent = 0;
        $due = MailScheduledSend::query()->where('state', MailScheduledSend::PENDING)->where('next_attempt_at', '<=', $now)
            ->orderBy('next_attempt_at')->limit(self::MAX_SENDS)->get();
        foreach ($due as $row) {
            $account = MailAccount::query()->find($row->account_id);
            if ($account === null) {
                $row->delete();

                continue;
            }
            if ($account->status !== MailAccount::STATUS_OK) {
                // Stays due: it goes out once the owner fixed the password in Settings.
                continue;
            }
            $claimed = MailScheduledSend::query()->where('id', $row->id)->where('state', MailScheduledSend::PENDING)
                ->update(['state' => MailScheduledSend::SENDING, 'claimed_at' => $now, 'attempts' => $row->attempts + 1]);
            if ($claimed !== 1) {
                continue;
            }
            $row->refresh();
            if ($this->sendOne($account, $row, $now)) {
                $sent++;
            }
        }

        return $sent;
    }

    private function sendOne(MailAccount $account, MailScheduledSend $row, int $now): bool
    {
        $mayUse = false;
        foreach ($this->access->usableAccounts($row->username) as $usable) {
            $mayUse = $mayUse || $usable['account']->id === $account->id;
        }
        if (! $mayUse) {
            $this->fail($account, $row, 'forbidden');

            return false;
        }
        $draft = $this->draft($account, $row->message_id);
        if ($draft === null) {
            // Deleted, or sent by hand: nothing left to send.
            $row->delete();

            return false;
        }
        try {
            $this->submission->deliver($account, $draft, null, true);
        } catch (MailSetException $e) {
            if (in_array($e->type, self::PERMANENT, true)) {
                $this->fail($account, $row, $e->type);

                return false;
            }
            // A wrong password waits for the person (the account shows it), however long that takes.
            $authFailed = str_contains($e->getMessage(), MailSmtpException::AUTH_FAILED);
            if (! $authFailed && $row->attempts >= self::MAX_ATTEMPTS) {
                $this->fail($account, $row, 'gaveUp');

                return false;
            }
            if ($authFailed) {
                $this->store->markNeedsAttention($account, MailSmtpException::AUTH_FAILED);
            }
            $row->state = MailScheduledSend::PENDING;
            $row->claimed_at = null;
            $row->last_error = $e->type;
            $row->next_attempt_at = $now + min(self::MAX_BACKOFF_SECONDS, 60 * 2 ** max(0, $row->attempts - 1));
            $row->save();
            Log::warning('Scheduled mail send failed; it stays due.', ['account' => $account->id, 'type' => $e->type, 'attempts' => $row->attempts]);

            return false;
        }
        // The SMTP server took it: from here on it is never sent again.
        $row->state = MailScheduledSend::SUBMITTED;
        $row->save();
        $this->file($row);

        return true;
    }

    /**
     * File a submitted draft in Sent (or remove it once the provider's own copy is there), then
     * forget the row. Also the retry for an immediate send whose move or APPEND to Sent failed.
     */
    private function file(MailScheduledSend $row): void
    {
        $account = MailAccount::query()->find($row->account_id);
        if ($account === null) {
            $row->delete();

            return;
        }
        $draft = $this->draft($account, $row->message_id);
        if ($draft !== null) {
            if ($account->status !== MailAccount::STATUS_OK) {
                return;
            }
            $id = MailJmapIds::id(MailJmapIds::EMAIL, $draft->id);
            $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->first();
            if ($sent === null) {
                // No Sent folder: the sent message stays where it is, marked sent so it is not sent twice.
                $result = $this->emailSet->run($row->username, $account, ['update' => [$id => ['keywords/$draft' => null, 'keywords/$seen' => true]]]);
                if (($result['notUpdated'] ?? []) === []) {
                    $row->delete();
                }

                return;
            }
            // Removed only when the provider's own copy of this message is in Sent.
            $args = $this->sentCopy->providerFiled($account, $draft)
                ? ['destroy' => [$id]]
                : ['update' => [$id => [
                    'mailboxIds' => [MailJmapIds::id(MailJmapIds::MAILBOX, $sent->id) => true],
                    'keywords/$draft' => null,
                    'keywords/$seen' => true,
                ]]];
            $result = $this->emailSet->run($row->username, $account, $args);
            $failed = array_filter([...array_values($result['notUpdated'] ?? []), ...array_values($result['notDestroyed'] ?? [])],
                static fn (array $error): bool => ($error['type'] ?? '') !== 'notFound');
            if ($failed !== []) {
                // The next run files it; the message went out already.
                return;
            }
        }
        $row->delete();
    }

    /** Claims left by a run that died while sending: failed, never sent a second time; the draft stays. */
    private function settleStale(int $now): void
    {
        $stale = MailScheduledSend::query()->where('state', MailScheduledSend::SENDING)
            ->where('claimed_at', '<', $now - self::STALE_SECONDS)->limit(self::MAX_SENDS)->get();
        foreach ($stale as $row) {
            $account = MailAccount::query()->find($row->account_id);
            if ($account === null) {
                $row->delete();

                continue;
            }
            $this->fail($account, $row, 'uncertain');
        }
    }

    private function fail(MailAccount $account, MailScheduledSend $row, string $reason): void
    {
        $row->state = MailScheduledSend::FAILED;
        $row->last_error = $reason;
        $row->save();
        Log::warning('Scheduled mail send gave up; the draft stays in Drafts.', ['account' => $account->id, 'reason' => $reason]);
        $draft = $this->draft($account, $row->message_id);
        if ($draft !== null) {
            try {
                $this->freshness->indexWrite($account, fn (MailAccount $fresh) => $this->log->record($fresh, MailChangeLog::EMAIL, $draft->id, MailChangeLog::UPDATED));
            } catch (ImapException) {
                // The account is busy: the draft shows without its time at the next change.
            }
        }
    }

    /** The draft with this Message-ID in the account's Drafts. */
    private function draft(MailAccount $account, string $messageId): ?MailMessage
    {
        $drafts = MailMailbox::query()->where('account_id', $account->id)->where('role', 'drafts')->value('id');
        if ($drafts === null) {
            return null;
        }

        return MailMessage::query()->where('account_id', $account->id)->where('mailbox_id', $drafts)
            ->where('message_id', $messageId)->orderBy('id')->first();
    }
}
