<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Index\MailMessageIndexer;
use App\Services\Mail\Sync\MailFreshness;
use App\Services\Mail\Sync\MailSyncer;

/**
 * Writes the user asks for through JMAP (#401 chunk F), done on IMAP first
 * and then in the index, under the account's lock:
 *
 * - keywords: STORE the flag difference;
 * - move: MOVE, and with COPYUID the Email keeps its id (only its folder and
 *   UID change); without COPYUID it is destroyed here and found again when
 *   the target folder syncs;
 * - destroy: STORE \Deleted and UID EXPUNGE of that one UID;
 * - append (drafts, sent copies): APPEND and index the new UID at once.
 *
 * Folder counts follow each write, so Mailbox/get is right before the next
 * sync confirms it.
 */
final class MailWriter
{
    public function __construct(
        private readonly MailFreshness $freshness,
        private readonly MailSyncer $syncer,
        private readonly MailMessageIndexer $indexer,
        private readonly MailChangeLog $log,
    ) {}

    /** @param  list<string>  $keywords  the Email's whole new keyword set */
    public function setKeywords(MailAccount $account, MailMessage $row, array $keywords): void
    {
        $old = MailKeywords::decode($row->keywords);
        $new = $this->normalise($keywords);
        $add = array_values(array_diff($new, $old));
        $remove = array_values(array_diff($old, $new));
        if ($add === [] && $remove === []) {
            return;
        }
        $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($row, $new, $add, $remove): void {
            $mailbox = $this->selected($client, $row);
            if ($add !== []) {
                $client->store((string) $row->uid, ImapClient::FLAGS_ADD, $this->flags($add));
            }
            if ($remove !== []) {
                $client->store((string) $row->uid, ImapClient::FLAGS_REMOVE, $this->flags($remove));
            }
            $wasSeen = in_array('$seen', MailKeywords::decode($row->keywords), true);
            $row->keywords = json_encode($new, JSON_THROW_ON_ERROR);
            $row->save();
            $this->log->record($fresh, MailChangeLog::EMAIL, $row->id, MailChangeLog::UPDATED);
            $isSeen = in_array('$seen', $new, true);
            if ($wasSeen !== $isSeen) {
                $mailbox->unread_emails = max(0, $mailbox->unread_emails + ($isSeen ? -1 : 1));
                $mailbox->save();
                $this->log->record($fresh, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
            }
        });
    }

