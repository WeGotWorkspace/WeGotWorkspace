<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Mail\Sync\MailFreshness;

/**
 * Makes the stored list previews again, for rows whose line may be a sender's CSS or markup:
 * the preview used to come from a cut-off `<style>` block, comments, or a text part that was
 * HTML. Reads the same first bytes the indexer reads; a row whose line changes is logged as
 * updated, so open apps pick it up.
 */
final class MailPreviewRepair
{
    private const CHUNK = 200;

    public function __construct(
        private readonly MailMessageIndexer $indexer,
        private readonly MailFreshness $freshness,
        private readonly MailChangeLog $log,
    ) {}

    /** @return int rows whose preview changed */
    public function repair(MailAccount $account): int
    {
        $changed = 0;
        $this->freshness->withLock($account, true, function (MailAccount $fresh, ImapClient $client) use (&$changed): void {
            foreach (MailMailbox::query()->where('account_id', $fresh->id)->get() as $mailbox) {
                $suspects = MailMessage::query()
                    ->where('mailbox_id', $mailbox->id)
                    ->where(static function ($query): void {
                        $query->where('preview', '')
                            ->orWhereNull('preview')
                            ->orWhere('preview', 'like', '%<%')
                            ->orWhere('preview', 'like', '%{%')
                            ->orWhere('preview', 'like', '%&%;%')
                            ->orWhere('preview', 'like', '%=%')
                            ->orWhere('preview', 'like', '%-->%')
                            ->orWhere('preview', 'like', '%'."\u{200C}".'%');
                    })
                    ->get(['id', 'uid', 'preview']);
                if ($suspects->isEmpty()) {
                    continue;
                }
                $client->select($mailbox->imap_name, true);
                foreach ($suspects->chunk(self::CHUNK) as $chunk) {
                    $byUid = $chunk->keyBy('uid');
                    $metas = $client->fetchMeta(implode(',', $byUid->keys()->all()), ['CONTENT-TYPE', 'CONTENT-TRANSFER-ENCODING'])->messages;
                    $heads = $this->indexer->heads($client, $metas);
                    foreach ($metas as $uid => $meta) {
                        $row = $byUid->get($uid);
                        if ($row === null) {
                            continue;
                        }
                        $preview = MailMessageIndexer::previewOf($meta, $heads[$uid] ?? '')[0];
                        if ($preview === (string) $row->preview) {
                            continue;
                        }
                        MailMessage::query()->whereKey($row->id)->update(['preview' => $preview]);
                        $this->log->record($fresh, MailChangeLog::EMAIL, (int) $row->id, MailChangeLog::UPDATED);
                        $changed++;
                    }
                }
            }
        });

        return $changed;
    }
}
