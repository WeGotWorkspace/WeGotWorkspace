<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapException;
use App\Services\Mail\Sync\MailFreshness;

/**
 * Makes stored list previews again (#401). They used to come from a cut-off `<style>` block,
 * comments, a text part that was HTML or a body still quoted-printable. Rows whose line may be
 * such are marked (preview NULL, a data migration does it once); the fetcher's index turn then
 * makes them again from the same first bytes the indexer reads, and logs each row as updated
 * so open apps pick up the new line.
 */
final class MailPreviewRepair
{
    private const CHUNK = 200;

    public function __construct(
        private readonly MailMessageIndexer $indexer,
        private readonly MailFreshness $freshness,
        private readonly MailChangeLog $log,
    ) {}

    /**
     * Mark the rows whose preview may be CSS, markup or still encoded: preview NULL, to be made
     * again. All accounts, or one.
     *
     * @return int rows marked
     */
    public function markSuspects(?int $accountId = null): int
    {
        return MailMessage::query()
            ->when($accountId !== null, fn ($query) => $query->where('account_id', $accountId))
            ->whereNotNull('preview')
            ->where(static function ($query): void {
                $query->where('preview', '')
                    ->orWhere('preview', 'like', '%<%')
                    ->orWhere('preview', 'like', '%{%')
                    ->orWhere('preview', 'like', '%&%;%')
                    ->orWhere('preview', 'like', '%=%')
                    ->orWhere('preview', 'like', '%-->%')
                    ->orWhere('preview', 'like', '%'."\u{200C}".'%');
            })
            ->update(['preview' => null]);
    }

    /**
     * Make the marked previews of $account again, until $deadline (microtime).
     *
     * @return bool whether marked rows are left
     */
    public function fill(MailAccount $account, ImapClient $client, float $deadline = INF): bool
    {
        $mailboxIds = MailMessage::query()
            ->where('account_id', $account->id)
            ->whereNull('preview')
            ->distinct()
            ->pluck('mailbox_id');
        foreach ($mailboxIds as $mailboxId) {
            $mailbox = MailMailbox::query()->whereKey($mailboxId)->first();
            if ($mailbox === null) {
                continue;
            }
            $selected = false;
            while (microtime(true) < $deadline) {
                $rows = MailMessage::query()
                    ->where('mailbox_id', $mailbox->id)
                    ->whereNull('preview')
                    ->orderByDesc('received_at')
                    ->limit(self::CHUNK)
                    ->get(['id', 'uid']);
                if ($rows->isEmpty()) {
                    break;
                }
                if (! $selected) {
                    try {
                        $client->select($mailbox->imap_name, true);
                    } catch (ImapException $exception) {
                        if ($exception->errorCode !== ImapException::FOLDER_MISSING) {
                            throw $exception;
                        }
                        // Listed but refused (or gone): an empty line, so the rows stop counting as pending.
                        MailMessage::query()->where('mailbox_id', $mailbox->id)->whereNull('preview')->update(['preview' => '']);
                        break;
                    }
                    $selected = true;
                }
                $this->remake($account, $client, $rows->keyBy('uid')->all());
            }
            if (microtime(true) >= $deadline) {
                break;
            }
        }

        return $this->pending($account);
    }

    /** Whether $account has previews marked to be made again. */
    public function pending(MailAccount $account): bool
    {
        return MailMessage::query()->where('account_id', $account->id)->whereNull('preview')->exists();
    }

    /**
     * Mark and make again every suspect preview of $account now (the artisan command).
     *
     * @return int rows marked
     */
    public function repair(MailAccount $account): int
    {
        $marked = $this->markSuspects($account->id);
        $ran = $this->freshness->withLock($account, true, function (MailAccount $fresh, ImapClient $client): void {
            $this->fill($fresh, $client);
        });

        // Account busy or not OK: the rows stay marked, the fetcher makes them again later.
        return $ran ? $marked : 0;
    }

    /** @param  array<int, MailMessage>  $byUid */
    private function remake(MailAccount $account, ImapClient $client, array $byUid): void
    {
        $metas = $client->fetchMeta(implode(',', array_keys($byUid)), ['CONTENT-TYPE', 'CONTENT-TRANSFER-ENCODING'])->messages;
        $heads = $this->indexer->heads($client, $metas);
        foreach ($byUid as $uid => $row) {
            $meta = $metas[$uid] ?? null;
            // Gone from the server since: an empty line, so the row is not asked for again.
            $preview = $meta === null ? '' : MailMessageIndexer::previewOf($meta, $heads[$uid] ?? '')[0];
            MailMessage::query()->whereKey($row->id)->update(['preview' => $preview]);
            $this->log->record($account, MailChangeLog::EMAIL, (int) $row->id, MailChangeLog::UPDATED);
        }
    }
}
