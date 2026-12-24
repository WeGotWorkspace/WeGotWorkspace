<?php

declare(strict_types=1);

namespace App\Services\Mail\Later;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Models\MailScheduledSend;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Sync\MailFreshness;
use App\Services\Mail\Write\MailSetException;

/**
 * Send later on the server (#401): a draft in Drafts with the Email property
 * `sendAt`. The draft stays at the provider as it is; the time is kept here by
 * its Message-ID. The per-minute task ({@see MailDueWork}) sends it when due,
 * with no browser open. Clearing `sendAt` (or deleting the draft) cancels it.
 */
final class MailScheduledSends
{
    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailChangeLog $log,
    ) {}

    /** Schedule the draft $row for $sendAt (Unix seconds), or cancel (null). */
    public function set(MailAccount $account, string $username, MailMessage $row, ?int $sendAt): void
    {
        if ($sendAt !== null) {
            $drafts = MailMailbox::query()->where('account_id', $account->id)->where('role', 'drafts')->value('id');
            if ($drafts === null || (int) $drafts !== $row->mailbox_id
                || ! in_array('$draft', MailKeywords::decode($row->keywords), true)) {
                throw MailSetException::invalid('Only a draft in Drafts can be sent later.', ['sendAt']);
            }
        }
        if ($row->message_id === null || $row->message_id === '') {
            if ($sendAt === null) {
                return;
            }
            throw MailSetException::invalid('A message sent later needs a Message-ID.', ['sendAt']);
        }
        $this->freshness->indexWrite($account, function (MailAccount $fresh) use ($username, $row, $sendAt): void {
            $current = MailScheduledSend::query()->where('account_id', $fresh->id)->where('message_id', $row->message_id)->first();
            if ($current !== null && in_array($current->state, [MailScheduledSend::SENDING, MailScheduledSend::SUBMITTED], true)) {
                throw new MailSetException('forbidden', 'This message is being sent.');
            }
            if ($sendAt === null) {
                if ($current === null) {
                    return;
                }
                $current->delete();
            } else {
                MailScheduledSend::query()->updateOrCreate(
                    ['account_id' => $fresh->id, 'message_id' => $row->message_id],
                    [
                        'username' => $username,
                        'send_at' => $sendAt,
                        'state' => MailScheduledSend::PENDING,
                        'next_attempt_at' => $sendAt,
                        'attempts' => 0,
                        'claimed_at' => null,
                        'last_error' => null,
                    ],
                );
            }
            $this->log->record($fresh, MailChangeLog::EMAIL, $row->id, MailChangeLog::UPDATED);
        });
    }

    /**
     * A message that went out but whose move or APPEND to Sent failed: the per-minute task files it
     * ({@see MailDueWork}, the same step as after a scheduled send). Keyed by Message-ID, so
     * it is filed once; a copy that already left Drafts is simply forgotten.
     */
    public function fileLater(MailAccount $account, string $username, MailMessage $row): bool
    {
        if ($row->message_id === null || $row->message_id === '') {
            return false;
        }
        $now = time();
        $this->freshness->indexWrite($account, static function (MailAccount $fresh) use ($username, $row, $now): void {
            MailScheduledSend::query()->updateOrCreate(
                ['account_id' => $fresh->id, 'message_id' => $row->message_id],
                [
                    'username' => $username,
                    'send_at' => $now,
                    'state' => MailScheduledSend::SUBMITTED,
                    'next_attempt_at' => $now,
                    'attempts' => 0,
                    'claimed_at' => null,
                    'last_error' => 'sent_copy',
                ],
            );
        });

        return true;
    }

    /**
     * @param  list<string>  $messageIds
     * @return array<string, int> Message-ID => send at, for sends still waiting
     */
    public static function forMessageIds(int $accountId, array $messageIds): array
    {
        if ($messageIds === []) {
            return [];
        }

        return MailScheduledSend::query()->where('account_id', $accountId)->whereIn('message_id', $messageIds)
            ->whereIn('state', [MailScheduledSend::PENDING, MailScheduledSend::SENDING])
            ->pluck('send_at', 'message_id')->map(static fn (mixed $v): int => (int) $v)->all();
    }
}
