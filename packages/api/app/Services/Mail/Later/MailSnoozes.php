<?php

declare(strict_types=1);

namespace App\Services\Mail\Later;

use App\Models\MailAccount;
use App\Models\MailMessage;
use App\Models\MailSnooze;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Sync\MailFreshness;

/**
 * Snooze on the server (#401): one row per thread of a mail account, so every
 * device and every member of a Team mailbox sees the same snooze, and a reload
 * keeps it. Through JMAP it is the Email property `snoozedUntil`, the same on
 * every Email of the thread; setting it on one Email snoozes the thread.
 *
 * Coming back needs no job: a client hides a thread only while `snoozedUntil`
 * lies ahead. The per-minute task ({@see MailDueWork}) only marks the thread
 * unread once the time has passed and rings the doorbell. The past time stays,
 * so the app can list the thread as new from that moment.
 */
final class MailSnoozes
{
    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailChangeLog $log,
    ) {}

    /** Snooze the thread of $row until $until (Unix seconds), or end its snooze (null). */
    public function set(MailAccount $account, MailMessage $row, ?int $until): void
    {
        $this->freshness->indexWrite($account, function (MailAccount $fresh) use ($row, $until): void {
            $current = MailSnooze::query()->where('thread_id', $row->thread_id)->first();
            if ($until === null) {
                if ($current === null) {
                    return;
                }
                $current->delete();
            } else {
                if ($current !== null && $current->snoozed_until === $until && ! $current->woken) {
                    return;
                }
                MailSnooze::query()->updateOrCreate(
                    ['thread_id' => $row->thread_id],
                    ['account_id' => $fresh->id, 'snoozed_until' => $until, 'woken' => false],
                );
            }
            $this->touchThread($fresh, $row->thread_id);
        });
    }

    /** Every Email of the thread changed: `Email/changes` hands the new `snoozedUntil` out. */
    public function touchThread(MailAccount $account, int $threadId): void
    {
        $ids = MailMessage::query()->where('account_id', $account->id)->where('thread_id', $threadId)->pluck('id');
        foreach ($ids as $id) {
            $this->log->record($account, MailChangeLog::EMAIL, (int) $id, MailChangeLog::UPDATED);
        }
    }

    /**
     * @param  list<int>  $threadIds
     * @return array<int, int> thread id => snoozed until
     */
    public static function forThreads(int $accountId, array $threadIds): array
    {
        if ($threadIds === []) {
            return [];
        }

        return MailSnooze::query()->where('account_id', $accountId)->whereIn('thread_id', $threadIds)
            ->pluck('snoozed_until', 'thread_id')->map(static fn (mixed $v): int => (int) $v)->all();
    }
}