    public function move(MailAccount $account, MailMessage $row, MailMailbox $target): void
    {
        if ($row->mailbox_id === $target->id) {
            return;
        }
        $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($row, $target): void {
            $source = $this->selected($client, $row);
            $copy = $client->move((string) $row->uid, $target->imap_name);
            $unread = ! in_array('$seen', MailKeywords::decode($row->keywords), true);
            $this->count($fresh, $source, -1, $unread ? -1 : 0);
            $this->count($fresh, $target, 1, $unread ? 1 : 0);
            $newUid = $copy?->uids[$row->uid] ?? null;
            if ($copy !== null && $target->uidvalidity === null) {
                // A folder never opened yet: COPYUID tells its UIDVALIDITY, and its first sync starts from it.
                $target->uidvalidity = $copy->uidValidity;
                $target->save();
            }
            if ($newUid !== null && $target->uidvalidity === $copy->uidValidity) {
                $row->mailbox_id = $target->id;
                $row->uid = $newUid;
                $row->save();
                $this->log->record($fresh, MailChangeLog::EMAIL, $row->id, MailChangeLog::UPDATED);

                return;
            }
            // No COPYUID (or a folder never synced): the next sync of the target indexes it anew.
            $this->syncer->destroyMessages($fresh, [$row]);
            $target->synced_at = null;
            $target->save();
        });
    }

    public function destroy(MailAccount $account, MailMessage $row): void
    {
        $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($row): void {
            $mailbox = $this->selected($client, $row);
            $client->store((string) $row->uid, ImapClient::FLAGS_ADD, ['\\Deleted']);
            // Without UIDPLUS only a bare EXPUNGE exists, and it would also remove every message another
            // program merely flagged \Deleted. Leave this one flagged: the indexer skips \Deleted mail.
            if ($client->hasCapability('UIDPLUS')) {
                $client->expunge((string) $row->uid);
            }
            $unread = ! in_array('$seen', MailKeywords::decode($row->keywords), true);
            $this->syncer->destroyMessages($fresh, [$row]);
            $this->count($fresh, $mailbox, -1, $unread ? -1 : 0);
        });
    }

    /**
     * APPEND $raw to $mailbox and index it.
     *
     * @param  list<string>  $keywords
     */
    public function append(MailAccount $account, MailMailbox $mailbox, string $raw, array $keywords): MailMessage
    {
        $keywords = $this->normalise($keywords);

        return $this->freshness->write($account, function (MailAccount $fresh, ImapClient $client) use ($mailbox, $raw, $keywords): MailMessage {
            $appended = $client->append($mailbox->imap_name, $raw, $this->flags($keywords));
            $status = $client->select($mailbox->imap_name);
            if ($mailbox->uidvalidity === null || $mailbox->uidvalidity === $status->uidValidity) {
                $mailbox->uidvalidity = $status->uidValidity;
            }
            $uid = $appended !== null && $appended->uidValidity === $status->uidValidity
                ? $appended->uid
                : max([0, ...$client->searchUids('ALL')]);
            if ($uid === 0) {
                throw new MailSetException('serverFail', 'The server did not keep the message.');
            }
            $this->indexer->index($fresh, $client, $mailbox, [$uid]);
            $row = MailMessage::query()->where('mailbox_id', $mailbox->id)->where('uid', $uid)->first();
            if ($row === null) {
                throw new MailSetException('serverFail', 'The stored message could not be read back.');
            }
            // lowest_indexed_uid stays as it is: a folder never filled gets its first fill from
            // syncMailbox(), which would otherwise skip every message older than this one.
            $this->count($fresh, $mailbox, 1, in_array('$seen', $keywords, true) ? 0 : 1);

            return $row;
        });
    }

    private function selected(ImapClient $client, MailMessage $row): MailMailbox
    {
        $mailbox = MailMailbox::query()->findOrFail($row->mailbox_id);
        $status = $client->select($mailbox->imap_name);
        if ($mailbox->uidvalidity !== null && $status->uidValidity !== $mailbox->uidvalidity) {
            // The folder was rebuilt on the server: this id no longer names a message.
            $mailbox->synced_at = null;
            $mailbox->save();
            throw new MailSetException('notFound', 'The message is gone from the server.');
        }

        return $mailbox;
    }

    private function count(MailAccount $account, MailMailbox $mailbox, int $total, int $unread): void
    {
        $mailbox->total_emails = max(0, $mailbox->total_emails + $total);
        $mailbox->unread_emails = max(0, $mailbox->unread_emails + $unread);
        $mailbox->save();
        $this->log->record($account, MailChangeLog::MAILBOX, $mailbox->id, MailChangeLog::UPDATED);
    }

    /**
     * Lower-case, sorted, only keywords IMAP can hold.
     *
     * @param  list<string>  $keywords
     * @return list<string>
     */
    private function normalise(array $keywords): array
    {
        $out = [];
        foreach ($keywords as $keyword) {
            if (MailKeywords::toFlag($keyword) === null) {
                throw MailSetException::invalid('IMAP cannot store the keyword.', ['keywords']);
            }
            $out[strtolower($keyword)] = true;
        }
        $list = array_keys($out);
        sort($list);

        return $list;
    }

    /**
     * @param  list<string>  $keywords
     * @return list<string>
     */
    private function flags(array $keywords): array
    {
        return array_values(array_filter(array_map(MailKeywords::toFlag(...), $keywords), 'is_string'));
    }
}
