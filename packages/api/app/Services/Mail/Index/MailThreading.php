<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

use App\Models\MailAccount;
use App\Models\MailMessage;
use App\Models\MailThread;
use App\Services\Mail\Mime\MimeHeaderValue;

/**
 * Thread assignment from References and In-Reply-To (#401 spec, Threads):
 * a message joins the thread of any indexed message it refers to, else the
 * thread keyed by the root of its references, else its own Message-ID. A
 * message without any of them gets a thread of its own. Threads span the
 * folders of one account.
 */
class MailThreading
{
    public function __construct(private readonly MailChangeLog $log) {}

    /** @return list<string> message ids without angle brackets, as written */
    public static function ids(?string $value): array
    {
        if ($value === null || $value === '') {
            return [];
        }
        $value = MimeHeaderValue::toUtf8($value, 'utf-8');
        preg_match_all('/<([^<>\s]{1,250})>/u', $value, $m);
        $ids = $m[1];
        if ($ids === [] && preg_match('/^\S{1,250}@\S+$/', trim($value)) === 1) {
            $ids = [trim($value)];
        }

        return array_values(array_unique($ids));
    }

    /**
     * @param  list<string>  $references
     * @param  list<string>  $inReplyTo
     * @return array{id: int, created: bool}
     */
    public function threadFor(MailAccount $account, ?string $messageId, array $references, array $inReplyTo): array
    {
        $related = array_values(array_unique([...$inReplyTo, ...array_reverse($references)]));
        if ($related !== []) {
            $lowered = array_map('strtolower', array_slice($related, 0, 100));
            $existing = MailMessage::query()
                ->where('account_id', $account->id)
                ->whereRaw('lower(message_id) in ('.implode(',', array_fill(0, count($lowered), '?')).')', $lowered)
                ->value('thread_id');
            if ($existing !== null) {
                return ['id' => (int) $existing, 'created' => false];
            }
        }
        if ($messageId !== null && $messageId !== '') {
            // A reply indexed before its root: the root joins the reply's thread.
            $child = MailMessage::query()
                ->where('account_id', $account->id)
                ->where(function ($q) use ($messageId): void {
                    $q->where('in_reply_to', 'like', '%<'.$messageId.'>%')->orWhere('references', 'like', '%<'.$messageId.'>%');
                })
                ->value('thread_id');
            if ($child !== null) {
                return ['id' => (int) $child, 'created' => false];
            }
        }
        $root = $references[0] ?? $inReplyTo[0] ?? $messageId;
        $key = $root !== null && $root !== '' ? sha1('m:'.strtolower($root)) : sha1('u:'.bin2hex(random_bytes(8)));
        $thread = MailThread::query()->where('account_id', $account->id)->where('thread_key', $key)->first();
        if ($thread !== null) {
            return ['id' => $thread->id, 'created' => false];
        }
        $thread = MailThread::query()->create(['account_id' => $account->id, 'thread_key' => $key]);
        $this->log->record($account, MailChangeLog::THREAD, $thread->id, MailChangeLog::CREATED);

        return ['id' => $thread->id, 'created' => true];
    }

    /** After a message left $threadId: an empty thread is destroyed, else updated. */
    public function touch(MailAccount $account, int $threadId): void
    {
        if (MailMessage::query()->where('thread_id', $threadId)->exists()) {
            $this->log->record($account, MailChangeLog::THREAD, $threadId, MailChangeLog::UPDATED);

            return;
        }
        MailThread::query()->whereKey($threadId)->delete();
        $this->log->record($account, MailChangeLog::THREAD, $threadId, MailChangeLog::DESTROYED);
    }
}
